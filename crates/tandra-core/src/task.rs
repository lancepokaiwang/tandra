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
    /// Why nobody should work on it now.
    pub paused: Option<String>,
    /// Whether the user has paused it. Then only they decide when it goes on.
    pub paused_by_user: bool,
    pub checklist: Vec<CheckItem>,
}

/// A task among others, as an agent sees it. Everybody reads the lists, but a
/// long description only matters to who starts the task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BriefTask {
    pub id: i64,
    pub project_id: i64,
    pub title: String,
    pub description: String,
    pub status: Status,
    pub assignee: Option<Agent>,
    /// Only with all of the description, because a description can be replaced
    /// only by who has read it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    pub parent_id: Option<i64>,
    pub after: Vec<i64>,
    pub paused: Option<String>,
    pub paused_by_user: bool,
    pub checklist: Vec<CheckItem>,
}

const BRIEF: usize = 1500;
const CUT: &str = " more characters: read them with get_task before you work on it)";

/// Whether the text ends as a cut description does.
fn is_cut(text: &str) -> bool {
    text.trim_end()
        .strip_suffix(CUT)
        .and_then(|rest| rest.rsplit_once("… ("))
        .is_some_and(|(_, count)| !count.is_empty() && count.bytes().all(|b| b.is_ascii_digit()))
}

impl BriefTask {
    pub(crate) fn whole(task: Task) -> BriefTask {
        let Task { id, project_id, title, description, status, assignee, updated_at, .. } = task;
        let Task { parent_id, after, paused, paused_by_user, checklist, .. } = task;
        BriefTask {
            id,
            project_id,
            title,
            description,
            status,
            assignee,
            updated_at: Some(updated_at),
            parent_id,
            after,
            paused,
            paused_by_user,
            checklist,
        }
    }

    /// Cuts a long description, but not of a task in progress: who works on it
    /// may read it here again after their conversation was summarized.
    pub(crate) fn new(task: Task) -> BriefTask {
        let mut brief = BriefTask::whole(task);
        let more = brief.description.chars().count().saturating_sub(BRIEF);
        if more > 0 && brief.status != Status::InProgress {
            let start: String = brief.description.chars().take(BRIEF).collect();
            brief.description = format!("{start}… ({more}{CUT}");
            brief.updated_at = None;
        }
        brief
    }
}

/// One thing that has to be true before the task is done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckItem {
    pub id: i64,
    pub text: String,
    pub done: bool,
}

const MAX_ITEMS: usize = 50;

/// Every task with the tasks that come before it. Some of those can be gone.
const SELECT: &str = "SELECT tasks.*, (SELECT group_concat(after_id) FROM task_order
    JOIN tasks AS before ON before.id = after_id
    WHERE task_id = tasks.id) AS after_ids,
    (SELECT json_group_array(json_object('id', id, 'text', text,
            'done', json(iif(done, 'true', 'false'))) ORDER BY place)
        FROM checklist WHERE task_id = tasks.id) AS items FROM tasks";

#[derive(Debug, Clone, Default)]
pub struct NewTask {
    pub title: String,
    pub description: String,
    pub assignee: Option<Agent>,
    pub parent_id: Option<i64>,
    pub after: Vec<i64>,
    pub checklist: Vec<String>,
}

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
    /// Replaces the whole list. What has the same text stays checked.
    pub checklist: Option<Vec<String>>,
    /// The list that was changed. What others have added since then stays.
    pub checklist_before: Option<Vec<String>>,
    /// Ends a pause, because the user is the one who changes the task.
    pub resume: bool,
}

/// A pause of a task, or its end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pause {
    /// `None` when it ended.
    pub reason: Option<String>,
    pub at: String,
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
        let items: String = row.get("items")?;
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
            paused: row.get("paused")?,
            paused_by_user: row.get("paused_by_user")?,
            checklist: serde_json::from_str(&items).unwrap_or_default(),
        })
    }
}

