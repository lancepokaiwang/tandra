use rusqlite::Row;
use serde::Serialize;

use crate::{Agent, Result, Status, Store};

/// What the events of one task add up to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Work {
    pub task_id: i64,
    pub project_id: i64,
    pub status: Status,
    /// Who has the task now. Events do not say who had it before.
    pub assignee: Option<Agent>,
    /// How long it was in progress, until now if it still is.
    pub seconds: i64,
    /// When it was finished, if it is. RFC 3339, UTC.
    pub done_at: Option<String>,
}

impl Work {
    fn from_row(row: &Row) -> rusqlite::Result<Work> {
        Ok(Work {
            task_id: row.get("id")?,
            project_id: row.get("project_id")?,
            status: row.get("status")?,
            assignee: row.get("assignee")?,
            seconds: row.get("seconds")?,
            done_at: row.get("done_at")?,
        })
    }
}

impl Store {
    /// All tasks of all projects. `now` is in RFC 3339.
    pub fn work(&self, now: &str) -> Result<Vec<Work>> {
        let mut stmt = self.conn.prepare(
            "WITH spans AS (
                 SELECT task_id, to_status, at,
                        LEAD(at, 1, ?1) OVER (PARTITION BY task_id ORDER BY id) AS until
                 FROM task_events
             )
             SELECT t.id, t.project_id, t.status, t.assignee,
                    CAST(ROUND(COALESCE(SUM(
                        MAX(0, julianday(s.until) - julianday(s.at))
                    ) FILTER (WHERE s.to_status = 'in_progress'), 0) * 86400) AS INTEGER)
                        AS seconds,
                    CASE t.status WHEN 'done' THEN
                        MAX(s.at) FILTER (WHERE s.to_status = 'done') END AS done_at
             FROM tasks t LEFT JOIN spans s ON s.task_id = t.id
             GROUP BY t.id ORDER BY t.id",
        )?;
        let rows = stmt.query_map([now], Work::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
