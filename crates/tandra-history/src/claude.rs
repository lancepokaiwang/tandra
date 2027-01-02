//! Claude Code: one file per conversation, in a folder named after the place
//! where it was started.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use memchr::memmem;
use serde_json::Value;

use crate::paths::Project;
use crate::{Conversation, Origin, Tool, title};

/// Longer folder names are cut here, and end with a hash.
const NAME_LIMIT: usize = 200;

/// What a file held when it had this time and size. Reading all of them takes
/// long, and most never change again.
#[derive(Default)]
pub struct Cache(Mutex<HashMap<PathBuf, (SystemTime, u64, Session)>>);

#[derive(Debug, Clone, Default)]
struct Session {
    /// Every folder it was in, in order.
    folders: Vec<String>,
    entrypoint: Option<String>,
    title: Option<String>,
    answered: bool,
}

pub fn list(home: &Path, project: &Project, cache: &Cache) -> Result<Vec<Conversation>, String> {
    let found = transcripts(home, project, cache)?;
    Ok(found.into_iter().map(|(_, conversation)| conversation).collect())
}

pub fn files(home: &Path, project: &Project, cache: &Cache, id: &str) -> Vec<PathBuf> {
    let found = transcripts(home, project, cache).unwrap_or_default();
    let Some((transcript, _)) = found.into_iter().find(|(_, c)| c.id == id) else {
        return Vec::new();
    };
    // Subagents and long outputs, and copies of files from before an edit. The
    // transcript is last: without it, a second try would not find the others.
    let more = [transcript.with_extension(""), home.join("file-history").join(id)];
    more.into_iter().filter(|path| path.is_dir()).chain([transcript]).collect()
}

pub fn folders(home: &Path, project: &Project, cache: &Cache, id: &str) -> Vec<String> {
    let found = transcripts(home, project, cache).unwrap_or_default();
    let file = found.into_iter().find(|(_, c)| c.id == id).map(|(file, _)| file);
    let known = cache.0.lock().unwrap_or_else(PoisonError::into_inner);
    let session = file.and_then(|file| known.get(&file));
    session.map(|(_, _, session)| session.folders.clone()).unwrap_or_default()
}

/// A subagent of one conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subagent {
    pub id: String,
    pub description: Option<String>,
    /// The step that has started it.
    pub tool: Option<String>,
    pub transcript: PathBuf,
}

/// Those of one conversation, the oldest first.
pub fn subagents(home: &Path, project: &Project, cache: &Cache, id: &str) -> Vec<Subagent> {
    let found = transcripts(home, project, cache).unwrap_or_default();
    let Some((file, _)) = found.into_iter().find(|(_, c)| c.id == id) else { return Vec::new() };
    let files = fs::read_dir(file.with_extension("").join("subagents"));
    let files = files.into_iter().flatten().flatten().map(|file| file.path());
    let mut all: Vec<_> = files
        .filter(|file| file.extension().is_some_and(|e| e == "jsonl"))
        .filter_map(|transcript| {
            let id = transcript.file_stem()?.to_str()?.strip_prefix("agent-")?.to_owned();
            let about = fs::read(transcript.with_extension("meta.json")).unwrap_or_default();
            let about: Value = serde_json::from_slice(&about).unwrap_or_default();
            let text = |field: &str| about[field].as_str().map(str::to_owned);
            let (description, tool) = (text("description"), text("toolUseId"));
            let began = transcript.metadata().and_then(|m| m.created().or(m.modified())).ok();
            Some((began, Subagent { id, description, tool, transcript }))
        })
        .collect();
    all.sort_by(|(a, one), (b, other)| a.cmp(b).then_with(|| one.id.cmp(&other.id)));
    all.into_iter().map(|(_, subagent)| subagent).collect()
}

/// The lines of a conversation as it is now. Going back to an earlier message
/// leaves the rest in the file, on a branch that ends.
pub fn transcript(home: &Path, project: &Project, cache: &Cache, id: &str) -> Vec<Value> {
    let found = transcripts(home, project, cache).unwrap_or_default();
    let Some((file, _)) = found.into_iter().find(|(_, c)| c.id == id) else { return Vec::new() };
    let Ok(bytes) = fs::read(file) else { return Vec::new() };
    let lines: Vec<Value> =
        bytes.split(|b| *b == b'\n').filter_map(|line| serde_json::from_slice(line).ok()).collect();
    let by_id: HashMap<&str, &Value> =
        lines.iter().filter_map(|line| Some((line["uuid"].as_str()?, line))).collect();
    let said = |line: &&Value| {
        (line["type"] == "user" || line["type"] == "assistant") && line["isSidechain"] != true
    };
    let mut branch = HashSet::new();
    let mut next = lines.iter().rev().find(said).and_then(|line| line["uuid"].as_str());
    while let Some(id) = next
        && branch.insert(id)
    {
        // The second one is there where a summary took the place of the rest.
        let line = by_id.get(id).copied().unwrap_or(&Value::Null);
        next = line["parentUuid"].as_str().or(line["logicalParentUuid"].as_str());
    }
    // Tools that ran side by side have their results on short branches.
    let ours = |line: &Value| {
        let is = |field: &str| line[field].as_str().is_some_and(|id| branch.contains(id));
        is("uuid") || (line["message"]["content"][0]["type"] == "tool_result" && is("parentUuid"))
    };
    let ours: Vec<bool> = lines.iter().map(ours).collect();
    lines.into_iter().zip(ours).filter_map(|(line, ours)| ours.then_some(line)).collect()
}

