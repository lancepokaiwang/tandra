//! The MCP servers in the user's own configuration of each tool. Every change
//! is planned first, and what looks like a secret never leaves this module.

use std::collections::BTreeMap;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use similar::{ChangeTag, TextDiff};
use toml_edit::{Array, ArrayOfTables, DocumentMut, InlineTable, Item, Table, value};

use crate::setup::{edit_text, object_entry, parse_toml, pretty, pretty_json, read, replace};

/// Stands for what is not shown. In a change it means that the old value stays.
pub const MASK: &str = "••••";
/// The entry that `tandra setup` manages.
const OWN: &str = "tandra";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tool {
    Claude,
    Codex,
    Antigravity,
}

impl Tool {
    pub const ALL: [Tool; 3] = [Tool::Claude, Tool::Codex, Tool::Antigravity];

    pub(crate) fn file(self, home: &Path) -> PathBuf {
        match self {
            Tool::Claude => home.join(".claude.json"),
            Tool::Codex => home.join(".codex").join("config.toml"),
            Tool::Antigravity => home.join(".gemini").join("config").join("mcp_config.json"),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{path}: {detail}")]
    Malformed { path: PathBuf, detail: String },
    #[error("the file has changed since it was shown")]
    Changed,
    #[error("this name cannot be used")]
    Name,
    #[error("`{0}` is there already")]
    Exists(String),
    #[error("`{0}` was not found")]
    NotFound(String),
    #[error("`{0}` is managed elsewhere")]
    Managed(String),
    #[error("a hidden value has no old one: {0}")]
    Hidden(String),
    #[error("a server needs a command or a URL")]
    Empty,
    #[error("only addresses on https://github.com can be used")]
    NotGitHub,
    #[error("git: {0}")]
    Git(String),
    #[error("too many or too large files")]
    TooBig,
    #[error("{0}")]
    Io(String),
}

impl Error {
    /// A stable name that the window translates.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Malformed { .. } => "malformed",
            Error::Changed => "changed",
            Error::Name => "name",
            Error::Exists(_) => "exists",
            Error::NotFound(_) => "not_found",
            Error::Managed(_) => "managed",
            Error::Hidden(_) => "hidden",
            Error::Empty => "empty",
            Error::NotGitHub => "not_github",
            Error::Git(_) => "git",
            Error::TooBig => "too_big",
            Error::Io(_) => "io",
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// Where everything is. `data` is Tandra's own folder.
pub struct Places {
    pub home: PathBuf,
    pub data: PathBuf,
}

impl Places {
    /// Servers that are switched off in a tool which has no switch for it.
    fn shelf(&self) -> PathBuf {
        self.data.join("extensions").join("servers.json")
    }
}

/// A server in the same words for every tool.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Server {
    pub command: Option<String>,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub url: Option<String>,
    pub headers: BTreeMap<String, String>,
}

#[derive(Debug, Serialize)]
pub struct Found {
    pub tool: Tool,
    pub name: String,
    pub on: bool,
    /// Tandra's own server is only shown.
    pub own: bool,
    pub server: Server,
}

#[derive(Debug, Serialize)]
pub struct Problem {
    pub tool: Tool,
    pub detail: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Change {
    /// Adds a server, or changes the one with this name.
    Set {
        tools: Vec<Tool>,
        name: String,
        server: Server,
        new: bool,
    },
    Copy {
        from: Tool,
        to: Tool,
        name: String,
    },
    Turn {
        tool: Tool,
        name: String,
        on: bool,
    },
    Remove {
        tool: Tool,
        name: String,
    },
    /// `skill` is its name for Claude Code, and the path of its file for Codex.
    TurnSkill {
        tool: Tool,
        skill: String,
        on: bool,
    },
}

#[derive(Debug, Serialize)]
pub struct Shown {
    pub path: PathBuf,
    pub is_new: bool,
    /// The lines of the entry that change, without secrets.
    pub preview: String,
    /// The rest of the file will get another layout.
    pub reformats: bool,
}

#[derive(Debug, Serialize)]
pub struct Plan {
    pub changes: Vec<Shown>,
    pub digest: String,
    /// Settings of the server that the other tool does not know.
    pub lost: Vec<String>,
}

struct Edit {
    path: PathBuf,
    before: Option<String>,
    after: String,
    preview: String,
    /// Tandra's own file, which the user need not see.
    quiet: bool,
}

// ---- Reading ----

/// A file with servers, as JSON whatever its format.
fn entries(path: &Path) -> Result<Map<String, Value>> {
    let text = text_of(path)?.unwrap_or_default();
    let text = text.trim_start_matches('\u{feff}');
    let bad = |detail: String| Error::Malformed { path: path.to_owned(), detail };
    if is_toml(path) {
        let doc = parse_toml(text).map_err(bad)?;
        return match doc.get("mcp_servers") {
            None => Ok(Map::new()),
            Some(item) => match json_of(item) {
                Value::Object(all) => Ok(all),
                _ => Err(bad("`mcp_servers` is not a table".into())),
            },
        };
    }
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    let all: Value = serde_json::from_str(text).map_err(|e| bad(e.to_string()))?;
    match all.get("mcpServers") {
        None => Ok(Map::new()),
        Some(Value::Object(all)) => Ok(all.clone()),
        Some(_) => Err(bad("`mcpServers` is not an object".into())),
    }
}

pub(crate) fn text_of(path: &Path) -> Result<Option<String>> {
    read(path).map_err(|e| Error::Io(e.to_string()))
}

fn is_toml(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "toml")
}

fn json_of(item: &Item) -> Value {
    if let Some(table) = item.as_table_like() {
        return Value::Object(table.iter().map(|(k, v)| (k.to_owned(), json_of(v))).collect());
    }
    if let Some(all) = item.as_array() {
        return all.iter().map(|v| json_of(&Item::Value(v.clone()))).collect();
    }
    match item.as_value() {
        Some(toml_edit::Value::String(s)) => s.value().as_str().into(),
        Some(toml_edit::Value::Integer(n)) => (*n.value()).into(),
        Some(toml_edit::Value::Float(n)) => json!(*n.value()),
        Some(toml_edit::Value::Boolean(b)) => (*b.value()).into(),
        Some(other) => other.to_string().trim().into(),
        None => Value::Null,
    }
}

/// The keys that a tool uses for the address and the headers.
fn url_keys(tool: Tool) -> &'static [&'static str] {
    match tool {
        Tool::Antigravity => &["serverUrl", "url"],
        _ => &["url"],
    }
}

fn headers_key(tool: Tool) -> &'static str {
    if tool == Tool::Codex { "http_headers" } else { "headers" }
}

