use rusqlite::Row;
use serde::Serialize;

use crate::{Agent, Result, Status, Store};

/// Something that happened in a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Activity {
    pub project_id: i64,
    /// `None` for decisions, which belong to the whole project.
    pub task_id: Option<i64>,
    /// The title of the task, or the decision itself.
    pub title: String,
    /// RFC 3339, UTC.
    pub at: String,
    #[serde(flatten)]
    pub what: ActivityKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ActivityKind {
    Handoff {
        from: Agent,
        to: Option<Agent>,
        next: String,
    },
    /// `from` is `None` when the task was created.
    Status {
        from: Option<Status>,
        to: Status,
    },
    Decision {
        reason: String,
    },
}

impl Activity {
    fn from_row(row: &Row) -> rusqlite::Result<Activity> {
        let what = match row.get_ref("kind")?.as_str()? {
            "handoff" => ActivityKind::Handoff {
                from: row.get("a")?,
                to: row.get("b")?,
                next: row.get("detail")?,
            },
            "status" => ActivityKind::Status { from: row.get("a")?, to: row.get("b")? },
            _ => ActivityKind::Decision { reason: row.get("detail")? },
        };
        Ok(Activity {
            project_id: row.get("project_id")?,
            task_id: row.get("task_id")?,
            title: row.get("title")?,
            at: row.get("at")?,
            what,
        })
    }
}

impl Store {
    /// The latest events of all projects, newest first. Tasks that go back to
    /// `todo` are left out, because every handoff does that.
    pub fn activity(&self, limit: u32) -> Result<Vec<Activity>> {
        let mut stmt = self.conn.prepare(
            "SELECT 'handoff' AS kind, h.project_id, h.task_id, t.title,
                    h.from_agent AS a, h.to_agent AS b, h.next AS detail, h.at, 2 AS part, h.id
             FROM handoffs h JOIN tasks t ON t.id = h.task_id
             UNION ALL
             SELECT 'status', t.project_id, e.task_id, t.title,
                    e.from_status, e.to_status, '', e.at, 1, e.id
             FROM task_events e JOIN tasks t ON t.id = e.task_id
             WHERE e.from_status IS NULL OR e.to_status <> 'todo'
             UNION ALL
             SELECT 'decision', project_id, NULL, content, NULL, NULL, reason, at, 0, id
             FROM decisions
             ORDER BY at DESC, part DESC, id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], Activity::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
