use std::collections::HashMap;

use rusqlite::{Connection, Row, params};
use serde::Serialize;

use crate::db::now;
use crate::task::{find_task, patch_task};
use crate::{
    Agent, BriefTask, CheckItem, Checkpoint, ContextNote, Dispatch, DispatchKind, DispatchStatus,
    Error, Pause, Project, Result, Status, Store, Task, TaskEvent, TaskPatch,
};

const CONTEXT_HANDOFFS: i64 = 5;
const CONTEXT_DECISIONS: i64 = 10;
/// So many handoffs, checkpoints and dispatches are in the details of a task.
const DETAILS: usize = 5;

#[derive(Debug, Clone)]
pub struct NewHandoff {
    pub task_id: i64,
    pub from: Agent,
    /// The agent that should continue, or `None` to leave the task as it is.
    pub to: Option<Agent>,
    pub done: String,
    pub next: String,
    /// The code of the request that this answers, if somebody has asked for it.
    pub request: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Handoff {
    pub id: i64,
    pub task_id: i64,
    pub from: Agent,
    pub to: Option<Agent>,
    pub done: String,
    pub next: String,
    pub at: String,
    /// See [`NewHandoff::request`].
    pub request: Option<String>,
}

/// What [`Store::hand_over`] has saved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HandedOver {
    #[serde(flatten)]
    pub handoff: Handoff,
    /// The new status, if one was given.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
    /// What is not checked although the task is done now.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub open_items: Vec<CheckItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub id: i64,
    pub content: String,
    pub reason: String,
    pub at: String,
}

/// A task as listed, with the handoff to continue from and its dispatch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskWithHandoff<T = Task> {
    #[serde(flatten)]
    pub task: T,
    pub latest_handoff: Option<Handoff>,
    /// Only if it is newer than the handoff.
    pub latest_progress: Option<Checkpoint>,
    /// The latest work dispatch, or its review if there is one.
    pub latest_dispatch: Option<Dispatch>,
}

/// What a list says about a dispatch. The details of the task have the rest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BriefDispatch {
    pub id: i64,
    pub kind: DispatchKind,
    pub to: Agent,
    pub status: DispatchStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted: Option<bool>,
}

impl From<Dispatch> for BriefDispatch {
    fn from(d: Dispatch) -> BriefDispatch {
        BriefDispatch { id: d.id, kind: d.kind, to: d.to, status: d.status, accepted: d.accepted }
    }
}

/// Where a record is, for the search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecordRef {
    pub id: i64,
    pub at: String,
}

/// A task as an agent sees it in the list of all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum ListedTask {
    Open(Box<TaskWithHandoff<BriefTask>>),
    /// There are ever more of these, so they come without their text.
    Done {
        id: i64,
        title: String,
        status: Status,
        assignee: Option<Agent>,
        parent_id: Option<i64>,
        latest_dispatch: Option<BriefDispatch>,
        latest_handoff: Option<RecordRef>,
        latest_progress: Option<RecordRef>,
    },
}

/// An unfinished task as an agent sees it before it starts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ContextTask {
    #[serde(flatten)]
    pub task: BriefTask,
    /// Only one that is not over: it says who works on the task, or soon will.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_dispatch: Option<BriefDispatch>,
}

/// Everything that has happened to a task. Every list is oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskHistory {
    pub events: Vec<TaskEvent>,
    pub handoffs: Vec<Handoff>,
    pub dispatches: Vec<Dispatch>,
    pub progress: Vec<Checkpoint>,
    pub pauses: Vec<Pause>,
}

/// One task with what was written about it last, all of it in full.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskDetails {
    #[serde(flatten)]
    pub task: Task,
    /// Newest first.
    pub handoffs: Vec<Handoff>,
    /// Newest first.
    pub progress: Vec<Checkpoint>,
    /// Newest first: work and reviews.
    pub dispatches: Vec<Dispatch>,
    /// The ids of older ones, for the search.
    pub earlier_handoffs: Vec<i64>,
    pub earlier_progress: Vec<i64>,
}

/// What an agent needs to resume work. Every list is newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Context<T = Task> {
    pub project: Project,
    /// Unfinished tasks only.
    pub tasks: Vec<T>,
    pub handoffs: Vec<Handoff>,
    pub decisions: Vec<Decision>,
    /// Of unfinished tasks, saved after their latest handoff.
    pub progress: Vec<Checkpoint>,
    pub notes: Vec<ContextNote>,
}

impl Handoff {
    pub(crate) fn from_row(row: &Row) -> rusqlite::Result<Handoff> {
        Ok(Handoff {
            id: row.get("id")?,
            task_id: row.get("task_id")?,
            from: row.get("from_agent")?,
            to: row.get("to_agent")?,
            done: row.get("done")?,
            next: row.get("next")?,
            at: row.get("at")?,
            request: row.get("request")?,
        })
    }
}