fn server_in(tool: Tool, entry: &Value) -> Server {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::to_owned);
    let plain = |v: &Value| v.as_str().map_or_else(|| v.to_string(), str::to_owned);
    let map = |key: &str| -> BTreeMap<String, String> {
        let all = entry.get(key).and_then(Value::as_object);
        all.into_iter().flatten().map(|(k, v)| (k.clone(), plain(v))).collect()
    };
    Server {
        command: text("command"),
        args: entry
            .get("args")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(plain)
            .collect(),
        env: map("env"),
        url: url_keys(tool).iter().find_map(|key| text(key)),
        headers: map(headers_key(tool)),
    }
}

fn is_on(tool: Tool, entry: &Value) -> bool {
    match tool {
        Tool::Claude => true,
        Tool::Codex => entry.get("enabled").and_then(Value::as_bool) != Some(false),
        Tool::Antigravity => entry.get("disabled").and_then(Value::as_bool) != Some(true),
    }
}

/// All servers without their secrets. A file that cannot be read hides only its own.
pub fn list(places: &Places) -> (Vec<Found>, Vec<Problem>) {
    let (mut found, mut problems) = (Vec::new(), Vec::new());
    for tool in Tool::ALL {
        let mut add = |all: Result<Map<String, Value>>, shelved: bool| match all {
            Ok(all) => {
                for (name, entry) in all {
                    if shelved && found.iter().any(|f: &Found| f.tool == tool && f.name == name) {
                        continue;
                    }
                    let on = !shelved && is_on(tool, &entry);
                    let server = masked(&server_in(tool, &entry));
                    found.push(Found { tool, own: name == OWN, name, on, server });
                }
            }
            Err(e) => problems.push(Problem { tool, detail: e.to_string() }),
        };
        add(entries(&tool.file(&places.home)), false);
        if tool == Tool::Claude {
            add(entries(&places.shelf()), true);
        }
    }
    (found, problems)
}

// ---- Secrets ----

const SECRET_WORDS: [&str; 12] = [
    "key",
    "token",
    "secret",
    "pass",
    "pwd",
    "passwd",
    "auth",
    "bearer",
    "credential",
    "pat",
    "cookie",
    "session",
];

fn names_secret(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|word| {
        SECRET_WORDS
            .iter()
            .any(|s| word == *s || (s.len() > 3 && word.contains(s)) || word.ends_with("key"))
    })
}

/// Long mixes of letters and digits, and the beginnings that services give to their keys.
fn looks_secret(text: &str) -> bool {
    const STARTS: [&str; 10] =
        ["sk-", "sk_", "ghp_", "gho_", "github_pat_", "xoxb-", "xoxp-", "AKIA", "AIza", "eyJ"];
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_.+/=".contains(c);
    let long = text.len() >= 24
        && text.chars().all(plain)
        && !text.contains('/')
        && text.chars().any(|c| c.is_ascii_digit())
        && text.chars().filter(char::is_ascii_digit).count() >= 4;
    let one_word = text.len() >= 20 && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    STARTS.iter().any(|s| text.starts_with(s) && text.len() > s.len() + 6) || long || one_word
}

fn mask_args(args: &[String]) -> Vec<String> {
    let mut hides_next = false;
    args.iter().map(|arg| mask_next(arg, &mut hides_next)).collect()
}

/// `hides` says that the option before this one takes a secret.
fn mask_next(arg: &str, hides: &mut bool) -> String {
    let hidden = std::mem::replace(hides, false);
    if arg.starts_with('-') && !arg.contains(|c: char| c == '=' || c.is_whitespace()) {
        *hides = names_secret(arg);
        return arg.to_owned();
    }
    if hidden { MASK.into() } else { mask_text(arg) }
}

