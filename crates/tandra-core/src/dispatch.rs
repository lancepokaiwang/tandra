//! Tasks that one agent hands to another for Tandra to start, and the rules
//! for who may start them.

use std::collections::HashMap;
use std::str::FromStr;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::db::now;
use crate::record::insert_handoff;
use crate::task::{find_task, patch_task, text_enum};
use crate::{Agent, Error, NewHandoff, Result, Status, Store, Task, TaskPatch};

/// Active dispatches of one project. The limit stops agents that keep
/// dispatching to each other.
const MAX_ACTIVE: i64 = 20;

/// Matches the rows that are active: the statuses of the `dispatches_active`
/// index, which allows one of them for each task.
const IS_ACTIVE: &str = "status IN ('pending', 'queued', 'running', 'waiting')";

/// Matches the rows that a runner owns. Each occupies its agent.
const IS_RUNNING: &str = "status IN ('running', 'waiting')";

/// Matches the work rows that still say something about their task. Only one
/// that was cancelled before its first run does not.
const COUNTS: &str = "(status <> 'cancelled' OR attempts > 0)";

text_enum!(DispatchStatus, "dispatch status", {
    Pending = "pending",
    Queued = "queued",
    Running = "running",
    Waiting = "waiting",
    Finished = "finished",
    Failed = "failed",
    Interrupted = "interrupted",
    Cancelled = "cancelled",
});

text_enum!(DispatchKind, "dispatch kind", {
    Work = "work",
    Review = "review",
});

#[derive(Debug, Clone)]
pub struct NewDispatch {
    pub task_id: i64,
    pub from: Agent,
    pub to: Agent,
    /// Tasks of the same project that must be finished first.
    pub depends_on: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Dispatch {
    pub id: i64,
    pub project_id: i64,
    pub task_id: i64,
    pub kind: DispatchKind,
    /// The work that a review checks, or `None` for the work itself.
    pub work_id: Option<i64>,
    pub from: Agent,
    pub to: Agent,
    pub status: DispatchStatus,
    pub reason: Option<String>,
    pub attempts: i64,
    pub accepted: Option<bool>,
    pub depends_on: Vec<i64>,
    pub created_at: String,
    pub updated_at: String,
}

impl Dispatch {
    /// Whether its result is still to come. A review can have given it while
    /// its chat still says the last words.
    pub(crate) fn is_open(&self) -> bool {
        use DispatchStatus::*;
        matches!(self.status, Pending | Queued | Running | Waiting) && self.accepted.is_none()
    }