impl Decision {
    fn from_row(row: &Row) -> rusqlite::Result<Decision> {
        Ok(Decision {
            id: row.get("id")?,
            content: row.get("content")?,
            reason: row.get("reason")?,
            at: row.get("at")?,
        })
    }
}

impl Store {
    /// Records a handoff. With a target agent, the task is also assigned to
    /// that agent and goes back to `todo`.
    pub fn add_handoff(&self, project_id: i64, h: NewHandoff) -> Result<Handoff> {
        let tx = self.write_tx()?;
        let handoff = insert_handoff(&tx, project_id, h)?;
        tx.commit()?;
        Ok(handoff)
    }

    /// Like [`Store::add_handoff`], and gives the task a new status with it.
    pub fn hand_over(
        &self,
        project_id: i64,
        h: NewHandoff,
        status: Option<Status>,
    ) -> Result<HandedOver> {
        if h.to.is_some() && status.is_some() {
            return Err(Error::Invalid(
                "give `to` or `status`, not both: a task that is handed to an agent becomes `todo`"
                    .into(),
            ));
        }
        let tx = self.write_tx()?;
        let handoff = insert_handoff(&tx, project_id, h)?;
        let mut open_items = Vec::new();
        if status.is_some() {
            let patch = TaskPatch { status, ..Default::default() };
            let task = patch_task(&tx, project_id, handoff.task_id, patch)?;
            if task.status == Status::Done {
                open_items = task.checklist.into_iter().filter(|item| !item.done).collect();
            }
        }
        tx.commit()?;
        Ok(HandedOver { handoff, status, open_items })
    }