/// Also finds secrets in a whole command line or in a connection string.
fn mask_text(text: &str) -> String {
    let spaces = text.contains(char::is_whitespace);
    if !spaces && text.contains("://") {
        return mask_url(text);
    }
    if let Some((name, _)) = text.split_once('=')
        && !name.contains(char::is_whitespace)
        && !name.contains(';')
        && !text.contains(';')
        && names_secret(name)
    {
        return format!("{name}={MASK}");
    }
    // As in `--header "Authorization: Bearer x"`.
    if let Some((name, _)) = text.split_once(':')
        && !name.contains(char::is_whitespace)
        && names_secret(name)
    {
        return format!("{name}: {MASK}");
    }
    if text.contains(';') && text.contains('=') {
        let part = |part: &str| match part.split_once('=') {
            Some((name, _)) if names_secret(name) => format!("{name}={MASK}"),
            _ => mask_text(part),
        };
        return text.split(';').map(part).collect::<Vec<_>>().join(";");
    }
    if spaces {
        let mut hides = false;
        return text
            .split_inclusive(char::is_whitespace)
            .map(|word| {
                let plain = word.trim_end();
                if plain.is_empty() {
                    return word.to_owned();
                }
                format!("{}{}", mask_next(plain, &mut hides), &word[plain.len()..])
            })
            .collect();
    }
    match text.split_once('=') {
        Some((name, value)) if looks_secret(value) => format!("{name}={MASK}"),
        _ if looks_secret(text) => MASK.into(),
        _ => text.to_owned(),
    }
}

/// Hides a password, the values of the query and parts that look like keys.
fn mask_url(url: &str) -> String {
    let (start, rest) = url.split_once("://").map_or(("", url), |(s, r)| (s, r));
    let (rest, fragment) = rest.split_once('#').map_or((rest, false), |(r, _)| (r, true));
    let (path, query) = rest.split_once('?').map_or((rest, None), |(p, q)| (p, Some(q)));
    let mut parts = path.split('/');
    let host = parts.next().unwrap_or_default();
    let host = host.rsplit_once('@').map_or(host.to_owned(), |(_, h)| format!("{MASK}@{h}"));
    let path: String =
        parts.map(|p| format!("/{}", if looks_secret(p) { MASK } else { p })).collect();
    let query = query.map_or(String::new(), |q| {
        let hide = |pair: &str| {
            let name = pair.split_once('=').map_or("", |(name, _)| name);
            if name.is_empty() { MASK.into() } else { format!("{name}={MASK}") }
        };
        format!("?{}", q.split('&').map(hide).collect::<Vec<_>>().join("&"))
    });
    let start = if start.is_empty() { String::new() } else { format!("{start}://") };
    format!(
        "{start}{host}{path}{query}{}",
        if fragment { format!("#{MASK}") } else { String::new() }
    )
}

fn masked(server: &Server) -> Server {
    let hide = |all: &BTreeMap<String, String>| -> BTreeMap<String, String> {
        all.keys().map(|k| (k.clone(), MASK.to_owned())).collect()
    };
    Server {
        command: server.command.as_deref().map(mask_text),
        args: mask_args(&server.args),
        env: hide(&server.env),
        url: server.url.as_deref().map(mask_url),
        headers: hide(&server.headers),
    }
}

/// Puts the old values back where the user has left the mask.
fn unmasked(new: &Server, old: Option<&Server>) -> Result<Server> {
    let none = Server::default();
    let old = old.unwrap_or(&none);
    let fill = |new: &BTreeMap<String, String>, old: &BTreeMap<String, String>| {
        new.iter()
            .map(|(k, v)| {
                let v = if v == MASK {
                    old.get(k).ok_or_else(|| Error::Hidden(k.clone()))?
                } else {
                    v
                };
                Ok((k.clone(), v.clone()))
            })
            .collect::<Result<BTreeMap<_, _>>>()
    };
    // The same arguments in the same order, some of them removed.
    let shown = mask_args(&old.args);
    let mut from = 0;
    let args = new.args.iter().map(|arg| {
        if !arg.contains(MASK) {
            if let Some(at) = shown[from..].iter().position(|s| s == arg) {
                from += at + 1;
            }
            return Ok(arg.clone());
        }
        let at = shown[from..].iter().position(|s| s == arg);
        let at = from + at.ok_or_else(|| Error::Hidden(arg.clone()))?;
        from = at + 1;
        Ok(old.args[at].clone())
    });
    let whole = |new: &Option<String>, old: &Option<String>, mask: fn(&str) -> String| match new {
        Some(new) if new.contains(MASK) => match old {
            Some(old) if mask(old) == *new => Ok(Some(old.clone())),
            _ => Err(Error::Hidden(new.clone())),
        },
        other => Ok(other.clone()),
    };
    Ok(Server {
        command: whole(&new.command, &old.command, mask_text)?,
        args: args.collect::<Result<_>>()?,
        env: fill(&new.env, &old.env)?,
        url: whole(&new.url, &old.url, mask_url)?,
        headers: fill(&new.headers, &old.headers)?,
    })
}

// ---- Writing ----

fn check_name(name: &str) -> Result<()> {
    let harmless = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    if name.is_empty() || name.len() > 64 || !name.chars().all(harmless) {
        return Err(Error::Name);
    }
    if name == OWN { Err(Error::Managed(name.into())) } else { Ok(()) }
}

