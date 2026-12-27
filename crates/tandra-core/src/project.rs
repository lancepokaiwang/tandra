use rusqlite::{ErrorCode, Row, params};
use serde::Serialize;

use crate::path::{contains, is_absolute, path_key, real_key};
use crate::{Error, Result, Store};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Project {
    pub id: i64,
    pub name: String,
    /// The folder as the user entered it, for display.
    pub path: String,
    /// Whether new dispatches start without asking the user.
    pub auto_dispatch: bool,
}

impl Project {
    pub(crate) fn from_row(row: &Row) -> rusqlite::Result<Project> {
        Ok(Project {
            id: row.get("id")?,
            name: row.get("name")?,
            path: row.get("path")?,
            auto_dispatch: row.get("auto_dispatch")?,
        })
    }
}

impl Store {
    pub fn add_project(&self, name: &str, path: &str) -> Result<Project> {
        let (name, path) = (name.trim(), path.trim());
        if name.is_empty() {
            return Err(Error::Invalid("project name is empty".into()));
        }
        let key = path_key(path);
        if !is_absolute(&key) {
            return Err(Error::Invalid(format!("project path `{path}` is not absolute")));
        }
        if let Some(real) = real_key(path)
            && self.list_projects()?.iter().any(|p| real_key(&p.path).as_ref() == Some(&real))
        {
            return Err(Error::DuplicateProject(path.to_owned()));
        }
        self.conn
            .execute(
                "INSERT INTO projects (name, path, path_key) VALUES (?1, ?2, ?3)",
                params![name, path, key],
            )
            .map_err(|e| match e.sqlite_error_code() {
                Some(ErrorCode::ConstraintViolation) => Error::DuplicateProject(path.to_owned()),
                _ => Error::Db(e),
            })?;
        Ok(Project {
            id: self.conn.last_insert_rowid(),
            name: name.to_owned(),
            path: path.to_owned(),
            auto_dispatch: false,
        })
    }

    pub fn rename_project(&self, id: i64, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Invalid("project name is empty".into()));
        }
        let changed =
            self.conn.execute("UPDATE projects SET name = ?1 WHERE id = ?2", params![name, id])?;
        if changed == 0 { Err(Error::UnknownProject(format!("#{id}"))) } else { Ok(()) }
    }

    /// Forgets the project with all of its records. Its folder stays as it is.
    /// Refuses while an agent works on a dispatch, which could not report any
    /// more.
    pub fn remove_project(&self, id: i64) -> Result<()> {
        let tx = self.write_tx()?;
        let running: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM dispatches
             WHERE project_id = ?1 AND status IN ('running', 'waiting'))",
            [id],
            |r| r.get(0),
        )?;
        if running {
            return Err(Error::InUse("a dispatch of this project is running".into()));
        }
        for table in [
            "dispatch_conversations WHERE dispatch_id IN
                 (SELECT id FROM dispatches WHERE project_id = ?1)",
            "dispatch_dependencies WHERE dispatch_id IN
                 (SELECT id FROM dispatches WHERE project_id = ?1)",
            "dispatches WHERE project_id = ?1",
            "handoffs WHERE project_id = ?1",
            "decisions WHERE project_id = ?1",
            "task_events WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?1)",
            "task_order WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?1)",
            "checklist WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?1)",
            "task_pauses WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?1)",
            "task_progress WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?1)",
            "notes WHERE project_id = ?1",
            "tasks WHERE project_id = ?1",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [id])?;
        }
        if tx.execute("DELETE FROM projects WHERE id = ?1", [id])? == 0 {
            return Err(Error::UnknownProject(format!("#{id}")));
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let mut stmt = self.conn.prepare("SELECT * FROM projects ORDER BY id")?;
        let rows = stmt.query_map([], Project::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Finds the project whose folder is `path` or its closest ancestor. Links
    /// are followed only when the path as written matches nothing.
    pub fn resolve_project(&self, path: &str) -> Result<Project> {
        let projects = self.list_projects()?;
        let closest = |path: &str, key_of: &dyn Fn(&str) -> Option<String>| {
            let key = key_of(path)?;
            projects
                .iter()
                .filter_map(|p| Some((key_of(&p.path)?, p)))
                .filter(|(folder, _)| contains(folder, &key))
                .max_by_key(|(folder, _)| folder.len())
                .map(|(_, p)| p.clone())
        };
        closest(path, &|p| Some(path_key(p)))
            .or_else(|| closest(path, &real_key))
            .ok_or_else(|| Error::UnknownProject(path.to_owned()))
    }
}
