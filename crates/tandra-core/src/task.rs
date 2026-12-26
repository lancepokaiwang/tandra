use std::str::FromStr;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::db::now;
use crate::{Error, Result, Store};

/// Defines an enum whose text form is shared by JSON, SQLite and the CLI.
macro_rules! text_enum {
    ($name:ident, $what:literal, { $($variant:ident = $text:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
        pub enum $name {
            $(#[serde(rename = $text)] $variant),+
        }

        impl $name {
            pub const ALL: &[$name] = &[$($name::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $text),+ }
            }
        }

        impl FromStr for $name {
            type Err = Error;

            fn from_str(s: &str) -> Result<Self> {
                match s {
                    $($text => Ok($name::$variant),)+
                    _ => Err(Error::Invalid(format!(
                        "unknown {} `{s}`; expected one of: {}", $what, [$($text),+].join(", ")
                    ))),
                }
            }
        }

        impl ToSql for $name {
            fn to_sql(&self, a: Assign) -> rusqlite::Result<()> {
                self.as_str().to_sql(a)
            }
        }

        impl FromSql for $name {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                value.as_str()?.parse().map_err(|e: Error| FromSqlError::Other(Box::new(e)))
            }
        }
    };
}
pub(crate) use text_enum;

text_enum!(Status, "status", {
    Todo = "todo",
    InProgress = "in_progress",
    Waiting = "waiting",
    Done = "done",
});

text_enum!(Agent, "agent", {
    ClaudeCode = "claude-code",
    Codex = "codex",
    Antigravity = "antigravity",
});

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Task {
    pub id: i64,
    pub project_id: i64,
    pub title: String,
    pub description: String,
    pub status: Status,
    pub assignee: Option<Agent>,
    pub updated_at: String,
    /// The bigger task that this one is a part of.
    pub parent_id: Option<i64>,
    /// Tasks that come before this one, in order of their numbers.
    pub after: Vec<i64>,
}

/// Every task with the tasks that come before it. Some of those can be gone.
const SELECT: &str = "SELECT tasks.*, (SELECT group_concat(after_id) FROM task_order
    JOIN tasks AS before ON before.id = after_id
    WHERE task_id = tasks.id) AS after_ids FROM tasks";

/// Fields left as `None` stay unchanged.
#[derive(Debug, Clone, Default)]
pub struct TaskPatch {
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<Status>,
    pub assignee: Option<Agent>,
    /// Leaves the task to nobody. Counts only without `assignee`.
    pub unassign: bool,
    /// 0 makes it a task of its own again.
    pub parent_id: Option<i64>,
    /// Replaces the whole list.
    pub after: Option<Vec<i64>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskEvent {
    pub task_id: i64,
    /// `None` when the task was created.
    pub from: Option<Status>,
    pub to: Status,
    /// RFC 3339, UTC.
    pub at: String,
}

impl Task {
    fn from_row(row: &Row) -> rusqlite::Result<Task> {
        let after: Option<String> = row.get("after_ids")?;
        let mut after: Vec<i64> =
            after.iter().flat_map(|ids| ids.split(',')).filter_map(|id| id.parse().ok()).collect();
        after.sort_unstable();
        Ok(Task {
            id: row.get("id")?,
            project_id: row.get("project_id")?,
            title: row.get("title")?,
            description: row.get("description")?,
            status: row.get("status")?,
            assignee: row.get("assignee")?,
            updated_at: row.get("updated_at")?,
            parent_id: row.get("parent_id")?,
            after,
        })
    }
}

impl Store {
    pub fn create_task(
        &self,
        project_id: i64,
        title: &str,
        description: &str,
        assignee: Option<Agent>,
    ) -> Result<Task> {
        self.create_part(project_id, title, description, assignee, None, &[])
    }