/// What fits a program as well as an address.
const FOR_BOTH: [&str; 12] = [
    "command",
    "url",
    "serverUrl",
    "type",
    "enabled",
    "disabled",
    "startup_timeout_sec",
    "startup_timeout_ms",
    "tool_timeout_sec",
    "timeout",
    "enabled_tools",
    "disabled_tools",
];
/// These are in the form, so the user sees them go.
const IN_FORM: [&str; 4] = ["args", "env", "headers", "http_headers"];

/// The settings that do not fit any more when a program becomes an address or the other way.
fn unfit(old: &Server, new: &Server, keys: impl Iterator<Item = String>) -> Vec<String> {
    let changes = (old.command.is_some() && new.url.is_some())
        || (old.url.is_some() && new.command.is_some());
    keys.filter(|key| changes && !FOR_BOTH.contains(&key.as_str())).collect()
}

/// Changes only what the form shows. Other fields of the entry stay.
fn write_json(tool: Tool, entry: &mut Map<String, Value>, server: &Server) {
    let old = server_in(tool, &Value::Object(entry.clone()));
    for key in unfit(&old, server, entry.keys().cloned()) {
        entry.shift_remove(&key);
    }
    let mut put = |key: &str, value: Value, there: bool| {
        if there {
            entry.insert(key.to_owned(), value);
        } else {
            entry.shift_remove(key);
        }
    };
    put("command", json!(server.command), server.command.is_some());
    put("args", json!(server.args), server.command.is_some());
    put("env", json!(server.env), !server.env.is_empty());
    put(headers_key(tool), json!(server.headers), !server.headers.is_empty());
    let keys = url_keys(tool);
    let used = keys.iter().find(|key| entry.contains_key(**key)).unwrap_or(&keys[0]);
    if let Some(url) = &server.url {
        entry.insert((*used).to_owned(), json!(url));
    } else {
        keys.iter().for_each(|key| drop(entry.shift_remove(*key)));
    }
    if tool == Tool::Claude {
        let old = entry.get("type").and_then(Value::as_str).unwrap_or_default();
        if server.url.is_none() {
            entry.insert("type".into(), "stdio".into());
        } else if old.is_empty() || old == "stdio" {
            entry.insert("type".into(), "http".into());
        }
    }
}

/// Keeps the comment behind the old value.
fn put_value(entry: &mut dyn toml_edit::TableLike, key: &str, mut new: toml_edit::Value) {
    match entry.get_mut(key).and_then(Item::as_value_mut) {
        Some(old) => {
            *new.decor_mut() = old.decor().clone();
            *old = new;
        }
        None => drop(entry.insert(key, value(new))),
    }
}

fn write_toml(entry: &mut dyn toml_edit::TableLike, server: &Server) {
    let there: Map<String, Value> = entry.iter().map(|(k, v)| (k.to_owned(), json_of(v))).collect();
    let old = server_in(Tool::Codex, &Value::Object(there.clone()));
    for key in unfit(&old, server, there.keys().cloned()) {
        entry.remove(&key);
    }
    fn put(entry: &mut dyn toml_edit::TableLike, key: &str, new: Option<&str>) {
        match new {
            None => drop(entry.remove(key)),
            Some(new) if entry.get(key).and_then(Item::as_str) == Some(new) => {}
            Some(new) => put_value(entry, key, new.into()),
        }
    }
    fn put_all(entry: &mut dyn toml_edit::TableLike, key: &str, all: &BTreeMap<String, String>) {
        if all.is_empty() {
            entry.remove(key);
            return;
        }
        if entry.get(key).and_then(Item::as_table_like).is_none() {
            entry.insert(key, value(InlineTable::new()));
        }
        let table = entry.get_mut(key).and_then(Item::as_table_like_mut).expect("just made");
        let gone: Vec<String> =
            table.iter().map(|(k, _)| k.to_owned()).filter(|k| !all.contains_key(k)).collect();
        gone.iter().for_each(|k| drop(table.remove(k)));
        all.iter().for_each(|(k, v)| put(table, k, Some(v)));
    }
    put(entry, "command", server.command.as_deref());
    put(entry, "url", server.url.as_deref());
    let old: Vec<&str> = entry
        .get("args")
        .and_then(Item::as_array)
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .collect();
    if server.command.is_none() || server.args.is_empty() {
        entry.remove("args");
    } else if old != server.args {
        let args = server.args.iter().map(String::as_str).collect::<Array>();
        put_value(entry, "args", args.into());
    }
    put_all(entry, "env", &server.env);
    put_all(entry, "http_headers", &server.headers);
}

type Entry<'a> = &'a dyn Fn(&mut Map<String, Value>) -> std::result::Result<(), String>;

fn edit_json(text: &str, edit: Entry) -> std::result::Result<String, String> {
    let old: Value = if text.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(text).map_err(|e| e.to_string())?
    };
    let mut new = old.clone();
    let root = new.as_object_mut().ok_or("the top level is not an object")?;
    edit(root)?;
    Ok(if new == old { text.to_owned() } else { pretty(&new) })
}