    /// Leaves `depends_on` empty, because it is in another table.
    fn from_row(row: &Row) -> rusqlite::Result<Dispatch> {
        Ok(Dispatch {
            id: row.get("id")?,
            project_id: row.get("project_id")?,
            task_id: row.get("task_id")?,
            kind: row.get("kind")?,
            work_id: row.get("work_id")?,
            from: row.get("from_agent")?,
            to: row.get("to_agent")?,
            status: row.get("status")?,
            reason: row.get("reason")?,
            attempts: row.get("attempts")?,
            accepted: row.get("accepted")?,
            depends_on: Vec::new(),
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }
}

/// A dispatch that a runner has just taken on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Claimed {
    #[serde(flatten)]
    pub dispatch: Dispatch,
    /// The title of its task.
    pub title: String,
}

/// What the runner sees in the chat of a dispatch.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Progress {
    Working,
    /// A question waits for the user.
    Asking,
    /// The turn has ended.
    Rested,
    Failed {
        reason: String,
    },
}

/// The result of a review.
#[derive(Debug, Clone)]
pub struct Review {
    /// The review, not the work that it checks.
    pub dispatch_id: i64,
    /// The reviewer, who must be the agent that dispatched the work.
    pub from: Agent,
    pub accept: bool,
    /// What to change. Needed to return the work.
    pub note: String,
}

impl Store {
    /// Asks for `new.to` to work on a `todo` task. It waits for the user's
    /// permission unless the project has automatic dispatch on.
    pub fn dispatch_task(&self, project_id: i64, new: NewDispatch) -> Result<Dispatch> {
        let tx = self.write_tx()?;
        let task = find_task(&tx, project_id, new.task_id)?;
        if task.status != Status::Todo {
            return Err(Error::Invalid(format!(
                "task {} is {}; call add_handoff with `to` first, which sets it to todo",
                task.id,
                task.status.as_str()
            )));
        }
        require_unpaused(&task)?;
        if has_active_dispatch(&tx, task.id)? {
            return Err(Error::Invalid(format!(
                "task {} is already dispatched; wait for it to end, or ask the user to cancel it",
                task.id
            )));
        }
        require_room(&tx, project_id)?;

        let mut depends_on = new.depends_on;
        depends_on.extend(&task.after);
        depends_on.sort_unstable();
        depends_on.dedup();
        for &dependency in &depends_on {
            find_task(&tx, project_id, dependency)?;
            if depends_on_task(&tx, dependency, task.id)? {
                return Err(Error::Invalid(format!(
                    "task {} cannot depend on task {dependency}, which is or depends on \
                     task {}; remove it from depends_on",
                    task.id, task.id
                )));
            }
        }

        let status = if auto_dispatch(&tx, project_id)? {
            DispatchStatus::Queued
        } else {
            DispatchStatus::Pending
        };
        let at = now(&tx)?;
        tx.execute(
            "INSERT INTO dispatches
             (project_id, task_id, kind, from_agent, to_agent, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![project_id, task.id, DispatchKind::Work, new.from, new.to, status, at],
        )?;
        let id = tx.last_insert_rowid();
        assign(&tx, project_id, task.id, new.to)?;
        for dependency in depends_on {
            tx.execute(
                "INSERT INTO dispatch_dependencies (dispatch_id, task_id) VALUES (?1, ?2)",
                [id, dependency],
            )?;
        }
        let dispatch = find_dispatch(&tx, project_id, id)?;
        tx.commit()?;
        Ok(dispatch)
    }

    /// Switching on allows only later dispatches. Switching off takes back the
    /// permission of every dispatch that has not started.
    pub fn set_auto_dispatch(&self, project_id: i64, on: bool) -> Result<()> {
        let tx = self.write_tx()?;
        let changed = tx.execute(
            "UPDATE projects SET auto_dispatch = ?1 WHERE id = ?2",
            params![on, project_id],
        )?;
        if changed == 0 {
            return Err(Error::Invalid(format!("project {project_id} is not registered")));
        }
        if !on {
            tx.execute(
                "UPDATE dispatches SET status = ?1, updated_at = ?2
                 WHERE project_id = ?3 AND status = ?4",
                params![DispatchStatus::Pending, now(&tx)?, project_id, DispatchStatus::Queued],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// The user's permission to start one pending dispatch.
    pub fn allow_dispatch(&self, project_id: i64, id: i64) -> Result<Dispatch> {
        self.move_dispatch(project_id, id, &[DispatchStatus::Pending], DispatchStatus::Queued)
    }

    /// Ends a dispatch that is not running.
    pub fn cancel_dispatch(&self, project_id: i64, id: i64) -> Result<Dispatch> {
        use DispatchStatus::{Cancelled, Failed, Interrupted, Pending, Queued};
        self.move_dispatch(project_id, id, &[Pending, Queued, Failed, Interrupted], Cancelled)
    }

    fn move_dispatch(
        &self,
        project_id: i64,
        id: i64,
        from: &[DispatchStatus],
        to: DispatchStatus,
    ) -> Result<Dispatch> {
        let tx = self.write_tx()?;
        let old = find_dispatch(&tx, project_id, id)?;
        if !from.contains(&old.status) {
            let allowed: Vec<_> = from.iter().map(|s| s.as_str()).collect();
            return Err(Error::Invalid(format!(
                "dispatch {id} is {}; only a {} dispatch can become {}",
                old.status.as_str(),
                allowed.join(" or "),
                to.as_str()
            )));
        }
        tx.execute(
            "UPDATE dispatches SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![to, now(&tx)?, id],
        )?;
        let dispatch = find_dispatch(&tx, project_id, id)?;
        tx.commit()?;
        Ok(dispatch)
    }

    /// Starts the oldest queued dispatch that can start now. An agent runs one
    /// at a time, in any project.
    pub fn claim_dispatch(&self, runner: &str) -> Result<Option<Claimed>> {
        let tx = self.write_tx()?;
        let queued: Vec<Dispatch> = tx
            .prepare("SELECT * FROM dispatches WHERE status = ?1 ORDER BY id")?
            .query_map([DispatchStatus::Queued], Dispatch::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        let mut claimed = None;
        for next in queued {
            // The task may have changed since it was dispatched.
            let task = find_task(&tx, next.project_id, next.task_id)?;
            // The user can go on with the work before its review begins.
            if next.kind == DispatchKind::Review && task.status != Status::Done {
                continue;
            }
            if next.kind == DispatchKind::Work {
                if task.status == Status::Done {
                    // An earlier attempt has run, so this may be its work.
                    if next.attempts > 0 {
                        let at = now(&tx)?;
                        tx.execute(
                            "UPDATE dispatches SET status = ?1, updated_at = ?2 WHERE id = ?3",
                            params![DispatchStatus::Finished, at, next.id],
                        )?;
                        queue_review(&tx, &next, &at)?;
                    } else {
                        cancel_unstarted(&tx, next.id, "done_before_start")?;
                    }
                    continue;
                }
                if task.status != Status::Todo
                    || task.paused.is_some()
                    || !dependencies_met(&tx, next.id)?
                {
                    continue;
                }
            }
            // Somebody has handed the task over since, and that wins.
            if next.kind == DispatchKind::Work
                && let Some(other) = task.assignee.filter(|&agent| agent != next.to)
            {
                let reason = format!("handed_to:{}", other.as_str());
                cancel_unstarted(&tx, next.id, &reason)?;
                continue;
            }
            if is_busy(&tx, next.to)? {
                continue;
            }
            tx.execute(
                "UPDATE dispatches
                 SET status = ?1, runner = ?2, seen_at = ?3, updated_at = ?3,
                     attempts = attempts + 1, reason = NULL
                 WHERE id = ?4",
                params![DispatchStatus::Running, runner, now(&tx)?, next.id],
            )?;
            let dispatch = find_dispatch(&tx, next.project_id, next.id)?;
            claimed = Some(Claimed { dispatch, title: task.title });
            break;
        }
        tx.commit()?;
        Ok(claimed)
    }

    /// Records what happens in the chat of a running dispatch. `attempt` is
    /// the `attempts` of the claim that opened the chat. Repeating a report
    /// changes nothing.
    ///
    /// Returns `None` if this runner no longer owns that attempt.
    pub fn report_dispatch(
        &self,
        id: i64,
        runner: &str,
        attempt: i64,
        progress: Progress,
    ) -> Result<Option<Dispatch>> {
        let tx = self.write_tx()?;
        let Some(old) = tx
            .query_row(
                &format!(
                    "SELECT * FROM dispatches
                     WHERE id = ?1 AND runner = ?2 AND attempts = ?3 AND {IS_RUNNING}"
                ),
                params![id, runner, attempt],
                Dispatch::from_row,
            )
            .optional()?
        else {
            return Ok(None);
        };
        match progress {
            Progress::Working => set_state(&tx, &old, DispatchStatus::Running, &old.reason)?,
            Progress::Asking => set_state(&tx, &old, DispatchStatus::Waiting, &old.reason)?,
            Progress::Rested if has_result(&tx, &old)? => {
                set_state(&tx, &old, DispatchStatus::Finished, &old.reason)?;
            }
            Progress::Rested => set_state(&tx, &old, DispatchStatus::Waiting, &old.reason)?,
            Progress::Failed { reason } => {
                end_run(&tx, &old, DispatchStatus::Failed, &Some(reason))?;
            }
        }
        let dispatch = find_dispatch(&tx, old.project_id, id)?;
        tx.commit()?;
        Ok(Some(dispatch))
    }

    /// Records the result of a running review. Only a task that is done can be
    /// accepted. Returning the work hands its
    /// task back to the agent that did it, but does not dispatch it again.
    pub fn review_dispatch(&self, project_id: i64, review: Review) -> Result<Dispatch> {
        let tx = self.write_tx()?;
        let row = find_dispatch(&tx, project_id, review.dispatch_id)?;
        let Some(work_id) = row.work_id else {
            return Err(Error::Invalid(format!("dispatch {} is not a review", row.id)));
        };
        if !matches!(row.status, DispatchStatus::Running | DispatchStatus::Waiting) {
            return Err(Error::Invalid(format!(
                "review {} is {}; only a running review can give a result",
                row.id,
                row.status.as_str()
            )));
        }
        if review.from != row.to {
            return Err(Error::Invalid(format!(
                "review {} is for {}, not {}",
                row.id,
                row.to.as_str(),
                review.from.as_str()
            )));
        }
        let work = find_dispatch(&tx, project_id, work_id)?;
        if work.accepted.is_some() {
            return Err(Error::Invalid(format!(
                "review {} already has a result; there is nothing more to do",
                row.id
            )));
        }
        if review.accept {
            let task = find_task(&tx, project_id, work.task_id)?;
            // Nobody has checked what is still going on, and others may wait for it.
            if task.status != Status::Done {
                return Err(Error::Invalid(format!(
                    "task {} is {}, so its work cannot be accepted; leave its status as it is, \
                     and return the work with accept = false and a `note`, or ask the user to \
                     finish the task and review it again then",
                    task.id,
                    task.status.as_str()
                )));
            }
        } else {
            if review.note.trim().is_empty() {
                return Err(Error::Invalid("say in `note` what to change".into()));
            }
            let handoff = NewHandoff {
                task_id: work.task_id,
                from: review.from,
                to: Some(work.to),
                done: String::new(),
                next: review.note,
                request: None,
            };
            insert_handoff(&tx, project_id, handoff)?;
        }
        set_accepted(&tx, work.id, review.accept)?;
        let row = find_dispatch(&tx, project_id, row.id)?;
        tx.commit()?;
        Ok(row)
    }

    /// The user accepts the latest run of a task that is done, so that a run or
    /// a review that went wrong cannot hold up the tasks that depend on it.
    pub fn accept_dispatch(&self, project_id: i64, work_id: i64) -> Result<Dispatch> {
        use DispatchStatus::{Cancelled, Failed, Finished, Interrupted, Pending, Queued};
        let tx = self.write_tx()?;
        let work = find_dispatch(&tx, project_id, work_id)?;
        let task = find_task(&tx, project_id, work.task_id)?;
        let latest: Option<i64> = tx.query_row(
            &format!(
                "SELECT max(id) FROM dispatches WHERE task_id = ?1 AND kind = ?2 AND {COUNTS}"
            ),
            params![task.id, DispatchKind::Work],
            |r| r.get(0),
        )?;
        let active = matches!(
            work.status,
            Pending | Queued | DispatchStatus::Running | DispatchStatus::Waiting
        );
        if task.status != Status::Done
            || latest != Some(work.id)
            || work.attempts == 0
            || active
            || work.accepted == Some(true)
        {
            return Err(Error::Invalid(format!(
                "dispatch {work_id} cannot be accepted; only the latest run of a done task \
                 that is not accepted yet can"
            )));
        }
        tx.execute("UPDATE dispatches SET status = ?1 WHERE id = ?2", params![Finished, work.id])?;
        set_accepted(&tx, work.id, true)?;
        // A review that is running goes on until its turn ends.
        tx.execute(
            "UPDATE dispatches SET status = ?1 WHERE work_id = ?2 AND status IN (?3, ?4, ?5, ?6)",
            params![Cancelled, work.id, Pending, Queued, Failed, Interrupted],
        )?;
        let work = find_dispatch(&tx, project_id, work_id)?;
        tx.commit()?;
        Ok(work)
    }

    /// Queues a failed or interrupted dispatch again. The task of work goes
    /// back to `todo`, unless another agent works on it.
    pub fn retry_dispatch(&self, project_id: i64, id: i64) -> Result<Dispatch> {
        let tx = self.write_tx()?;
        let old = find_dispatch(&tx, project_id, id)?;
        if !matches!(old.status, DispatchStatus::Failed | DispatchStatus::Interrupted) {
            return Err(Error::Invalid(format!(
                "dispatch {id} is {}; only a failed or interrupted one can be retried",
                old.status.as_str()
            )));
        }
        let task = find_task(&tx, project_id, old.task_id)?;
        if has_active_dispatch(&tx, task.id)? {
            return Err(Error::Invalid(format!("task {} is already dispatched", task.id)));
        }
        require_unpaused(&task)?;
        let newer: bool = tx.query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM dispatches
                 WHERE task_id = ?1 AND kind = ?2 AND id > ?3 AND {COUNTS})"
            ),
            params![task.id, DispatchKind::Work, id],
            |r| r.get(0),
        )?;
        if newer {
            return Err(Error::Invalid(format!("task {} was dispatched again since", task.id)));
        }
        if old.kind == DispatchKind::Work && task.status == Status::Done {
            return Err(Error::Invalid(format!("task {} is already done", task.id)));
        }
        if old.kind == DispatchKind::Work
            && matches!(task.status, Status::InProgress | Status::Waiting)
            && let Some(other) = task.assignee.filter(|&agent| agent != old.to)
        {
            return Err(Error::Invalid(format!(
                "{} works on task {} now; dispatch {id} can be retried when the task is todo again",
                other.as_str(),
                task.id
            )));
        }
        // It did not count while a newer one was there.
        for &dependency in &old.depends_on {
            if depends_on_task(&tx, dependency, task.id)? {
                return Err(Error::Invalid(format!(
                    "dispatch {id} waits for task {dependency}, which waits for task {} now",
                    task.id
                )));
            }
        }
        require_room(&tx, project_id)?;
        if old.kind == DispatchKind::Work {
            let patch = TaskPatch {
                status: Some(Status::Todo),
                assignee: Some(old.to),
                ..Default::default()
            };
            patch_task(&tx, project_id, task.id, patch)?;
        }
        tx.execute(
            "UPDATE dispatches SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![DispatchStatus::Queued, now(&tx)?, id],
        )?;
        let dispatch = find_dispatch(&tx, project_id, id)?;
        tx.commit()?;
        Ok(dispatch)
    }

    /// Shows that the runner still looks after its dispatches.
    pub fn beat(&self, runner: &str) -> Result<()> {
        self.conn.execute(
            &format!("UPDATE dispatches SET seen_at = ?1 WHERE runner = ?2 AND {IS_RUNNING}"),
            params![now(&self.conn)?, runner],
        )?;
        Ok(())
    }

    /// Ends the running dispatches whose runner has not been heard of for
    /// `seconds`. Returns how many.
    pub fn interrupt_stale(&self, seconds: i64) -> Result<usize> {
        self.interrupt(
            "seen_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?1)",
            &format!("{:+} seconds", -seconds),
            &[],
        )
    }

    /// Ends the running dispatches of one runner whose chats it has lost: all
    /// but those in `except`. Returns how many.
    pub fn interrupt_runner(&self, runner: &str, except: &[i64]) -> Result<usize> {
        self.interrupt("runner = ?1", runner, except)
    }

    /// Those that have their result become finished, the others interrupted.
    fn interrupt(&self, which: &str, value: &str, except: &[i64]) -> Result<usize> {
        let tx = self.write_tx()?;
        let mut lost: Vec<Dispatch> = tx
            .prepare(&format!("SELECT * FROM dispatches WHERE {IS_RUNNING} AND {which}"))?
            .query_map([value], Dispatch::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        lost.retain(|d| !except.contains(&d.id));
        for dispatch in &lost {
            end_run(&tx, dispatch, DispatchStatus::Interrupted, &dispatch.reason)?;
        }
        tx.commit()?;
        Ok(lost.len())
    }

    /// For each dispatched task of the project, its latest work, or the review
    /// of that work if there is one. Work that was cancelled before its first
    /// run is the latest only if no work of the task counts.
    pub(crate) fn latest_dispatches(&self, project_id: i64) -> Result<HashMap<i64, Dispatch>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT * FROM dispatches WHERE id IN
             (SELECT coalesce((SELECT max(id) FROM dispatches WHERE work_id = work.id), work.id)
              FROM (SELECT coalesce(max(id) FILTER (WHERE {COUNTS}), max(id)) AS id
                    FROM dispatches
                    WHERE project_id = ?1 AND kind = ?2 GROUP BY task_id) AS work)"
        ))?;
        let rows = stmt.query_map(params![project_id, DispatchKind::Work], Dispatch::from_row)?;
        rows.map(|row| {
            let mut dispatch = row?;
            dispatch.depends_on = dependencies(&self.conn, dispatch.id)?;
            Ok((dispatch.task_id, dispatch))
        })
        .collect()
    }