type Found = Vec<(PathBuf, Conversation)>;

pub fn transcripts(home: &Path, project: &Project, cache: &Cache) -> Result<Found, String> {
    let folders = match fs::read_dir(home.join("projects")) {
        Ok(folders) => folders,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    // Different paths can get the same name, so this is only a first choice.
    let names: Vec<_> = project.folders().map(|folder| folder_name(&folder)).collect();
    let mut found = Vec::new();
    for folder in folders.flatten() {
        let stored = folder.file_name().to_string_lossy().to_lowercase();
        if !names.iter().any(|name| stored.starts_with(name)) {
            continue;
        }
        for file in fs::read_dir(folder.path()).into_iter().flatten().flatten() {
            // A file may be deleted or locked at any time.
            let Some((session, conversation)) = conversation(&file.path(), cache) else { continue };
            // It may have moved here from another folder, and may have been in
            // others since.
            let home = session.folders.iter().find(|f| same(&stored, &folder_name(f)));
            let ours = match home {
                Some(home) => project.holds(home),
                None => names.iter().any(|name| same(&stored, name)),
            };
            if ours {
                found.push((file.path(), conversation));
            }
        }
    }
    Ok(found)
}

/// How Claude Code names the folder for conversations in `path`.
fn folder_name(path: &str) -> String {
    let units = path.trim_end_matches(['/', '\\']).encode_utf16().take(NAME_LIMIT);
    units
        .map(|unit| match u8::try_from(unit) {
            Ok(byte) if byte.is_ascii_alphanumeric() => byte.to_ascii_lowercase() as char,
            _ => '-',
        })
        .collect()
}

fn same(stored: &str, name: &str) -> bool {
    if name.len() == NAME_LIMIT { stored.starts_with(name) } else { stored == name }
}

fn conversation(path: &Path, cache: &Cache) -> Option<(Session, Conversation)> {
    if path.extension()? != "jsonl" {
        return None;
    }
    let meta = fs::metadata(path).ok()?;
    let changed = meta.modified().ok()?;
    let session = remembered(path, changed, meta.len(), cache)?;
    // Nothing was said in some files.
    if session.title.is_none() && !session.answered {
        return None;
    }
    let conversation = Conversation {
        tool: Tool::Claude,
        id: path.file_stem()?.to_str()?.to_owned(),
        title: session.title.clone(),
        at: changed.duration_since(UNIX_EPOCH).ok()?.as_millis().try_into().ok()?,
        origin: match session.entrypoint.as_deref() {
            Some("cli") => Origin::Terminal,
            Some("claude-vscode") => Origin::Vscode,
            Some("claude-desktop") => Origin::Desktop,
            _ => Origin::Unknown,
        },
        resumable: true,
    };
    Some((session, conversation))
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
        add_folders(&line, &mut session.folders);
        session.answered = session.answered || has(&line, br#""role":"assistant""#);
        // Most lines are long and say nothing else that is needed here.
        let started = session.entrypoint.is_some() && first.is_some();
        if started && !has(&line[..line.len().min(2000)], b"-title\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(&line) else { continue };
        let text = |key: &str| entry[key].as_str().map(ToOwned::to_owned);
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

fn has(line: &[u8], part: &[u8]) -> bool {
    memmem::find(line, part).is_some()
}

/// Finds `"cwd":"..."` without reading the rest of the line. Quotes inside a
/// text are escaped, so a text that mentions this does not match.
fn add_folders(line: &[u8], folders: &mut Vec<String>) {
    const KEY: &[u8] = br#""cwd":"#;
    for at in memmem::find_iter(line, KEY) {
        let value = serde_json::Deserializer::from_slice(&line[at + KEY.len()..]);
        if let Some(Ok(folder)) = value.into_iter::<String>().next()
            && !folders.contains(&folder)
        {
            folders.push(folder);
        }
    }
}

/// What the user wrote, without what the tool added around it.
fn question(entry: &Value) -> Option<String> {
    if entry["isMeta"] == true || entry["isSidechain"] == true {
        return None;
    }
    let content = &entry["message"]["content"];
    let blocks = content.as_array().into_iter().flatten().filter_map(|b| b["text"].as_str());
    let mut texts = content.as_str().into_iter().chain(blocks);
    texts.find(|text| !text.trim().is_empty() && !is_wrapped(text)).map(Into::into)
}

/// Claude Code's own tags have names like `command-name` or `ide_selection`,
/// unlike a question that starts with `<div>`.
pub fn is_wrapped(text: &str) -> bool {
    let Some(tag) = text.trim_start().strip_prefix('<') else { return false };
    let name: String =
        tag.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).collect();
    name.contains(['-', '_'])
}
