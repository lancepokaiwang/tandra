//! Registers `tandra-mcp` with the three agents, lets them use its tools
//! without asking, and adds the instruction block.
//! `plan_setup` only reads; nothing is written before `apply`.

use std::ffi::OsString;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use similar::{ChangeTag, TextDiff};
use toml_edit::{Array, DocumentMut, Item, Table, value};

const DESKTOP_CONFIG: &str = "claude_desktop_config.json";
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
    #[error("{source}; already written: {}", list(written))]
    Partial { written: Vec<PathBuf>, source: Box<SetupError> },
}

/// File names for a message, on one line.
pub fn list(paths: &[PathBuf]) -> String {
    paths.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join(", ")
}

type Result<T> = std::result::Result<T, SetupError>;
/// Returns the new text, or a description of what is wrong with the old one.
pub(crate) type Edit<'a> = &'a dyn Fn(&str) -> std::result::Result<String, String>;

/// The file of each agent that names its MCP servers.
fn server_files(home: &Path) -> [(&'static str, PathBuf); 3] {
    [
        ("claude", home.join(".claude.json")),
        ("codex", home.join(".codex").join("config.toml")),
        ("antigravity", home.join(".gemini").join("config").join("mcp_config.json")),
    ]
}

/// The plan for the window, which shows it before anything is written.
pub fn describe(home: &Path, server: &Path, changes: &[Change]) -> Value {
    let shown = changes.iter().map(|c| {
        json!({
            "path": c.path,
            "is_new": c.before.is_none(),
            "preview": preview(c),
            "reformats": reformats(c),
        })
    });
    // A file can still lack something that only makes it easier.
    let connected = server_files(home).map(|(agent, file)| {
        let text = read(&file).ok().flatten().unwrap_or_default();
        let command = command_in(&file, &text);
        let works = command.is_some_and(|c| Path::new(&c) == server || is_server(&c));
        (agent.to_owned(), works.into())
    });
    json!({
        "changes": shown.collect::<Vec<_>>(),
        "connected": Map::from_iter(connected),
        "digest": digest(changes),
    })
}

/// Tells whether a plan is still the one that was shown. The rest of a file does
/// not count: Claude Code writes to its own all the time.
pub fn digest(changes: &[Change]) -> String {
    let mut hasher = DefaultHasher::new();
    for c in changes {
        (&c.path, c.before.is_none(), preview(c), reformats(c)).hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

/// Whether an agent can start Tandra with this command.
fn is_server(command: &str) -> bool {
    let path = Path::new(command);
    path.is_absolute() && path.file_stem().is_some_and(|n| n == "tandra-mcp") && path.is_file()
}

/// The command of the `tandra` entry in a file that names MCP servers.
fn command_in(file: &Path, text: &str) -> Option<String> {
    let text = text.trim_start_matches('\u{feff}');
    if file.extension().is_some_and(|e| e == "toml") {
        let doc: DocumentMut = text.parse().ok()?;
        return Some(doc.get("mcp_servers")?.get("tandra")?.get("command")?.as_str()?.to_owned());
    }
    let all: Value = serde_json::from_str(text).ok()?;
    Some(all.pointer("/mcpServers/tandra/command")?.as_str()?.to_owned())
}

/// Works out every change without writing. Files that need none are left out.
/// Without a project, only the settings of the agents count.
pub fn plan_setup<'a>(
    home: &Path,
    project: impl Into<Option<&'a Path>>,
    mcp_bin: &Path,
) -> Result<Vec<Change>> {
    plan(home, project.into(), mcp_bin, false)
}

/// Like `plan_setup`, but an agent that can start another copy of Tandra keeps
/// it. A window that is only tried out must not move agents that work.
pub fn plan_missing(home: &Path, project: Option<&Path>, mcp_bin: &Path) -> Result<Vec<Change>> {
    plan(home, project, mcp_bin, true)
}

fn plan(home: &Path, project: Option<&Path>, mcp_bin: &Path, keep: bool) -> Result<Vec<Change>> {
    let bin = mcp_bin.to_string_lossy();
    let json_edit = |text: &str| edit_json(text, &bin, keep);
    let toml_edit = |text: &str| edit_toml(text, &bin, keep);
    let claude_rule = |text: &str| allow(text, &["mcp__tandra__*", "mcp__tandra"]);
    let antigravity_rule = |text: &str| allow(text, &["mcp(tandra/*)"]);
    let [(_, claude), (_, codex), (_, antigravity)] = server_files(home);
    let mut files: Vec<(PathBuf, Edit)> = vec![
        (claude, &json_edit),
        (home.join(".claude").join("settings.json"), &claude_rule),
        (codex, &toml_edit),
        (antigravity, &json_edit),
    ];
    if let Some(project) = project {
        files.push((project.join("AGENTS.md"), &edit_instructions));
    }
    let antigravity_cli = home.join(".gemini").join("antigravity-cli");
    if antigravity_cli.is_dir() {
        files.push((antigravity_cli.join("settings.json"), &antigravity_rule));
    }
    if let Some(folder) = desktop_app_folder(home) {
        files.push((folder.join(DESKTOP_CONFIG), &json_edit));
    }
    if let Some(claude_md) = project.map(|p| p.join("CLAUDE.md")).filter(|file| file.exists()) {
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

/// The settings folder of the Claude desktop app, which Cowork uses. `None`
/// when the app is not installed. The Windows app has moved this folder twice,
/// and may leave the old ones behind.
fn desktop_app_folder(home: &Path) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let folder = home.join("Library").join("Application Support").join("Claude");
        return Some(folder).filter(|f| f.is_dir());
    }
    if !cfg!(windows) {
        return None;
    }
    let local = home.join("AppData").join("Local");
    let packaged = local.join("Packages");
    let inside_package = |p: PathBuf| p.join("LocalCache").join("Roaming").join("Claude");
    let folders: Vec<PathBuf> = claude_folders(&local.join("Claude-Data"))
        .chain(claude_folders(&packaged).map(inside_package))
        .chain([home.join("AppData").join("Roaming").join("Claude")])
        .filter(|f| f.is_dir())
        .collect();
    // Prefer the folder in use: an empty one may be a leftover.
    let in_use = folders.iter().find(|f| f.join(DESKTOP_CONFIG).is_file());
    in_use.or(folders.first()).cloned()
}

/// Folders named after the app's package, such as `Claude_pzs8sxrjxfjjc`.
fn claude_folders(parent: &Path) -> impl Iterator<Item = PathBuf> + use<> {
    fs::read_dir(parent).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|p| {
        p.file_name().is_some_and(|n| n.to_string_lossy().to_lowercase().starts_with("claude_"))
    })
}

/// Writes the changes, backing up each existing file first. Writes nothing if
/// any file is no longer what the preview showed.
pub fn apply(changes: &[Change]) -> Result<()> {
    for c in changes {
        if read(&c.path)? != c.before {
            return Err(SetupError::ChangedSincePreview { path: c.path.clone() });
        }
    }
    for (i, c) in changes.iter().enumerate() {
        write(c).map_err(|source| {
            let failed = SetupError::Io { path: c.path.clone(), source };
            if i == 0 {
                return failed;
            }
            let written = changes[..i].iter().map(|c| c.path.clone()).collect();
            SetupError::Partial { written, source: Box::new(failed) }
        })?;
    }
    Ok(())
}

fn write(change: &Change) -> io::Result<()> {
    let path = &change.path;
    if change.before.is_some() {
        fs::copy(path, backup_path(path))?;
        return replace(path, &change.after);
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(path, &change.after)
}

/// The changed lines only, because these files can hold tokens. When a changed
/// TOML line also holds other settings, their values are masked.
pub fn preview(change: &Change) -> String {
    let before = change.before.as_deref().unwrap_or_default();
    // A compact JSON file would otherwise count as one changed line.
    let before = pretty_json(before).unwrap_or_else(|| before.to_owned());
    // A comma added after the previous JSON entry is not a change worth showing.
    let is_json = change.path.extension().is_some_and(|e| e == "json");
    let lines = |text: &str| -> Vec<String> {
        let trim = |l: &str| if is_json { l.trim_end_matches(',').into() } else { l.into() };
        text.lines().map(trim).collect()
    };
    let (old, new) = (lines(&before), lines(&change.after));
    let mut text = String::new();
    for line in TextDiff::from_slices(&as_strs(&old), &as_strs(&new)).iter_all_changes() {
        let sign = match line.tag() {
            ChangeTag::Equal => continue,
            ChangeTag::Delete => '-',
            ChangeTag::Insert => '+',
        };
        text.push_str(&format!("{sign} {}\n", line.value().trim_end()));
    }
    for secret in toml_values(&before) {
        text = text.replace(&secret, "\"***\"");
    }
    text
}

fn as_strs(lines: &[String]) -> Vec<&str> {
    lines.iter().map(String::as_str).collect()
}

/// Whether an existing JSON file will also get a new layout, which the preview
/// leaves out.
pub fn reformats(change: &Change) -> bool {
    let before = change.before.as_deref().unwrap_or_default();
    let plain = before.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    pretty_json(before).is_some_and(|p| p.trim_end() != plain.trim_end())
}

pub(crate) fn pretty_json(text: &str) -> Option<String> {
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok().map(|v: Value| pretty(&v))
}

/// Every string below `mcp_servers` as spelled in the file, except the
/// `command` and `args` of the entry that setup manages.
fn toml_values(text: &str) -> Vec<String> {
    fn collect(item: &toml_edit::Value, found: &mut Vec<String>) {
        match item {
            toml_edit::Value::String(s) => found.push(s.display_repr().into_owned()),
            toml_edit::Value::Array(a) => a.iter().for_each(|v| collect(v, found)),
            toml_edit::Value::InlineTable(t) => t.iter().for_each(|(_, v)| collect(v, found)),
            _ => {}
        }
    }
    fn walk(item: &Item, found: &mut Vec<String>) {
        if let Some(v) = item.as_value() {
            collect(v, found);
        } else if let Some(t) = item.as_table() {
            t.iter().for_each(|(_, i)| walk(i, found));
        }
    }
    let Ok(mut doc) = text.parse::<DocumentMut>() else { return Vec::new() };
    let Some(servers) = doc.get_mut("mcp_servers") else { return Vec::new() };
    if let Some(own) = servers.get_mut("tandra").and_then(Item::as_table_like_mut) {
        own.remove("command");
        own.remove("args");
    }
    let mut found = Vec::new();
    walk(servers, &mut found);
    found
}

pub(crate) fn read(path: &Path) -> Result<Option<String>> {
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
pub(crate) fn replace(path: &Path, text: &str) -> io::Result<()> {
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
pub(crate) fn edit_text(text: &str, edit: Edit) -> std::result::Result<String, String> {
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

pub(crate) fn pretty(value: &Value) -> String {
    format!("{value:#}\n")
}

/// Sets `mcpServers.tandra`. Other keys of an existing entry are kept. With
/// `keep`, so is a server that works.
fn edit_json(text: &str, bin: &str, keep: bool) -> std::result::Result<String, String> {
    let old: Value = if text.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(text).map_err(|e| e.to_string())?
    };
    let mut new = old.clone();
    let root = new.as_object_mut().ok_or("the top level is not an object")?;
    let servers = object_entry(root, "mcpServers")?;
    let entry = object_entry(servers, "tandra")?;
    if keep && entry.get("command").and_then(Value::as_str).is_some_and(is_server) {
        return Ok(text.to_owned());
    }
    entry.insert("command".into(), bin.into());
    entry.insert("args".into(), json!([]));
    Ok(if new == old { text.to_owned() } else { pretty(&new) })
}

/// Adds the first of `rules` to `permissions.allow`, unless one of them is
/// there. They all mean the same. A rule of the user that denies still wins.
fn allow(text: &str, rules: &[&str]) -> std::result::Result<String, String> {
    let mut new: Value = if text.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(text).map_err(|e| e.to_string())?
    };
    let root = new.as_object_mut().ok_or("the top level is not an object")?;
    let allowed = object_entry(root, "permissions")?
        .entry("allow")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("`permissions.allow` is not a list")?;
    if allowed.iter().any(|rule| rules.iter().any(|own| rule == own)) {
        return Ok(text.to_owned());
    }
    allowed.push(rules[0].into());
    Ok(pretty(&new))
}

pub(crate) fn object_entry<'a>(
    map: &'a mut Map<String, Value>,
    key: &str,
) -> std::result::Result<&'a mut Map<String, Value>, String> {
    map.entry(key)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("`{key}` is not an object"))
}

/// Sets `[mcp_servers.tandra]`, keeping comments and layout. With `keep`, a
/// server that works stays, too.
fn edit_toml(text: &str, bin: &str, keep: bool) -> std::result::Result<String, String> {
    let mut doc: DocumentMut = parse_toml(text)?;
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
    let command = entry.get("command").and_then(Item::as_str);
    let stays = keep && command.is_some_and(is_server);
    if !stays && command != Some(bin) {
        entry.insert("command", value(bin));
    }
    if !stays && !entry.get("args").and_then(Item::as_array).is_some_and(Array::is_empty) {
        entry.insert("args", value(Array::new()));
    }
    // The user may want to be asked.
    if entry.get("default_tools_approval_mode").is_none() {
        entry.insert("default_tools_approval_mode", value("approve"));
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

/// The usual message quotes the line, which can hold a secret.
pub(crate) fn parse_toml(text: &str) -> std::result::Result<DocumentMut, String> {
    text.parse().map_err(|e: toml_edit::TomlError| {
        let at = e.span().and_then(|span| text.get(..span.start)).map(|t| t.matches('\n').count());
        let what = e.message();
        at.map_or(what.to_owned(), |lines| format!("line {}: {what}", lines + 1))
    })
}
