//! Registers `tandra-mcp` with the three agents and adds the instruction block.
//! `plan_setup` only reads; nothing is written before `apply`.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use toml_edit::{Array, DocumentMut, Item, Table, value};

const BLOCK_START: &str = "<!-- tandra:start -->";
const BLOCK_END: &str = "<!-- tandra:end -->";
const BLOCK: &str = "<!-- tandra:start -->
Before you start, call tandra get_project_context with this project's folder as project_path.
When you start a task, set it to in_progress with update_task; set it to done when finished.
Before you stop, call add_handoff with what is done and what comes next.
<!-- tandra:end -->";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub path: PathBuf,
    /// `None` when the file does not exist yet.
    pub before: Option<String>,
    pub after: String,
}

#[derive(Debug, thiserror::Error)]
pub enum SetupError {
    #[error("cannot understand {}: {detail}", path.display())]
    Malformed { path: PathBuf, detail: String },
    #[error("cannot access {}: {source}", path.display())]
    Io { path: PathBuf, source: io::Error },
    #[error("{} changed after the preview", path.display())]
    ChangedSincePreview { path: PathBuf },
}

type Result<T> = std::result::Result<T, SetupError>;
/// Returns the new text, or a description of what is wrong with the old one.
type Edit<'a> = &'a dyn Fn(&str) -> std::result::Result<String, String>;

/// Works out every change without writing. Files that need none are left out.
pub fn plan_setup(home: &Path, project: &Path, mcp_bin: &Path) -> Result<Vec<Change>> {
    let bin = mcp_bin.to_string_lossy();
    let json_edit = |text: &str| edit_json(text, &bin);
    let toml_edit = |text: &str| edit_toml(text, &bin);
    let mut files: Vec<(PathBuf, Edit)> = vec![
        (home.join(".claude.json"), &json_edit),
        (home.join(".codex").join("config.toml"), &toml_edit),
        (home.join(".gemini").join("config").join("mcp_config.json"), &json_edit),
        (project.join("AGENTS.md"), &edit_instructions),
    ];
    let claude_md = project.join("CLAUDE.md");
    if claude_md.exists() {
        files.push((claude_md, &edit_instructions));
    }
    let mut changes = Vec::new();
    for (path, edit) in files {
        let before = read(&path)?;
        let after = edit_text(before.as_deref().unwrap_or_default(), edit)
            .map_err(|detail| SetupError::Malformed { path: path.clone(), detail })?;
        if before.as_ref() != Some(&after) {
            changes.push(Change { path, before, after });
        }
    }
    Ok(changes)
}

/// Writes the changes, backing up each existing file first. Writes nothing if
/// any file is no longer what the preview showed.
pub fn apply(changes: &[Change]) -> Result<()> {
    for c in changes {
        if read(&c.path)? != c.before {
            return Err(SetupError::ChangedSincePreview { path: c.path.clone() });
        }
    }
    for c in changes {
        let io = |source| SetupError::Io { path: c.path.clone(), source };
        if c.before.is_some() {
            fs::copy(&c.path, backup_path(&c.path)).map_err(io)?;
            replace(&c.path, &c.after).map_err(io)?;
        } else {
            if let Some(dir) = c.path.parent() {
                fs::create_dir_all(dir).map_err(io)?;
            }
            fs::write(&c.path, &c.after).map_err(io)?;
        }
    }
    Ok(())
}

/// The changed lines only: these files can hold tokens that should not end up
/// on screen.
pub fn preview(change: &Change) -> String {
    let before = change.before.as_deref().unwrap_or_default();
    // A compact JSON file would otherwise count as one changed line.
    let before = match serde_json::from_str::<Value>(before.trim_start_matches('\u{feff}')) {
        Ok(v) => pretty(&v),
        Err(_) => before.to_owned(),
    };
    let old: Vec<&str> = before.lines().collect();
    let new: Vec<&str> = change.after.lines().collect();
    let same = |(a, b): &(&&str, &&str)| a == b;
    let head = old.iter().zip(&new).take_while(same).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(same).count();
    let removed = old[head..old.len() - tail].iter().map(|l| format!("- {l}\n"));
    let added = new[head..new.len() - tail].iter().map(|l| format!("+ {l}\n"));
    removed.chain(added).collect()
}