    /// Creates a task that is a part of `parent_id` and comes after others.
    pub fn create_part(
        &self,
        project_id: i64,
        title: &str,
        description: &str,
        assignee: Option<Agent>,
        parent_id: Option<i64>,
        after: &[i64],
    ) -> Result<Task> {
        require_title(title)?;
        let tx = self.write_tx()?;
        let at = now(&tx)?;
        tx.execute(
            "INSERT INTO tasks (project_id, title, description, status, assignee, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![project_id, title, description, Status::Todo, assignee, at],
        )?;
        let id = tx.last_insert_rowid();
        insert_event(&tx, id, None, Status::Todo, &at)?;
        set_parent(&tx, project_id, id, parent_id)?;
        set_after(&tx, project_id, id, after)?;
        let task = find_task(&tx, project_id, id)?;
        tx.commit()?;
        Ok(task)
    }

    pub fn update_task(&self, project_id: i64, task_id: i64, patch: TaskPatch) -> Result<Task> {
        let tx = self.write_tx()?;
        let task = patch_task(&tx, project_id, task_id, patch)?;
        tx.commit()?;
        Ok(task)
    }

    /// Deletes a task with its handoffs and dispatches. Refuses while an agent
    /// works on it, and while other work waits for it: that would start then.
    pub fn delete_task(&self, project_id: i64, task_id: i64) -> Result<()> {
        let tx = self.write_tx()?;
        find_task(&tx, project_id, task_id)?;
        let is = |sql: &str| tx.query_row(sql, [task_id], |r| r.get::<_, bool>(0));
        if is("SELECT EXISTS (SELECT 1 FROM dispatches
               WHERE task_id = ?1 AND status IN ('running', 'waiting'))")?
        {
            return Err(Error::InUse(format!("a dispatch of task {task_id} is running")));
        }
        if is("SELECT EXISTS (SELECT 1 FROM dispatch_dependencies
               JOIN dispatches ON dispatches.id = dispatch_id
               WHERE dispatch_dependencies.task_id = ?1 AND dispatches.task_id <> ?1
               AND status IN ('pending', 'queued'))")?
        {
            return Err(Error::InUse(format!("a dispatch waits for task {task_id}")));
        }
        for table in [
            "dispatch_conversations WHERE dispatch_id IN
                 (SELECT id FROM dispatches WHERE task_id = ?1)",
            "dispatch_dependencies WHERE task_id = ?1 OR dispatch_id IN
                 (SELECT id FROM dispatches WHERE task_id = ?1)",
            "dispatches WHERE task_id = ?1",
            "handoffs WHERE task_id = ?1",
            "task_events WHERE task_id = ?1",
            "task_order WHERE task_id = ?1 OR after_id = ?1",
            "tasks WHERE id = ?1",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [task_id])?;
        }
        // Its parts are still work to do.
        tx.execute("UPDATE tasks SET parent_id = NULL WHERE parent_id = ?1", [task_id])?;
        tx.commit()?;
        Ok(())
    }

