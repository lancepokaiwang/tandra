//! Antigravity: the app and the command line tool each keep a database, and
//! the second one also lists conversations of the app.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::paths::{self, Project};
use crate::{Conversation, Origin, Tool, open_database, title};

pub const FOLDERS: [&str; 2] = ["antigravity", "antigravity-cli"];

/// The folder of each conversation. Empty if that cannot be read.
pub fn places(summaries: &Path) -> HashMap<String, String> {
    folders(summaries, "")
}

/// The same, without those that another conversation has started.
pub fn roots(summaries: &Path) -> HashMap<String, String> {
    folders(summaries, "WHERE nesting_depth = 0")
}

fn folders(summaries: &Path, which: &str) -> HashMap<String, String> {
    let read = || -> rusqlite::Result<HashMap<_, _>> {
        let db = open_database(summaries)?;
        let mut query = db.prepare(&format!(
            "SELECT conversation_id, workspace_uris FROM conversation_summaries {which}"
        ))?;
        let rows = query.query_map([], |row| {
            let uris: Option<String> = row.get(1)?;
            let uris: Vec<String> =
                serde_json::from_str(&uris.unwrap_or_default()).unwrap_or_default();
            Ok((row.get(0)?, uris.iter().find_map(|uri| paths::from_uri(uri)).unwrap_or_default()))
        })?;
        rows.collect()
    };
    if summaries.is_file() { read().unwrap_or_default() } else { HashMap::new() }
}

pub fn list(home: &Path, project: &Project) -> Result<Vec<Conversation>, String> {
    let mut found = HashMap::new();
    for folder in FOLDERS {
        let path = home.join(folder).join("conversation_summaries.db");
        if !path.is_file() {
            continue;
        }
        for conversation in read(&path, project).map_err(|e| e.to_string())? {
            let known = found.get(&conversation.id).map_or(i64::MIN, |c: &Conversation| c.at);
            if conversation.at > known {
                found.insert(conversation.id.clone(), conversation);
            }
        }
    }
    if let Some(files) = stored(home) {
        found.retain(|id, _| files.contains(id));
    }
    Ok(found.into_values().collect())
}

/// The conversations that have a file. When one program deletes one, the other
/// may still list it, but neither can open it. `None` if they are not kept in
/// the known place.
fn stored(home: &Path) -> Option<HashSet<String>> {
    let folders = FOLDERS
        .iter()
        .filter_map(|folder| std::fs::read_dir(home.join(folder).join("conversations")).ok());
    let files = folders.flatten().flatten().map(|file| file.path());
    let ids: HashSet<_> =
        files.filter_map(|file| Some(file.file_stem()?.to_string_lossy().into_owned())).collect();
    (!ids.is_empty()).then_some(ids)
}

fn read(path: &Path, project: &Project) -> rusqlite::Result<Vec<Conversation>> {
    let db = open_database(path)?;
    let mut query = db.prepare(
        "SELECT conversation_id, title, preview, workspace_uris, app_data_dir,
                CAST(strftime('%s', last_modified_time) AS INTEGER) * 1000
         FROM conversation_summaries WHERE nesting_depth = 0",
    )?;
    let mut rows = query.query([])?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        let text =
            |i| Ok::<_, rusqlite::Error>(row.get::<_, Option<String>>(i)?.unwrap_or_default());
        let folders: Vec<String> = serde_json::from_str(&text(3)?).unwrap_or_default();
        let mut folders = folders.iter().filter_map(|uri| paths::from_uri(uri));
        if !folders.any(|folder| project.holds(&folder)) {
            continue;
        }
        let terminal = text(4)?.trim_end_matches(['/', '\\']).ends_with("antigravity-cli");
        found.push(Conversation {
            tool: Tool::Antigravity,
            id: row.get(0)?,
            title: title(&text(1)?).or(title(&text(2)?)),
            at: row.get::<_, Option<i64>>(5)?.unwrap_or(0),
            origin: if terminal { Origin::Terminal } else { Origin::Desktop },
            // Conversations of the app have to be imported first.
            resumable: terminal,
        });
    }
    Ok(found)
}
