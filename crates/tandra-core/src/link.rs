//! Which conversation has dispatched work, and which ones have done it.

use rusqlite::{Row, params};
use serde::Serialize;

use crate::dispatch::find_dispatch;
use crate::{Agent, DispatchKind, Error, Result, Status, Store};

/// A conversation that a dispatch has started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DispatchLink {
    pub dispatch_id: i64,
    pub task_id: i64,
    /// Of the task.
    pub title: String,
    pub kind: DispatchKind,
    pub agent: Agent,
    pub conversation: String,
    /// `None` if the work was dispatched outside of the window.
    pub parent: Option<LinkParent>,
    /// Of the task.
    pub status: Status,
}

/// The conversation that has dispatched the work, also for its review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LinkParent {
    pub agent: Agent,
    pub conversation: String,
}

impl Store {
    /// Notes the conversation of one attempt. Attempt 0 stands for the
    /// conversation that has dispatched the work. What was noted first stays.
    pub fn link_dispatch(
        &self,
        project_id: i64,
        id: i64,
        attempt: i64,
        conversation: &str,
    ) -> Result<()> {
        let tx = self.write_tx()?;
        let dispatch = find_dispatch(&tx, project_id, id)?;
        if !(0..=dispatch.attempts).contains(&attempt) {
            return Err(Error::Invalid(format!("dispatch {id} has no attempt {attempt}")));
        }
        if conversation.trim().is_empty() {
            return Err(Error::Invalid("the conversation has no id".into()));
        }
        tx.execute(
            "INSERT OR IGNORE INTO dispatch_conversations (dispatch_id, attempt, conversation)
             VALUES (?1, ?2, ?3)",
            params![id, attempt, conversation],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// The conversations that dispatches of the project have started, the
    /// oldest first.
    pub fn dispatch_links(&self, project_id: i64) -> Result<Vec<DispatchLink>> {
        let mut stmt = self.conn.prepare(
            "SELECT run.id, run.task_id, tasks.title, tasks.status, run.kind, run.to_agent, own.conversation,
                    work.from_agent, parent.conversation AS parent
             FROM dispatch_conversations AS own
             JOIN dispatches AS run ON run.id = own.dispatch_id
             JOIN tasks ON tasks.id = run.task_id
             JOIN dispatches AS work ON work.id = coalesce(run.work_id, run.id)
             LEFT JOIN dispatch_conversations AS parent
                 ON parent.dispatch_id = work.id AND parent.attempt = 0
             WHERE run.project_id = ?1 AND own.attempt > 0
             ORDER BY run.id, own.attempt",
        )?;
        let rows = stmt.query_map([project_id], from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

fn from_row(row: &Row) -> rusqlite::Result<DispatchLink> {
    let agent = row.get("from_agent")?;
    let parent: Option<String> = row.get("parent")?;
    Ok(DispatchLink {
        dispatch_id: row.get("id")?,
        task_id: row.get("task_id")?,
        title: row.get("title")?,
        kind: row.get("kind")?,
        agent: row.get("to_agent")?,
        conversation: row.get("conversation")?,
        parent: parent.map(|conversation| LinkParent { agent, conversation }),
        status: row.get("status")?,
    })
}