    /// Work and reviews, oldest first.
    pub(crate) fn dispatches_of(&self, task_id: i64) -> Result<Vec<Dispatch>> {
        let mut stmt =
            self.conn.prepare("SELECT * FROM dispatches WHERE task_id = ?1 ORDER BY id")?;
        let rows = stmt.query_map([task_id], Dispatch::from_row)?;
        rows.map(|row| {
            let mut dispatch = row?;
            dispatch.depends_on = dependencies(&self.conn, dispatch.id)?;
            Ok(dispatch)
        })
        .collect()
    }
}

pub(crate) fn find_dispatch(conn: &Connection, project_id: i64, id: i64) -> Result<Dispatch> {
    let mut dispatch = conn
        .query_row(
            "SELECT * FROM dispatches WHERE id = ?1 AND project_id = ?2",
            [id, project_id],
            Dispatch::from_row,
        )
        .optional()?
        .ok_or_else(|| Error::Invalid(format!("dispatch {id} was not found in this project")))?;
    dispatch.depends_on = dependencies(conn, id)?;
    Ok(dispatch)
}

fn dependencies(conn: &Connection, dispatch_id: i64) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare_cached(
        "SELECT task_id FROM dispatch_dependencies WHERE dispatch_id = ?1 ORDER BY task_id",
    )?;
    let rows = stmt.query_map([dispatch_id], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Whether `start` is `target`, or depends on it through dispatches that can
/// still run. Only the latest work that counts can do so for each task, and it
/// waits for nothing any more once it is finished or cancelled.
fn depends_on_task(conn: &Connection, start: i64, target: i64) -> Result<bool> {
    Ok(conn.query_row(
        &format!(
            "WITH RECURSIVE reached(task_id) AS (
                 VALUES (?1)
                 UNION
                 SELECT needed.task_id FROM reached
                 JOIN dispatches AS d ON d.status NOT IN (?3, ?4) AND d.id = (
                     SELECT max(id) FROM dispatches
                     WHERE task_id = reached.task_id AND kind = ?5 AND {COUNTS}
                 )
                 JOIN dispatch_dependencies AS needed ON needed.dispatch_id = d.id
             )
             SELECT EXISTS (SELECT 1 FROM reached WHERE task_id = ?2)"
        ),
        params![
            start,
            target,
            DispatchStatus::Cancelled,
            DispatchStatus::Finished,
            DispatchKind::Work
        ],
        |r| r.get(0),
    )?)
}

fn auto_dispatch(conn: &Connection, project_id: i64) -> Result<bool> {
    Ok(conn.query_row("SELECT auto_dispatch FROM projects WHERE id = ?1", [project_id], |r| {
        r.get(0)
    })?)
}

/// Moves a running dispatch to a new state, unless it is in it already.
/// Finishing work also queues its review, so the caller owns the transaction.
fn set_state(
    conn: &Connection,
    old: &Dispatch,
    status: DispatchStatus,
    reason: &Option<String>,
) -> Result<()> {
    if (status, reason) == (old.status, &old.reason) {
        return Ok(());
    }
    let at = now(conn)?;
    conn.execute(
        &format!(
            "UPDATE dispatches SET status = ?1, reason = ?2, updated_at = ?3
             WHERE id = ?4 AND {IS_RUNNING}"
        ),
        params![status, reason, at, old.id],
    )?;
    if status == DispatchStatus::Finished && old.kind == DispatchKind::Work {
        queue_review(conn, old, &at)?;
    }
    Ok(())
}

/// Asks the dispatcher to check finished work. The permission for the work
/// covers this.
fn queue_review(conn: &Connection, work: &Dispatch, at: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO dispatches
         (project_id, task_id, kind, work_id, from_agent, to_agent, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![
            work.project_id,
            work.task_id,
            DispatchKind::Review,
            work.id,
            work.to,
            work.from,
            DispatchStatus::Queued,
            at
        ],
    )?;
    Ok(())
}

/// Ends a run that failed or was lost. If it already has its result, that
/// counts, and it is finished instead.
fn end_run(
    conn: &Connection,
    old: &Dispatch,
    otherwise: DispatchStatus,
    reason: &Option<String>,
) -> Result<()> {
    let status = if has_result(conn, old)? { DispatchStatus::Finished } else { otherwise };
    set_state(conn, old, status, reason)
}

/// Makes the task belong to the agent that will work on it.
fn assign(conn: &Connection, project_id: i64, task_id: i64, agent: Agent) -> Result<()> {
    let patch = TaskPatch { assignee: Some(agent), ..Default::default() };
    patch_task(conn, project_id, task_id, patch)?;
    Ok(())
}

fn cancel_unstarted(conn: &Connection, id: i64, reason: &str) -> Result<()> {
    conn.execute(
        "UPDATE dispatches SET status = ?1, reason = ?2, updated_at = ?3 WHERE id = ?4",
        params![DispatchStatus::Cancelled, reason, now(conn)?, id],
    )?;
    Ok(())
}

fn require_unpaused(task: &Task) -> Result<()> {
    match &task.paused {
        Some(reason) => Err(Error::Invalid(format!(
            "task {} is paused: {reason}. If the user wants it to go on, call resume_task first",
            task.id
        ))),
        None => Ok(()),
    }
}

fn has_active_dispatch(conn: &Connection, task_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM dispatches WHERE task_id = ?1 AND {IS_ACTIVE})"),
        [task_id],
        |r| r.get(0),
    )?)
}