fn read(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(SetupError::Io { path: path.to_owned(), source }),
    }
}

/// `<name>.tandra-bak`, then `.tandra-bak.2` and so on. Earlier backups are
/// never overwritten, so the user's original file always survives.
fn backup_path(path: &Path) -> PathBuf {
    let with = |suffix: &str| {
        let mut name: OsString = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    };
    std::iter::once(with(".tandra-bak"))
        .chain((2u32..).map(|n| with(&format!(".tandra-bak.{n}"))))
        .find(|p| !p.exists())
        .expect("an unused number exists")
}

/// Swaps in the new text in one step, so a crash cannot leave half a file.
/// Follows links and keeps the file's permissions.
fn replace(path: &Path, text: &str) -> io::Result<()> {
    let path = fs::canonicalize(path)?;
    let dir = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(text.as_bytes())?;
    temp.as_file().sync_all()?;
    fs::set_permissions(temp.path(), fs::metadata(&path)?.permissions())?;
    temp.persist(&path)?;
    Ok(())
}

/// Runs `edit` on plain LF text, then restores the file's byte order mark and
/// line endings.
fn edit_text(text: &str, edit: Edit) -> std::result::Result<String, String> {
    let (bom, body) = match text.strip_prefix('\u{feff}') {
        Some(body) => ("\u{feff}", body),
        None => ("", text),
    };
    let lf = body.replace("\r\n", "\n");
    let edited = edit(&lf)?;
    if edited == lf {
        return Ok(text.to_owned());
    }
    let edited = if body.contains("\r\n") { edited.replace('\n', "\r\n") } else { edited };
    Ok(format!("{bom}{edited}"))
}

fn pretty(value: &Value) -> String {
    format!("{value:#}\n")
}

/// Sets `mcpServers.tandra`. Other keys of an existing entry are kept.
fn edit_json(text: &str, bin: &str) -> std::result::Result<String, String> {
    let old: Value = if text.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(text).map_err(|e| e.to_string())?
    };
    let mut new = old.clone();
    let root = new.as_object_mut().ok_or("the top level is not an object")?;
    let servers = object_entry(root, "mcpServers")?;
    let entry = object_entry(servers, "tandra")?;
    entry.insert("command".into(), bin.into());
    entry.insert("args".into(), json!([]));
    Ok(if new == old { text.to_owned() } else { pretty(&new) })
}

fn object_entry<'a>(
    map: &'a mut Map<String, Value>,
    key: &str,
) -> std::result::Result<&'a mut Map<String, Value>, String> {
    map.entry(key)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("`{key}` is not an object"))
}

/// Sets `[mcp_servers.tandra]`, keeping comments and layout.
fn edit_toml(text: &str, bin: &str) -> std::result::Result<String, String> {
    let mut doc: DocumentMut = text.parse().map_err(|e: toml_edit::TomlError| e.to_string())?;
    let mut parent = Table::new();
    parent.set_implicit(true);
    let servers = doc
        .entry("mcp_servers")
        .or_insert(Item::Table(parent))
        .as_table_like_mut()
        .ok_or("`mcp_servers` is not a table")?;
    let entry = servers
        .entry("tandra")
        .or_insert(Item::Table(Table::new()))
        .as_table_like_mut()
        .ok_or("`mcp_servers.tandra` is not a table")?;
    if entry.get("command").and_then(Item::as_str) != Some(bin) {
        entry.insert("command", value(bin));
    }
    if !entry.get("args").and_then(Item::as_array).is_some_and(Array::is_empty) {
        entry.insert("args", value(Array::new()));
    }
    Ok(doc.to_string())
}

/// Replaces the instruction block, or appends it when there is none.
fn edit_instructions(text: &str) -> std::result::Result<String, String> {
    match (text.find(BLOCK_START), text.find(BLOCK_END)) {
        (None, None) if text.trim().is_empty() => Ok(format!("{BLOCK}\n")),
        (None, None) => Ok(format!("{}\n\n{BLOCK}\n", text.trim_end())),
        (Some(start), Some(end)) if start < end => {
            Ok(format!("{}{BLOCK}{}", &text[..start], &text[end + BLOCK_END.len()..]))
        }
        _ => Err(format!("`{BLOCK_START}` and `{BLOCK_END}` do not form a pair")),
    }
}
