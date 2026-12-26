//! Tasks that one agent hands to another for Tandra to start, and the rules
//! for who may start them.

use std::collections::HashMap;
use std::str::FromStr;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::db::now;
use crate::task::{find_task, text_enum};
use crate::{Agent, Error, Result, Status, Store};

/// Active dispatches of one project. The limit stops agents that keep
/// dispatching to each other.
const MAX_ACTIVE: i64 = 20;

/// Matches the rows that are active: the statuses of the `dispatches_active`
/// index, which allows one of them for each task.
const IS_ACTIVE: &str = "status IN ('pending', 'queued', 'running', 'waiting')";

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
        let active: bool = tx.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM dispatches WHERE task_id = ?1 AND {IS_ACTIVE})"),
            [task.id],
            |r| r.get(0),
        )?;
        if active {
            return Err(Error::Invalid(format!(
                "task {} is already dispatched; wait for it to end, or ask the user to cancel it",
                task.id
            )));
        }
        let active_in_project: i64 = tx.query_row(
            &format!("SELECT count(*) FROM dispatches WHERE project_id = ?1 AND {IS_ACTIVE}"),
            [project_id],
            |r| r.get(0),
        )?;
        if active_in_project >= MAX_ACTIVE {
            return Err(Error::Invalid(format!(
                "this project already has {MAX_ACTIVE} active dispatches; \
                 wait for one to end, or ask the user to cancel one"
            )));
        }

        let mut depends_on = new.depends_on;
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

    /// For each dispatched task of the project, its latest work, or the review
    /// of that work if there is one.
    pub(crate) fn latest_dispatches(&self, project_id: i64) -> Result<HashMap<i64, Dispatch>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM dispatches WHERE id IN
             (SELECT coalesce((SELECT max(id) FROM dispatches WHERE work_id = work.id), work.id)
              FROM (SELECT max(id) AS id FROM dispatches
                    WHERE project_id = ?1 AND kind = ?2 GROUP BY task_id) AS work)",
        )?;
        let rows = stmt.query_map(params![project_id, DispatchKind::Work], Dispatch::from_row)?;
        rows.map(|row| {
            let mut dispatch = row?;
            dispatch.depends_on = dependencies(&self.conn, dispatch.id)?;
            Ok((dispatch.task_id, dispatch))
        })
        .collect()
    }
}

fn find_dispatch(conn: &Connection, project_id: i64, id: i64) -> Result<Dispatch> {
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

/// Whether `start` is `target`, or depends on it through any dispatch that can
/// still run. A finished or cancelled one waits for nothing any more.
fn depends_on_task(conn: &Connection, start: i64, target: i64) -> Result<bool> {
    Ok(conn.query_row(
        "WITH RECURSIVE reached(task_id) AS (
             VALUES (?1)
             UNION
             SELECT needed.task_id FROM reached
             JOIN dispatches AS d ON d.task_id = reached.task_id AND d.status NOT IN (?3, ?4)
             JOIN dispatch_dependencies AS needed ON needed.dispatch_id = d.id
         )
         SELECT EXISTS (SELECT 1 FROM reached WHERE task_id = ?2)",
        params![start, target, DispatchStatus::Cancelled, DispatchStatus::Finished],
        |r| r.get(0),
    )?)
}

fn auto_dispatch(conn: &Connection, project_id: i64) -> Result<bool> {
    Ok(conn.query_row("SELECT auto_dispatch FROM projects WHERE id = ?1", [project_id], |r| {
        r.get(0)
    })?)
}