/// Refuses one more active dispatch in a project that has its limit.
fn require_room(conn: &Connection, project_id: i64) -> Result<()> {
    let active: i64 = conn.query_row(
        &format!("SELECT count(*) FROM dispatches WHERE project_id = ?1 AND {IS_ACTIVE}"),
        [project_id],
        |r| r.get(0),
    )?;
    if active >= MAX_ACTIVE {
        return Err(Error::Invalid(format!(
            "this project already has {MAX_ACTIVE} active dispatches; \
             wait for one to end, or ask the user to cancel one"
        )));
    }
    Ok(())
}

fn is_busy(conn: &Connection, agent: Agent) -> Result<bool> {
    Ok(conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM dispatches WHERE to_agent = ?1 AND {IS_RUNNING})"),
        [agent],
        |r| r.get(0),
    )?)
}

/// Whether every task that the dispatch depends on is done, and its latest work
/// that counts, if there is any, is accepted.
fn dependencies_met(conn: &Connection, dispatch_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        &format!(
            "SELECT NOT EXISTS (
                 SELECT 1 FROM dispatch_dependencies AS needed
                 JOIN tasks ON tasks.id = needed.task_id
                 WHERE needed.dispatch_id = ?1 AND (tasks.status <> ?2 OR 0 = (
                     SELECT coalesce(accepted, 0) FROM dispatches
                     WHERE project_id = tasks.project_id AND task_id = tasks.id
                           AND kind = ?3 AND {COUNTS}
                     ORDER BY id DESC LIMIT 1
                 ))
             )"
        ),
        params![dispatch_id, Status::Done, DispatchKind::Work],
        |r| r.get(0),
    )?)
}

/// Whether the dispatch has done what it asks for.
fn has_result(conn: &Connection, dispatch: &Dispatch) -> Result<bool> {
    Ok(match dispatch.work_id {
        None => find_task(conn, dispatch.project_id, dispatch.task_id)?.status == Status::Done,
        Some(work_id) => find_dispatch(conn, dispatch.project_id, work_id)?.accepted.is_some(),
    })
}

/// Writes the result on the work and on its review.
fn set_accepted(conn: &Connection, work_id: i64, accepted: bool) -> Result<()> {
    conn.execute(
        "UPDATE dispatches SET accepted = ?1, updated_at = ?2 WHERE id = ?3 OR work_id = ?3",
        params![accepted, now(conn)?, work_id],
    )?;
    Ok(())
}