/// What an agent hears about a task that it has changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Updated {
    #[serde(flatten)]
    pub task: Task,
    /// Another conversation may be working on it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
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
        let (title, description, after) = (title.into(), description.into(), after.to_vec());
        let new = NewTask { title, description, assignee, parent_id, after, checklist: Vec::new() };
        self.create(project_id, new)
    }

    pub fn create(&self, project_id: i64, new: NewTask) -> Result<Task> {
        require_title(&new.title)?;
        let tx = self.write_tx()?;
        let at = now(&tx)?;
        tx.execute(
            "INSERT INTO tasks (project_id, title, description, status, assignee, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![project_id, new.title, new.description, Status::Todo, new.assignee, at],
        )?;
        let id = tx.last_insert_rowid();
        insert_event(&tx, id, None, Status::Todo, &at)?;
        set_parent(&tx, project_id, id, new.parent_id)?;
        set_after(&tx, project_id, id, &new.after)?;
        set_checklist(&tx, id, &new.checklist, None)?;
        let task = find_task(&tx, project_id, id)?;
        tx.commit()?;
        Ok(task)
    }

    /// Nobody should go on with the task until [`Store::resume_task`]. It goes
    /// back to `todo`, so its time does not count any more.
    pub fn pause_task(
        &self,
        project_id: i64,
        task_id: i64,
        reason: &str,
        by_user: bool,
    ) -> Result<Task> {
        let reason = reason.trim();
        if reason.is_empty() {
            return Err(Error::Invalid("say in `reason` why the task is paused".into()));
        }
        let tx = self.write_tx()?;
        let old = find_task(&tx, project_id, task_id)?;
        if old.status == Status::Done {
            return Err(Error::Invalid(format!("task {task_id} is already done")));
        }
        if let (false, true, Some(reason)) = (by_user, old.paused_by_user, &old.paused) {
            return Err(Error::Invalid(format!(
                "the user has already paused task {task_id}: {reason}. Leave it as it is"
            )));
        }
        let patch = TaskPatch { status: Some(Status::Todo), ..Default::default() };
        patch_task(&tx, project_id, task_id, patch)?;
        set_paused(&tx, task_id, Some(reason), by_user)?;
        let task = find_task(&tx, project_id, task_id)?;
        tx.commit()?;
        Ok(task)
    }

    /// A pause of the user ends only if they want it.
    pub fn resume_task(&self, project_id: i64, task_id: i64, user_asked: bool) -> Result<Task> {
        let tx = self.write_tx()?;
        let old = find_task(&tx, project_id, task_id)?;
        if let Some(reason) = &old.paused {
            if old.paused_by_user && !user_asked {
                return Err(Error::Invalid(format!(
                    "the user has paused task {task_id}: {reason}. Ask them, and set \
                     `user_asked` only if they say that it should go on"
                )));
            }
            set_paused(&tx, task_id, None, false)?;
        }
        let task = find_task(&tx, project_id, task_id)?;
        tx.commit()?;
        Ok(task)
    }

    /// Checks items of the list, or takes the checks away.
    pub fn check_items(
        &self,
        project_id: i64,
        task_id: i64,
        items: &[i64],
        done: bool,
    ) -> Result<Task> {
        let tx = self.write_tx()?;
        find_task(&tx, project_id, task_id)?;
        for item in items {
            let sql = "UPDATE checklist SET done = ?1 WHERE id = ?2 AND task_id = ?3";
            if tx.execute(sql, params![done, item, task_id])? == 0 {
                return Err(Error::Invalid(format!(
                    "task {task_id} has no checklist item {item}; read the task again"
                )));
            }
        }
        tx.execute("UPDATE tasks SET updated_at = ?1 WHERE id = ?2", params![now(&tx)?, task_id])?;
        let task = find_task(&tx, project_id, task_id)?;
        tx.commit()?;
        Ok(task)
    }

    /// Oldest first.
    pub(crate) fn pauses_of(&self, task_id: i64) -> Result<Vec<Pause>> {
        let mut stmt = self
            .conn
            .prepare("SELECT reason, at FROM task_pauses WHERE task_id = ?1 ORDER BY id")?;
        let rows = stmt.query_map([task_id], |r| Ok(Pause { reason: r.get(0)?, at: r.get(1)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn update_task(&self, project_id: i64, task_id: i64, patch: TaskPatch) -> Result<Task> {
        let tx = self.write_tx()?;
        let task = patch_task(&tx, project_id, task_id, patch)?;
        tx.commit()?;
        Ok(task)
    }

    /// Like [`Store::update_task`], but the words of others are safe. An agent
    /// replaces a description or a checklist only as it has read it, which
    /// `seen` proves: the `updated_at` of the task. It also hears if the task
    /// that it starts was in progress already. That is no error, because
    /// nobody can say which conversation is asking.
    pub fn update_task_as_agent(
        &self,
        project_id: i64,
        task_id: i64,
        patch: TaskPatch,
        seen: Option<&str>,
    ) -> Result<Updated> {
        if patch.description.as_deref().is_some_and(is_cut) {
            return Err(Error::Invalid(format!(
                "nothing was changed: this description ends where a list has cut it. Read all of \
                 task {task_id} with get_task first"
            )));
        }
        let tx = self.write_tx()?;
        let old = find_task(&tx, project_id, task_id)?;
        let items: Vec<&str> = old.checklist.iter().map(|item| item.text.as_str()).collect();
        let replaces = |new: &Option<String>, old: &str| {
            !old.trim().is_empty() && new.as_ref().is_some_and(|new| new != old)
        };
        let loses_items = patch.checklist.as_ref().is_some_and(|new| {
            items.iter().any(|item| !new.iter().any(|text| text.trim() == *item))
        });
        if (replaces(&patch.description, &old.description) || loses_items)
            && seen != Some(old.updated_at.as_str())
        {
            return Err(Error::Invalid(format!(
                "nothing was changed: to replace the description or items of the checklist of \
                 task {task_id}, give its `updated_at` as you have read it. Somebody may have \
                 changed it since. Keep what is still right in it, and try again with \
                 `updated_at` {}. The description is now:\n{}\nThe checklist is now:\n{}",
                old.updated_at,
                old.description,
                serde_json::to_string(&items).unwrap_or_default()
            )));
        }
        let starts = patch.status == Some(Status::InProgress);
        let warning = if starts && old.status == Status::InProgress {
            let since: Option<String> = tx.query_row(
                "SELECT max(at) FROM task_events WHERE task_id = ?1 AND to_status = ?2",
                params![task_id, Status::InProgress],
                |r| r.get(0),
            )?;
            Some(format!(
                "Task {task_id} was already in progress{}{}. If that was not you in this \
                 conversation, and the user has not told you to take it over, stop and ask them \
                 before you work on it.",
                old.assignee.map(|a| format!(", assigned to {}", a.as_str())).unwrap_or_default(),
                since.map(|at| format!(", since {at}")).unwrap_or_default(),
            ))
        } else {
            None
        };
        let task = patch_task(&tx, project_id, task_id, patch)?;
        tx.commit()?;
        Ok(Updated { task, warning })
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
            "checklist WHERE task_id = ?1",
            "task_pauses WHERE task_id = ?1",
            "task_progress WHERE task_id = ?1",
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
    if let Some(checklist) = &patch.checklist {
        set_checklist(conn, task_id, checklist, patch.checklist_before.as_deref())?;
    }
    let mut old = find_task(conn, project_id, task_id)?;
    if let Some(reason) = &old.paused {
        // A pause of the user outlives `done`, so that opening the task again does not end it.
        let over = patch.status == Some(Status::Done) || old.status == Status::Done;
        match patch.status {
            _ if patch.resume || (over && !old.paused_by_user) => {
                set_paused(conn, task_id, None, false)?;
                old.paused = None;
                old.paused_by_user = false;
            }
            Some(Status::InProgress) => {
                return Err(Error::Invalid(format!(
                    "task {task_id} is paused: {reason}. If the user wants it to go on, \
                     call resume_task first"
                )));
            }
            _ => {}
        }
    }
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

fn set_checklist(
    conn: &Connection,
    task_id: i64,
    items: &[String],
    before: Option<&[String]>,
) -> Result<()> {
    if items.len() > MAX_ITEMS {
        return Err(Error::Invalid(format!("a checklist has at most {MAX_ITEMS} items")));
    }
    let mut left: Vec<CheckItem> = conn
        .prepare("SELECT id, text, done FROM checklist WHERE task_id = ?1 ORDER BY place")?
        .query_map([task_id], |r| {
            Ok(CheckItem { id: r.get(0)?, text: r.get(1)?, done: r.get(2)? })
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (place, text) in (0_i64..).zip(items.iter().map(|text| text.trim())) {
        if text.is_empty() {
            return Err(Error::Invalid("an item of the checklist is empty".into()));
        }
        if let Some(at) = left.iter().position(|item| item.text == text) {
            let id = left.remove(at).id;
            conn.execute("UPDATE checklist SET place = ?1 WHERE id = ?2", params![place, id])?;
        } else {
            conn.execute(
                "INSERT INTO checklist (task_id, place, text) VALUES (?1, ?2, ?3)",
                params![task_id, place, text],
            )?;
        }
    }
    let is_new = |item: &CheckItem| before.is_some_and(|before| !before.contains(&item.text));
    let (added, gone): (Vec<_>, Vec<_>) = left.into_iter().partition(is_new);
    if items.len() + added.len() > MAX_ITEMS {
        return Err(Error::Invalid(format!("a checklist has at most {MAX_ITEMS} items")));
    }
    for (place, item) in (items.len() as i64..).zip(added) {
        conn.execute("UPDATE checklist SET place = ?1 WHERE id = ?2", params![place, item.id])?;
    }
    for item in gone {
        conn.execute("DELETE FROM checklist WHERE id = ?1", [item.id])?;
    }
    Ok(())
}

fn set_paused(conn: &Connection, task_id: i64, reason: Option<&str>, by_user: bool) -> Result<()> {
    let at = now(conn)?;
    conn.execute(
        "UPDATE tasks SET paused = ?1, updated_at = ?2, paused_by_user = ?3 WHERE id = ?4",
        params![reason, at, by_user, task_id],
    )?;
    conn.execute(
        "INSERT INTO task_pauses (task_id, reason, at) VALUES (?1, ?2, ?3)",
        params![task_id, reason, at],
    )?;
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
