use rusqlite::{ErrorCode, Row, params};
use serde::Serialize;

use crate::path::{CASE_INSENSITIVE, contains, is_absolute, normalize_path};
use crate::{Error, Result, Store};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Project {
    pub id: i64,
    pub name: String,
    /// The folder as the user entered it, for display.
    pub path: String,
}

impl Project {
    pub(crate) fn from_row(row: &Row) -> rusqlite::Result<Project> {
        Ok(Project { id: row.get("id")?, name: row.get("name")?, path: row.get("path")? })
    }
}

impl Store {
    pub fn add_project(&self, name: &str, path: &str) -> Result<Project> {
        let (name, path) = (name.trim(), path.trim());
        if name.is_empty() {
            return Err(Error::Invalid("project name is empty".into()));
        }
        let key = normalize_path(path, CASE_INSENSITIVE);
        if !is_absolute(&key) {
            return Err(Error::Invalid(format!("project path `{path}` is not absolute")));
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
        })
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let mut stmt = self.conn.prepare("SELECT id, name, path FROM projects ORDER BY id")?;
        let rows = stmt.query_map([], Project::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Finds the project whose folder is `path` or its closest ancestor.
    pub fn resolve_project(&self, path: &str) -> Result<Project> {
        let key = normalize_path(path, CASE_INSENSITIVE);
        let mut stmt = self.conn.prepare(
            "SELECT id, name, path, path_key FROM projects ORDER BY length(path_key) DESC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if contains(&row.get::<_, String>("path_key")?, &key) {
                return Ok(Project::from_row(row)?);
            }
        }
        Err(Error::UnknownProject(path.to_owned()))
    }
}