    /// Newest first.
    pub fn list_tasks(&self, project_id: i64, include_done: bool) -> Result<Vec<Task>> {
        let mut stmt = self.conn.prepare(&format!(
            "{SELECT} WHERE project_id = ?1 AND (?2 OR status <> ?3) ORDER BY id DESC"
        ))?;
        let rows =
            stmt.query_map(params![project_id, include_done, Status::Done], Task::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Oldest first.
    pub fn task_events(&self, task_id: i64) -> Result<Vec<TaskEvent>> {
        let mut stmt = self.conn.prepare(
            "SELECT task_id, from_status, to_status, at FROM task_events
             WHERE task_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([task_id], |r| {
            Ok(TaskEvent { task_id: r.get(0)?, from: r.get(1)?, to: r.get(2)?, at: r.get(3)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

/// Applies a patch and records a status event if the status changed. The
/// caller owns the transaction, so both writes succeed or fail together.
pub(crate) fn patch_task(
    conn: &Connection,
    project_id: i64,
    task_id: i64,
    patch: TaskPatch,
) -> Result<Task> {
    find_task(conn, project_id, task_id)?;
    if let Some(title) = &patch.title {
        require_title(title)?;
    }
    if let Some(parent) = patch.parent_id {
        set_parent(conn, project_id, task_id, Some(parent).filter(|&id| id != 0))?;
    }
    if let Some(after) = &patch.after {
        set_after(conn, project_id, task_id, after)?;
    }
    let old = find_task(conn, project_id, task_id)?;
    let new = Task {
        title: patch.title.unwrap_or(old.title),
        description: patch.description.unwrap_or(old.description),
        status: patch.status.unwrap_or(old.status),
        assignee: patch.assignee.or(old.assignee.filter(|_| !patch.unassign)),
        updated_at: now(conn)?,
        ..old
    };
    conn.execute(
        "UPDATE tasks SET title = ?1, description = ?2, status = ?3, assignee = ?4, updated_at = ?5
         WHERE id = ?6",
        params![new.title, new.description, new.status, new.assignee, new.updated_at, new.id],
    )?;
    if new.status != old.status {
        insert_event(conn, new.id, Some(old.status), new.status, &new.updated_at)?;
    }
    Ok(new)
}

pub(crate) fn find_task(conn: &Connection, project_id: i64, task_id: i64) -> Result<Task> {
    conn.query_row(
        &format!("{SELECT} WHERE id = ?1 AND project_id = ?2"),
        [task_id, project_id],
        Task::from_row,
    )
    .optional()?
    .ok_or(Error::NotFound(task_id))
}

fn set_parent(conn: &Connection, project_id: i64, task_id: i64, parent: Option<i64>) -> Result<()> {
    if let Some(parent) = parent {
        find_task(conn, project_id, parent)?;
        let inside: bool = conn.query_row(
            "WITH RECURSIVE above(id) AS (
                 VALUES (?1)
                 UNION
                 SELECT parent_id FROM tasks JOIN above USING (id) WHERE parent_id IS NOT NULL
             )
             SELECT EXISTS (SELECT 1 FROM above WHERE id = ?2)",
            [parent, task_id],
            |r| r.get(0),
        )?;
        if inside {
            return Err(Error::Invalid(format!(
                "task {task_id} cannot be a part of task {parent}, which is that task or a part of it"
            )));
        }
    }
    conn.execute("UPDATE tasks SET parent_id = ?1 WHERE id = ?2", params![parent, task_id])?;
    Ok(())
}

fn set_after(conn: &Connection, project_id: i64, task_id: i64, after: &[i64]) -> Result<()> {
    conn.execute("DELETE FROM task_order WHERE task_id = ?1", [task_id])?;
    for &before in after {
        find_task(conn, project_id, before)?;
        let circle: bool = conn.query_row(
            "WITH RECURSIVE earlier(id) AS (
                 VALUES (?1)
                 UNION
                 SELECT after_id FROM task_order JOIN earlier ON task_id = earlier.id
             )
             SELECT EXISTS (SELECT 1 FROM earlier WHERE id = ?2)",
            [before, task_id],
            |r| r.get(0),
        )?;
        if circle {
            return Err(Error::Invalid(format!(
                "task {task_id} cannot come after task {before}, which is that task or comes after it"
            )));
        }
        conn.execute(
            "INSERT OR IGNORE INTO task_order (task_id, after_id) VALUES (?1, ?2)",
            [task_id, before],
        )?;
    }
    Ok(())
}

fn insert_event(
    conn: &Connection,
    task_id: i64,
    from: Option<Status>,
    to: Status,
    at: &str,
) -> Result<()> {
    conn.execute(
        "INSERT INTO task_events (task_id, from_status, to_status, at) VALUES (?1, ?2, ?3, ?4)",
        params![task_id, from, to, at],
    )?;
    Ok(())
}

fn require_title(title: &str) -> Result<()> {
    if title.trim().is_empty() {
        return Err(Error::Invalid("task title is empty".into()));
    }
    Ok(())
}