    /// Newest task first. `context` only holds the project's latest handoffs,
    /// so this is how the handoff of an older open task stays readable.
    pub fn list_tasks_with_handoff(
        &self,
        project_id: i64,
        include_done: bool,
    ) -> Result<Vec<TaskWithHandoff>> {
        let mut latest: HashMap<i64, Handoff> = self
            .conn
            .prepare(
                "SELECT * FROM handoffs WHERE id IN
                 (SELECT max(id) FROM handoffs WHERE project_id = ?1 GROUP BY task_id)",
            )?
            .query_map([project_id], |r| Handoff::from_row(r).map(|h| (h.task_id, h)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut progress = self.latest_progress(project_id)?;
        let mut dispatches = self.latest_dispatches(project_id)?;
        let tasks = self.list_tasks(project_id, include_done)?;
        Ok(tasks
            .into_iter()
            .map(|task| TaskWithHandoff {
                latest_handoff: latest.remove(&task.id),
                latest_progress: progress.remove(&task.id),
                latest_dispatch: dispatches.remove(&task.id),
                task,
            })
            .collect())
    }

    /// The same for agents, who pay for every word that they read.
    pub fn list_tasks_for_agent(
        &self,
        project_id: i64,
        include_done: bool,
    ) -> Result<Vec<ListedTask>> {
        let brief = |one: TaskWithHandoff| {
            let TaskWithHandoff { task, latest_handoff, latest_progress, latest_dispatch } = one;
            let is_done = task.status == Status::Done;
            let goes_on = latest_dispatch.as_ref().is_some_and(Dispatch::is_open);
            if is_done && !goes_on {
                return ListedTask::Done {
                    id: task.id,
                    title: task.title,
                    status: task.status,
                    assignee: task.assignee,
                    parent_id: task.parent_id,
                    latest_dispatch: latest_dispatch.map(BriefDispatch::from),
                    latest_handoff: latest_handoff.map(|h| RecordRef { id: h.id, at: h.at }),
                    latest_progress: latest_progress.map(|p| RecordRef { id: p.id, at: p.at }),
                };
            }
            // A window of version 0.2.0 tells the reviewer to read the task here.
            let task = if is_done { BriefTask::whole(task) } else { BriefTask::new(task) };
            ListedTask::Open(Box::new(TaskWithHandoff {
                task,
                latest_handoff,
                latest_progress,
                latest_dispatch,
            }))
        };
        let all = self.list_tasks_with_handoff(project_id, include_done)?;
        Ok(all.into_iter().map(brief).collect())
    }

    pub fn task_history(&self, project_id: i64, task_id: i64) -> Result<TaskHistory> {
        find_task(&self.conn, project_id, task_id)?;
        let handoffs = self
            .conn
            .prepare("SELECT * FROM handoffs WHERE task_id = ?1 ORDER BY id")?
            .query_map([task_id], Handoff::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(TaskHistory {
            events: self.task_events(task_id)?,
            handoffs,
            dispatches: self.dispatches_of(task_id)?,
            progress: self.progress_of(task_id)?,
            pauses: self.pauses_of(task_id)?,
        })
    }

    pub fn task_details(&self, project_id: i64, task_id: i64) -> Result<TaskDetails> {
        let task = find_task(&self.conn, project_id, task_id)?;
        let TaskHistory { mut handoffs, mut progress, mut dispatches, .. } =
            self.task_history(project_id, task_id)?;
        handoffs.reverse();
        progress.reverse();
        dispatches.reverse();
        dispatches.truncate(DETAILS);
        let old_handoffs = handoffs.split_off(handoffs.len().min(DETAILS));
        let old_progress = progress.split_off(progress.len().min(DETAILS));
        Ok(TaskDetails {
            task,
            handoffs,
            progress,
            dispatches,
            earlier_handoffs: old_handoffs.iter().map(|h| h.id).collect(),
            earlier_progress: old_progress.iter().map(|p| p.id).collect(),
        })
    }

    /// All of the project, newest first.
    pub fn decisions(&self, project_id: i64) -> Result<Vec<Decision>> {
        self.latest_decisions(project_id, -1)
    }

    /// A negative `limit` means all.
    fn latest_decisions(&self, project_id: i64, limit: i64) -> Result<Vec<Decision>> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM decisions WHERE project_id = ?1 ORDER BY id DESC LIMIT ?2")?;
        let rows = stmt.query_map([project_id, limit], Decision::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn add_decision(&self, project_id: i64, content: &str, reason: &str) -> Result<Decision> {
        if content.trim().is_empty() {
            return Err(Error::Invalid("decision content is empty".into()));
        }
        let at = now(&self.conn)?;
        self.conn.execute(
            "INSERT INTO decisions (project_id, content, reason, at) VALUES (?1, ?2, ?3, ?4)",
            params![project_id, content, reason, at],
        )?;
        let id = self.conn.last_insert_rowid();
        Ok(Decision { id, content: content.to_owned(), reason: reason.to_owned(), at })
    }

    /// The same for agents: see [`Store::list_tasks_for_agent`].
    pub fn context_for_agent(&self, project_id: i64) -> Result<Context<ContextTask>> {
        let Context { project, tasks, handoffs, decisions, progress, notes } =
            self.context(project_id)?;
        let mut dispatches = self.latest_dispatches(project_id)?;
        let tasks = tasks.into_iter().map(|task| {
            let latest = dispatches.remove(&task.id).filter(Dispatch::is_open);
            ContextTask {
                task: BriefTask::new(task),
                latest_dispatch: latest.map(BriefDispatch::from),
            }
        });
        Ok(Context { project, tasks: tasks.collect(), handoffs, decisions, progress, notes })
    }

    pub fn context(&self, project_id: i64) -> Result<Context> {
        let project = self.conn.query_row(
            "SELECT * FROM projects WHERE id = ?1",
            [project_id],
            Project::from_row,
        )?;
        let handoffs = self
            .conn
            .prepare(
                // An agent goes on with an open task, so the latest of each comes
                // first. What was handed over in others only fills the rest.
                "SELECT h.* FROM handoffs h JOIN tasks t ON t.id = h.task_id
                 WHERE h.project_id = ?1
                 ORDER BY (t.status <> 'done' AND h.id =
                     (SELECT max(id) FROM handoffs WHERE task_id = h.task_id)) DESC, h.id DESC
                 LIMIT ?2",
            )?
            .query_map([project_id, CONTEXT_HANDOFFS], Handoff::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        let decisions = self.latest_decisions(project_id, CONTEXT_DECISIONS)?;
        Ok(Context {
            project,
            tasks: self.list_tasks(project_id, false)?,
            handoffs,
            decisions,
            progress: self.context_progress(project_id)?,
            notes: self.context_notes(project_id)?,
        })
    }
}

/// The work of [`Store::add_handoff`]. The caller owns the transaction.
pub(crate) fn insert_handoff(conn: &Connection, project_id: i64, h: NewHandoff) -> Result<Handoff> {
    if h.done.trim().is_empty() && h.next.trim().is_empty() {
        return Err(Error::Invalid("handoff has no text in `done` or `next`".into()));
    }
    let request = h.request.map(|code| code.trim().to_owned()).filter(|code| !code.is_empty());
    find_task(conn, project_id, h.task_id)?;
    let at = now(conn)?;
    conn.execute(
        "INSERT INTO handoffs (project_id, task_id, from_agent, to_agent, done, next, at, request)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![project_id, h.task_id, h.from, h.to, h.done, h.next, at, request],
    )?;
    let id = conn.last_insert_rowid();
    if h.to.is_some() {
        let patch = TaskPatch { status: Some(Status::Todo), assignee: h.to, ..Default::default() };
        patch_task(conn, project_id, h.task_id, patch)?;
    }
    let NewHandoff { task_id, from, to, done, next, .. } = h;
    Ok(Handoff { id, task_id, from, to, done, next, at, request })
}
