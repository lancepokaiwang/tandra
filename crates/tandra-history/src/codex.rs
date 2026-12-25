//! Codex: a database with one row per thread. The number in its file name goes
//! up when the format changes.

use std::fs;
use std::path::{Path, PathBuf};

use crate::paths::Project;
use crate::{Conversation, Origin, Tool, open_database, title};

pub fn list(home: &Path, project: &Project) -> Result<Vec<Conversation>, String> {
    match newest_database(home).map_err(|e| e.to_string())? {
        Some(path) => read(&path, project).map_err(|e| e.to_string()),
        None => Ok(Vec::new()),
    }
}

fn newest_database(home: &Path) -> std::io::Result<Option<PathBuf>> {
    let files = match fs::read_dir(home) {
        Ok(files) => files.flatten(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let numbered = files.filter_map(|file| {
        let name = file.file_name().into_string().ok()?;
        let number: u32 = name.strip_prefix("state_")?.strip_suffix(".sqlite")?.parse().ok()?;
        Some((number, file.path()))
    });
    Ok(numbered.max().map(|(_, path)| path))
}

fn read(path: &Path, project: &Project) -> rusqlite::Result<Vec<Conversation>> {
    let db = open_database(path)?;
    // Most threads were started by Codex itself, for reviews and subtasks.
    let mut query = db.prepare(
        "SELECT id, cwd, name, preview, source, updated_at_ms FROM threads
         WHERE archived = 0
         AND (thread_source IS NULL
              OR thread_source NOT IN ('subagent', 'guardian_review'))",
    )?;
    let mut rows = query.query([])?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        if !project.holds(&row.get::<_, String>(1)?) {
            continue;
        }
        let text = |i| row.get::<_, Option<String>>(i);
        let name = text(2)?.and_then(|name| title(&name));
        let preview = text(3)?.and_then(|preview| title(&preview));
        found.push(Conversation {
            tool: Tool::Codex,
            id: row.get(0)?,
            title: name.or(preview),
            at: row.get::<_, Option<i64>>(5)?.unwrap_or(0),
            origin: match text(4)?.as_deref() {
                Some("cli") => Origin::Terminal,
                Some("vscode") => Origin::AppOrEditor,
                _ => Origin::Unknown,
            },
            resumable: true,
        });
    }
    Ok(found)
}