fn on_json(path: &Path, edit: Entry) -> Result<(Option<String>, String)> {
    on_text(path, &|text| edit_json(text, edit))
}

fn on_text(
    path: &Path,
    edit: &dyn Fn(&str) -> std::result::Result<String, String>,
) -> Result<(Option<String>, String)> {
    let before = text_of(path)?;
    let after = edit_text(before.as_deref().unwrap_or_default(), edit)
        .map_err(|detail| Error::Malformed { path: path.to_owned(), detail })?;
    Ok((before, after))
}

/// What happens to one entry of one file.
enum Act<'a> {
    Write(&'a Server),
    /// The same, but switched off. Not for Claude Code, which has no switch.
    WriteOff(&'a Server),
    /// The whole entry as it was in the same tool.
    Restore(&'a Value),
    Turn(bool),
    Remove,
}

/// Calls `act` for the table and all below it.
fn each_table(table: &mut Table, act: &mut dyn FnMut(&mut Table)) {
    act(table);
    for (_, item) in table.iter_mut() {
        match item {
            Item::Table(inner) => each_table(inner, act),
            Item::ArrayOfTables(all) => all.iter_mut().for_each(|inner| each_table(inner, act)),
            _ => {}
        }
    }
}

/// What stands above a table may be about something else, so it goes to the next one.
fn keep_comments(doc: &mut DocumentMut, mut gone: Table) {
    let (mut comments, mut at) = (String::new(), None);
    each_table(&mut gone, &mut |table| {
        let above = table.decor().prefix().and_then(|p| p.as_str()).unwrap_or_default();
        if above.contains('#') {
            comments.push_str(above);
        }
        at = at.max(table.position());
    });
    if comments.is_empty() {
        return;
    }
    let mut next = None;
    each_table(doc.as_table_mut(), &mut |table| {
        if table.position() > at && (next.is_none() || table.position() < next) {
            next = table.position();
        }
    });
    if next.is_none() {
        let end = doc.trailing().as_str().unwrap_or_default().to_owned();
        doc.set_trailing(comments + &end);
        return;
    }
    each_table(doc.as_table_mut(), &mut |table| {
        if table.position() == next {
            let above = table.decor().prefix().and_then(|p| p.as_str()).unwrap_or_default();
            let above = format!("{comments}{above}");
            table.decor_mut().set_prefix(above);
        }
    });
}

fn edit_entry(tool: Tool, path: &Path, name: &str, act: &Act) -> Result<(Option<String>, String)> {
    if is_toml(path) {
        return on_text(path, &|text| {
            let mut doc = parse_toml(text)?;
            let mut parent = Table::new();
            parent.set_implicit(true);
            let servers = doc
                .entry("mcp_servers")
                .or_insert(Item::Table(parent))
                .as_table_like_mut()
                .ok_or("`mcp_servers` is not a table")?;
            if matches!(act, Act::Remove) {
                let gone = servers.remove(name);
                if let Some(Item::Table(gone)) = gone {
                    keep_comments(&mut doc, gone);
                }
                return Ok(doc.to_string());
            }
            let entry = servers
                .entry(name)
                .or_insert(Item::Table(Table::new()))
                .as_table_like_mut()
                .ok_or_else(|| format!("`mcp_servers.{name}` is not a table"))?;
            match act {
                Act::Write(server) => write_toml(entry, server),
                Act::WriteOff(server) => {
                    write_toml(entry, server);
                    entry.insert("enabled", value(false));
                }
                Act::Turn(true) => drop(entry.remove("enabled")),
                Act::Turn(false) => drop(entry.insert("enabled", value(false))),
                Act::Restore(_) | Act::Remove => unreachable!("only for files in JSON"),
            }
            Ok(doc.to_string())
        });
    }
    on_json(path, &|root| {
        let servers = object_entry(root, "mcpServers")?;
        match act {
            Act::Remove => drop(servers.shift_remove(name)),
            Act::Restore(entry) => drop(servers.insert(name.to_owned(), (*entry).clone())),
            Act::Write(server) => write_json(tool, object_entry(servers, name)?, server),
            Act::WriteOff(server) => {
                let entry = object_entry(servers, name)?;
                write_json(tool, entry, server);
                entry.insert("disabled".into(), true.into());
            }
            Act::Turn(on) => {
                let entry = object_entry(servers, name)?;
                if *on {
                    entry.shift_remove("disabled");
                } else {
                    entry.insert("disabled".into(), true.into());
                }
            }
        }
        Ok(())
    })
}

/// The entry in words, without secrets. Those that are new say so.
fn words(tool: Tool, name: &str, entry: Option<&Value>, old: Option<&Value>) -> String {
    let Some(entry) = entry else { return String::new() };
    let (server, before) = (server_in(tool, entry), old.map(|old| server_in(tool, old)));
    let shown = masked(&server);
    let mut lines = vec![format!("[{name}]")];
    if let Some(command) = &shown.command {
        let new =
            command.contains(MASK) && before.as_ref().is_none_or(|b| b.command != server.command);
        lines.push(format!("command: {command}{}", if new { " (new)" } else { "" }));
    }
    let old_args = before.as_ref().map(|b| b.args.clone()).unwrap_or_default();
    for (arg, real) in shown.args.iter().zip(&server.args) {
        let new = arg.contains(MASK) && !old_args.contains(real);
        lines.push(format!("arg: {arg}{}", if new { " (new)" } else { "" }));
    }
    if let Some(url) = &shown.url {
        let new = url.contains(MASK) && before.as_ref().is_none_or(|b| b.url != server.url);
        lines.push(format!("url: {url}{}", if new { " (new)" } else { "" }));
    }
    let mut all =
        |what: &str, now: &BTreeMap<String, String>, then: Option<&BTreeMap<String, String>>| {
            for (k, v) in now {
                let new = then.and_then(|t| t.get(k)) != Some(v);
                lines.push(format!("{what} {k}: {MASK}{}", if new { " (new)" } else { "" }));
            }
        };
    all("env", &server.env, before.as_ref().map(|b| &b.env));
    all("header", &server.headers, before.as_ref().map(|b| &b.headers));
    if !is_on(tool, entry) {
        lines.push(if tool == Tool::Codex { "enabled: false" } else { "disabled: true" }.into());
    }
    lines.join("\n")
}

fn difference(old: &str, new: &str) -> String {
    TextDiff::from_lines(format!("{old}\n"), format!("{new}\n"))
        .iter_all_changes()
        .filter(|line| !line.value().trim().is_empty())
        .map(|line| {
            let sign = match line.tag() {
                ChangeTag::Equal => ' ',
                ChangeTag::Delete => '-',
                ChangeTag::Insert => '+',
            };
            format!("{sign} {}\n", line.value().trim_end())
        })
        .collect()
}

fn edits(places: &Places, change: &Change) -> Result<(Vec<Edit>, Vec<String>)> {
    let entry_of = |tool: Tool, name: &str| -> Result<Option<Value>> {
        Ok(entries(&tool.file(&places.home))?.get(name).cloned())
    };
    let shelved =
        |name: &str| -> Result<Option<Value>> { Ok(entries(&places.shelf())?.get(name).cloned()) };
    // A name that Tandra would not give can still be removed.
    let managed = |name: &str| if name == OWN { Err(Error::Managed(name.into())) } else { Ok(()) };
    let edit = |tool: Tool, name: &str, act: Act| -> Result<Edit> {
        let path = tool.file(&places.home);
        let old = entry_of(tool, name)?;
        let (before, after) = edit_entry(tool, &path, name, &act)?;
        let new = entry_in(&path, &after, name)?;
        let old_words = words(tool, name, old.as_ref(), old.as_ref());
        let preview = difference(&old_words, &words(tool, name, new.as_ref(), old.as_ref()));
        Ok(Edit { path, before, after, preview, quiet: false })
    };
    let shelf = |name: &str, act: Act| -> Result<Edit> {
        let path = places.shelf();
        let (before, after) = edit_entry(Tool::Claude, &path, name, &act)?;
        Ok(Edit { path, before, after, preview: String::new(), quiet: true })
    };
    let mut lost = Vec::new();
    let all = match change {
        Change::Set { tools, name, server, new } => {
            if *new { check_name(name) } else { managed(name) }?;
            if server.command.is_none() == server.url.is_none() {
                return Err(Error::Empty);
            }
            let mut all = Vec::new();
            for &tool in tools {
                let old = entry_of(tool, name)?;
                let off = if tool == Tool::Claude { shelved(name)? } else { None };
                if *new && (old.is_some() || off.is_some()) {
                    return Err(Error::Exists(name.clone()));
                }
                if !*new && old.is_none() && off.is_none() {
                    return Err(Error::NotFound(name.clone()));
                }
                let before = old.as_ref().or(off.as_ref()).map(|old| server_in(tool, old));
                let server = unmasked(server, before.as_ref())?;
                if let (Some(Value::Object(entry)), Some(before)) =
                    (old.as_ref().or(off.as_ref()), &before)
                {
                    let gone = unfit(before, &server, entry.keys().cloned());
                    lost.extend(gone.into_iter().filter(|k| !IN_FORM.contains(&k.as_str())));
                }
                all.push(match (&old, &off) {
                    // It stays switched off.
                    (None, Some(off)) => {
                        let mut edit = shelf(name, Act::Write(&server))?;
                        let now = entry_in(&edit.path, &edit.after, name)?;
                        let was = words(tool, name, Some(off), Some(off));
                        edit.preview =
                            difference(&was, &words(tool, name, now.as_ref(), Some(off)));
                        edit.quiet = false;
                        edit
                    }
                    _ => edit(tool, name, Act::Write(&server))?,
                });
            }
            all
        }
        Change::Copy { from, to, name } => {
            check_name(name)?;
            let there = |tool: Tool| -> Result<Option<Value>> {
                Ok(match entry_of(tool, name)? {
                    None if tool == Tool::Claude => shelved(name)?,
                    entry => entry,
                })
            };
            let entry = there(*from)?.ok_or_else(|| Error::NotFound(name.clone()))?;
            if there(*to)?.is_some() {
                return Err(Error::Exists(name.clone()));
            }
            let mut known = vec!["command", "args", "env", headers_key(*from), "type"];
            known.extend(["enabled", "disabled"]);
            known.extend(url_keys(*from));
            let others = entry.as_object().into_iter().flatten().map(|(k, _)| k.clone());
            lost = others.filter(|k| !known.contains(&k.as_str())).collect();
            let server = server_in(*from, &entry);
            if *from == Tool::Claude && *to == Tool::Codex {
                if entry["type"] == "sse" {
                    lost.push("type: sse".into());
                }
                if entry.to_string().contains("${") {
                    lost.push("${…}".into());
                }
            }
            let on = is_on(*from, &entry) && entry_of(*from, name)?.is_some();
            match (on, to) {
                (true, _) => vec![edit(*to, name, Act::Write(&server))?],
                (false, Tool::Claude) => {
                    let mut edit = shelf(name, Act::Write(&server))?;
                    let now = entry_in(&edit.path, &edit.after, name)?;
                    edit.preview = difference("", &words(*to, name, now.as_ref(), None));
                    edit.quiet = false;
                    vec![edit]
                }
                (false, _) => vec![edit(*to, name, Act::WriteOff(&server))?],
            }
        }
        Change::Turn { tool: Tool::Claude, name, on } => {
            managed(name)?;
            if *on {
                let entry = shelved(name)?.ok_or_else(|| Error::NotFound(name.clone()))?;
                if entry_of(Tool::Claude, name)?.is_some() {
                    return Err(Error::Exists(name.clone()));
                }
                // In this order nothing is lost if the second one fails.
                vec![edit(Tool::Claude, name, Act::Restore(&entry))?, shelf(name, Act::Remove)?]
            } else {
                let entry =
                    entry_of(Tool::Claude, name)?.ok_or_else(|| Error::NotFound(name.clone()))?;
                vec![put_away(places, name, &entry)?, edit(Tool::Claude, name, Act::Remove)?]
            }
        }
        Change::Turn { tool, name, on } => {
            managed(name)?;
            if entry_of(*tool, name)?.is_none() {
                return Err(Error::NotFound(name.clone()));
            }
            vec![edit(*tool, name, Act::Turn(*on))?]
        }
        Change::Remove { tool, name } => {
            managed(name)?;
            if entry_of(*tool, name)?.is_some() {
                vec![edit(*tool, name, Act::Remove)?]
            } else if let Some(off) = shelved(name)?.filter(|_| *tool == Tool::Claude) {
                let mut edit = shelf(name, Act::Remove)?;
                edit.preview = difference(&words(*tool, name, Some(&off), Some(&off)), "");
                edit.quiet = false;
                vec![edit]
            } else {
                return Err(Error::NotFound(name.clone()));
            }
        }
        Change::TurnSkill { tool, skill, on } => vec![turn_skill(places, *tool, skill, *on)?],
    };
    Ok((all, lost))
}

/// Another one that was put away with this name gets a new name.
fn put_away(places: &Places, name: &str, entry: &Value) -> Result<Edit> {
    let path = places.shelf();
    let (live, away) = (entries(&Tool::Claude.file(&places.home))?, entries(&path)?);
    let other = away.get(name).filter(|old| *old != entry).cloned();
    let free = |n: &u32| {
        let name = format!("{name}-{n}");
        !live.contains_key(&name) && !away.contains_key(&name)
    };
    let moved = other.map(|old| (format!("{name}-{}", (2..).find(free).unwrap_or(2)), old));
    let (before, after) = on_json(&path, &|root| {
        let servers = object_entry(root, "mcpServers")?;
        if let Some((name, old)) = &moved {
            servers.insert(name.clone(), old.clone());
        }
        servers.insert(name.to_owned(), entry.clone());
        Ok(())
    })?;
    let preview = moved.as_ref().map(|(new, _)| format!("- [{name}]\n+ [{new}]\n"));
    Ok(Edit { path, before, after, quiet: preview.is_none(), preview: preview.unwrap_or_default() })
}

/// The entry in a text that is not written yet.
fn entry_in(path: &Path, text: &str, name: &str) -> Result<Option<Value>> {
    let text = text.trim_start_matches('\u{feff}');
    let bad = |detail: String| Error::Malformed { path: path.to_owned(), detail };
    if is_toml(path) {
        let doc = parse_toml(text).map_err(bad)?;
        return Ok(doc.get("mcp_servers").and_then(|s| s.get(name)).map(json_of));
    }
    if text.trim().is_empty() {
        return Ok(None);
    }
    let all: Value = serde_json::from_str(text).map_err(|e| bad(e.to_string()))?;
    Ok(all.get("mcpServers").and_then(|s| s.get(name)).cloned())
}

// ---- The switches of skills ----

pub(crate) fn claude_settings(home: &Path) -> PathBuf {
    home.join(".claude").join("settings.json")
}

/// The names that Claude Code leaves out, and the files that Codex does.
pub fn skills_off(places: &Places) -> (Vec<String>, Vec<String>) {
    let settings = text_of(&claude_settings(&places.home)).ok().flatten().unwrap_or_default();
    let settings: Value =
        serde_json::from_str(settings.trim_start_matches('\u{feff}')).unwrap_or_default();
    let names = settings["skillOverrides"].as_object().into_iter().flatten();
    let names = names.filter(|(_, v)| *v == "off").map(|(k, _)| k.clone()).collect();
    let config = text_of(&Tool::Codex.file(&places.home)).ok().flatten().unwrap_or_default();
    let config: DocumentMut = config.trim_start_matches('\u{feff}').parse().unwrap_or_default();
    let tables =
        config.get("skills").and_then(|s| s.get("config")).and_then(Item::as_array_of_tables);
    let off = |t: &&Table| t.get("enabled").and_then(Item::as_bool) == Some(false);
    let path = |t: &Table| t.get("path").and_then(Item::as_str).map(str::to_owned);
    (names, tables.into_iter().flatten().filter(off).filter_map(path).collect())
}

fn turn_skill(places: &Places, tool: Tool, skill: &str, on: bool) -> Result<Edit> {
    let done = |path: PathBuf, (before, after): (Option<String>, String), line: String| {
        let preview = format!("{} {line}\n", if on { '-' } else { '+' });
        Edit { path, before, after, preview, quiet: false }
    };
    match tool {
        Tool::Claude => {
            let path = claude_settings(&places.home);
            let texts = on_json(&path, &|root| {
                let all = object_entry(root, "skillOverrides")?;
                if on {
                    all.shift_remove(skill);
                } else {
                    all.insert(skill.to_owned(), "off".into());
                }
                if all.is_empty() {
                    root.shift_remove("skillOverrides");
                }
                Ok(())
            })?;
            Ok(done(path, texts, format!("skillOverrides {skill}: off")))
        }
        Tool::Codex => {
            let path = Tool::Codex.file(&places.home);
            let texts = on_text(&path, &|text| {
                let mut doc = parse_toml(text)?;
                let mut parent = Table::new();
                parent.set_implicit(true);
                let skills = doc
                    .entry("skills")
                    .or_insert(Item::Table(parent))
                    .as_table_like_mut()
                    .ok_or("`skills` is not a table")?;
                if skills.get("config").is_none() {
                    skills.insert("config", Item::ArrayOfTables(ArrayOfTables::new()));
                }
                let all = skills
                    .get_mut("config")
                    .and_then(Item::as_array_of_tables_mut)
                    .ok_or("`skills.config` is not a list of tables")?;
                // The last one that fits counts, so there is only one.
                all.retain(|t| t.get("path").and_then(Item::as_str) != Some(skill));
                if !on {
                    let mut one = Table::new();
                    one.insert("path", value(skill));
                    one.insert("enabled", value(false));
                    all.push(one);
                } else if all.is_empty() {
                    skills.remove("config");
                    if skills.is_empty() {
                        doc.remove("skills");
                    }
                }
                Ok(doc.to_string())
            })?;
            Ok(done(path, texts, format!("skills.config {skill}: enabled = false")))
        }
        Tool::Antigravity => Err(Error::Managed(skill.into())),
    }
}

// ---- Plans ----

pub fn plan(places: &Places, change: &Change) -> Result<Plan> {
    let (edits, lost) = edits(places, change)?;
    Ok(Plan {
        digest: digest(&edits),
        changes: edits.iter().filter(|e| !e.quiet).map(shown).collect(),
        lost,
    })
}

fn shown(edit: &Edit) -> Shown {
    let before = edit.before.as_deref().unwrap_or_default();
    let plain = before.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let reformats = !is_toml(&edit.path)
        && pretty_json(before).is_some_and(|p| p.trim_end() != plain.trim_end());
    Shown {
        path: edit.path.clone(),
        is_new: edit.before.is_none(),
        preview: edit.preview.clone(),
        reformats,
    }
}

/// The rest of a file does not count, because Claude Code writes to its own all the time.
fn digest(edits: &[Edit]) -> String {
    let mut hasher = DefaultHasher::new();
    for e in edits {
        (&e.path, &e.preview, e.before.is_none()).hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

/// Writes the plan with this digest, and nothing if another one would be needed now.
pub fn apply(places: &Places, change: &Change, digest_shown: &str) -> Result<()> {
    let (edits, _) = edits(places, change)?;
    if digest(&edits) != digest_shown {
        return Err(Error::Changed);
    }
    for edit in &edits {
        if text_of(&edit.path)? != edit.before {
            return Err(Error::Changed);
        }
    }
    for edit in edits.iter().filter(|e| e.before.as_ref() != Some(&e.after)) {
        if edit.before.is_some() {
            if !edit.quiet {
                back_up(&edit.path)?;
            }
            replace(&edit.path, &edit.after)?;
        } else {
            if let Some(folder) = edit.path.parent() {
                fs::create_dir_all(folder)?;
            }
            write_new(&edit.path, &edit.after)?;
        }
    }
    Ok(())
}

/// Only for the user, because it can hold keys.
pub(crate) fn write_new(path: &Path, text: &str) -> std::io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(&mut options.open(path)?, text.as_bytes())
}

/// The first copy stays for ever, and one more is the text before the last change.
fn back_up(path: &Path) -> std::io::Result<()> {
    let with = |end: &str| {
        let mut name = path.as_os_str().to_owned();
        name.push(end);
        PathBuf::from(name)
    };
    let first = with(".tandra-bak");
    let to = if first.exists() { with(".tandra-bak.last") } else { first };
    fs::copy(path, to).map(drop)
}
