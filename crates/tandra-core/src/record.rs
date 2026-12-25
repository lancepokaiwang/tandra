use rusqlite::{Row, params};
use serde::Serialize;

use crate::db::now;
use crate::task::{find_task, patch_task};
use crate::{Agent, Error, Project, Result, Status, Store, Task, TaskPatch};

const CONTEXT_HANDOFFS: i64 = 5;
const CONTEXT_DECISIONS: i64 = 10;

#[derive(Debug, Clone)]
pub struct NewHandoff {
    pub task_id: i64,
    pub from: Agent,
    /// The agent that should continue, or `None` to leave the task as it is.
    pub to: Option<Agent>,
    pub done: String,
    pub next: String,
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub id: i64,
    pub content: String,
    pub reason: String,
    pub at: String,
}

/// What an agent needs to resume work. Every list is newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Context {
    pub project: Project,
    /// Unfinished tasks only.
    pub tasks: Vec<Task>,
    pub handoffs: Vec<Handoff>,
    pub decisions: Vec<Decision>,
}

impl Handoff {
    fn from_row(row: &Row) -> rusqlite::Result<Handoff> {
        Ok(Handoff {
            id: row.get("id")?,
            task_id: row.get("task_id")?,
            from: row.get("from_agent")?,
            to: row.get("to_agent")?,
            done: row.get("done")?,
            next: row.get("next")?,
            at: row.get("at")?,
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
        find_task(&tx, project_id, h.task_id)?;
        let at = now(&tx)?;
        tx.execute(
            "INSERT INTO handoffs (project_id, task_id, from_agent, to_agent, done, next, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![project_id, h.task_id, h.from, h.to, h.done, h.next, at],
        )?;
        let id = tx.last_insert_rowid();
        if h.to.is_some() {
            let patch =
                TaskPatch { status: Some(Status::Todo), assignee: h.to, ..Default::default() };
            patch_task(&tx, project_id, h.task_id, patch)?;
        }
        tx.commit()?;
        let NewHandoff { task_id, from, to, done, next } = h;
        Ok(Handoff { id, task_id, from, to, done, next, at })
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

    pub fn context(&self, project_id: i64) -> Result<Context> {
        let project = self.conn.query_row(
            "SELECT id, name, path FROM projects WHERE id = ?1",
            [project_id],
            Project::from_row,
        )?;
        let handoffs = self
            .conn
            .prepare("SELECT * FROM handoffs WHERE project_id = ?1 ORDER BY id DESC LIMIT ?2")?
            .query_map([project_id, CONTEXT_HANDOFFS], Handoff::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        let decisions = self
            .conn
            .prepare("SELECT * FROM decisions WHERE project_id = ?1 ORDER BY id DESC LIMIT ?2")?
            .query_map([project_id, CONTEXT_DECISIONS], Decision::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Context { project, tasks: self.list_tasks(project_id, false)?, handoffs, decisions })
    }
}
