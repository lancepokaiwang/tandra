//! Claude Code: one file per conversation, in a folder named after the place
//! where it was started.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::{Conversation, Origin, Tool, paths, title};

/// Longer folder names are cut here, and end with a hash.
const NAME_LIMIT: usize = 200;

/// What a file held when it had this time and size. Reading all of them takes
/// long, and most never change again.
#[derive(Default)]
pub struct Cache(Mutex<HashMap<PathBuf, (SystemTime, u64, Session)>>);

#[derive(Debug, Clone, Default)]
struct Session {
    cwd: Option<String>,
    entrypoint: Option<String>,
    title: Option<String>,
}

pub fn list(home: &Path, project: &Path, cache: &Cache) -> Result<Vec<Conversation>, String> {
    let folders = match fs::read_dir(home.join("projects")) {
        Ok(folders) => folders,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    // Different paths can get the same name, so this is only a first choice.
    let name = folder_name(project);
    let mut found = Vec::new();
    for folder in folders.flatten() {
        let folder_name = folder.file_name().to_string_lossy().to_lowercase();
        if !folder_name.starts_with(&name) {
            continue;
        }
        for file in fs::read_dir(folder.path()).into_iter().flatten().flatten() {
            // A file may be deleted or locked at any time.
            found.extend(conversation(&file.path(), project, cache));
        }
    }
    Ok(found)
}

fn folder_name(project: &Path) -> String {
    let path = project.to_string_lossy();
    let units = path.trim_end_matches(['/', '\\']).encode_utf16().take(NAME_LIMIT);
    units
        .map(|unit| match u8::try_from(unit) {
            Ok(byte) if byte.is_ascii_alphanumeric() => byte.to_ascii_lowercase() as char,
            _ => '-',
        })
        .collect()
}

fn conversation(path: &Path, project: &Path, cache: &Cache) -> Option<Conversation> {
    if path.extension()? != "jsonl" {
        return None;
    }
    let meta = fs::metadata(path).ok()?;
    let changed = meta.modified().ok()?;
    let session = remembered(path, changed, meta.len(), cache)?;
    if !paths::inside(project, session.cwd.as_deref()?) {
        return None;
    }
    Some(Conversation {
        tool: Tool::Claude,
        id: path.file_stem()?.to_str()?.to_owned(),
        title: Some(session.title?),
        at: changed.duration_since(UNIX_EPOCH).ok()?.as_millis().try_into().ok()?,
        origin: match session.entrypoint.as_deref() {
            Some("cli") => Origin::Terminal,
            Some("claude-vscode") => Origin::Vscode,
            Some("claude-desktop") => Origin::Desktop,
            _ => Origin::Unknown,
        },
        resumable: true,
    })
}

fn remembered(path: &Path, changed: SystemTime, size: u64, cache: &Cache) -> Option<Session> {
    let lock = || cache.0.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((time, length, session)) = lock().get(path)
        && (*time, *length) == (changed, size)
    {
        return Some(session.clone());
    }
    let session = read(path).ok()?;
    lock().insert(path.to_owned(), (changed, size, session.clone()));
    Some(session)
}

fn read(path: &Path) -> std::io::Result<Session> {
    let mut session = Session::default();
    let (mut custom, mut ai, mut first) = (None, None, None);
    let mut lines = BufReader::new(File::open(path)?);
    let mut line = Vec::new();
    while {
        line.clear();
        lines.read_until(b'\n', &mut line)? > 0
    } {
        // Most lines are long and say nothing that is needed here.
        let started = session.cwd.is_some() && session.entrypoint.is_some() && first.is_some();
        let head = &line[..line.len().min(2000)];
        if started && !contains(head, b"-title\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(&line) else { continue };
        let text = |key: &str| entry[key].as_str().map(ToOwned::to_owned);
        session.cwd = session.cwd.or_else(|| text("cwd"));
        session.entrypoint = session.entrypoint.or_else(|| text("entrypoint"));
        match entry["type"].as_str() {
            Some("custom-title") => custom = text("customTitle"),
            Some("ai-title") => ai = text("aiTitle"),
            Some("user") if first.is_none() => first = question(&entry),
            _ => {}
        }
    }
    session.title = [custom, ai, first].into_iter().flatten().find_map(|text| title(&text));
    Ok(session)
}

fn contains(line: &[u8], part: &[u8]) -> bool {
    line.windows(part.len()).any(|window| window == part)
}

/// What the user wrote, without what the tool added around it.
fn question(entry: &Value) -> Option<String> {
    if entry["isMeta"] == true || entry["isSidechain"] == true {
        return None;
    }
    let content = &entry["message"]["content"];
    let blocks = content.as_array().into_iter().flatten().filter_map(|b| b["text"].as_str());
    let mut texts = content.as_str().into_iter().chain(blocks);
    texts
        .find(|text| !text.trim().is_empty() && !text.trim_start().starts_with('<'))
        .map(Into::into)
}
