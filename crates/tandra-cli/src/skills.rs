//! The skills in the user's own folders of each tool. Skills from elsewhere
//! are shown first, and only what was shown is installed.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read as _, Seek as _};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use toml_edit::{DocumentMut, Item};

use crate::servers::{
    Error, Places, Result, Tool, claude_settings, skills_off, text_of, write_new,
};
use crate::setup::replace;

const FILE: &str = "SKILL.md";
const MAX_BYTES: u64 = 20 << 20;
const MAX_FILES: usize = 2000;
const MAX_TEXT: u64 = 1 << 20;
const MAX_FOUND: usize = 200;
const MAX_DEPTH: usize = 6;
/// Of folders to look into.
const MAX_LOOKS: usize = 20_000;
const GIT_TIME: Duration = Duration::from_secs(180);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    Claude,
    Codex,
    /// For Codex and Antigravity.
    Shared,
    Antigravity,
}

impl Place {
    const ALL: [Place; 4] = [Place::Claude, Place::Codex, Place::Shared, Place::Antigravity];

    fn folder(self, home: &Path) -> PathBuf {
        match self {
            Place::Claude => home.join(".claude").join("skills"),
            Place::Codex => home.join(".codex").join("skills"),
            Place::Shared => home.join(".agents").join("skills"),
            Place::Antigravity => home.join(".gemini").join("config").join("skills"),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Place::Claude => "claude",
            Place::Codex => "codex",
            Place::Shared => "shared",
            Place::Antigravity => "antigravity",
        }
    }

    /// The tool has a switch in its own settings.
    fn has_switch(self) -> bool {
        matches!(self, Place::Claude | Place::Codex)
    }

    /// Where Tandra keeps the ones that are off.
    fn shelf(self, places: &Places) -> PathBuf {
        ours(places).join("skills-off").join(self.name())
    }
}

fn ours(places: &Places) -> PathBuf {
    places.data.join("extensions")
}

#[derive(Debug, Serialize)]
pub struct Skill {
    pub place: Place,
    /// The name of its folder.
    pub id: String,
    pub name: String,
    pub description: String,
    pub on: bool,
    pub path: PathBuf,
    /// The folder is only a link to another one.
    pub link: bool,
    /// Other places whose folder is really the same one.
    pub also: Vec<Place>,
    /// How the tool's own switch calls it, or nothing if there is none.
    pub key: Option<String>,
    pub source: Option<Record>,
}

/// Where a skill came from, and how it was then.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Record {
    pub url: String,
    pub path: String,
    pub commit: String,
    pub hash: String,
}

/// What a plugin or the tool itself brings.
#[derive(Debug, Serialize)]
pub struct Extra {
    pub tool: Tool,
    /// Empty for what is built in.
    pub name: String,
    pub on: bool,
    pub skills: Vec<String>,
    pub servers: Vec<String>,
}

// ---- Reading ----

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

fn folders_in(folder: &Path) -> Vec<(String, PathBuf)> {
    let all = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut all: Vec<_> = all
        .filter(|e| e.path().is_dir())
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
        .collect();
    all.sort();
    all
}

fn skills_in(folder: &Path) -> Vec<(String, PathBuf)> {
    let mut all = folders_in(folder);
    all.retain(|(id, path)| !id.starts_with('.') && path.join(FILE).is_file());
    all
}

fn text_in(path: &Path) -> Result<String> {
    if fs::metadata(path)?.len() > MAX_TEXT {
        return Err(Error::TooBig);
    }
    Ok(String::from_utf8_lossy(&fs::read(path)?).into_owned())
}

/// The name and the description at the top of the file, as far as they are plain.
fn front_matter(text: &str) -> (String, String) {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    let mut fields: BTreeMap<&str, String> = BTreeMap::new();
    if lines.next().map(str::trim_end) != Some("---") {
        return Default::default();
    }
    let mut last = "";
    for line in lines.take_while(|l| l.trim_end() != "---") {
        if line.starts_with([' ', '\t']) {
            if let Some(value) = fields.get_mut(last) {
                value.push(' ');
                value.push_str(line.trim());
            }
        } else if let Some((key, value)) = line.split_once(':') {
            last = key.trim();
            let value = value.trim();
            let block = value.starts_with(['>', '|']) && value.len() <= 3;
            fields.insert(last, if block { String::new() } else { value.to_owned() });
        }
    }
    let mut take = |key: &str| plain(fields.remove(key).unwrap_or_default().trim());
    (take("name"), take("description"))
}

fn plain(value: &str) -> String {
    if let Some(rest) = value.strip_prefix('"') {
        let (mut out, mut escaped) = (String::new(), false);
        for c in rest.chars() {
            match (escaped, c) {
                (false, '"') => break,
                (false, '\\') => escaped = true,
                (true, 'n' | 't') => (out.push(' '), escaped = false).1,
                _ => (out.push(c), escaped = false).1,
            }
        }
        return out;
    }
    if let Some(rest) = value.strip_prefix('\'') {
        let rest = rest.replace("''", "\u{0}");
        return rest.split('\'').next().unwrap_or_default().replace('\u{0}', "'");
    }
    value.split(" #").next().unwrap_or_default().trim().to_owned()
}

/// The places that lead to the same folder through a link.
fn same_folder(places: &Places, place: Place) -> Vec<Place> {
    let real = |place: Place| fs::canonicalize(place.folder(&places.home)).ok();
    let here = real(place);
    let others = Place::ALL.into_iter().filter(|other| *other != place);
    others.filter(|other| here.is_some() && real(*other) == here).collect()
}

pub fn list(places: &Places) -> Vec<Skill> {
    let (names_off, files_off) = skills_off(places);
    let records = records(places);
    let mut all: Vec<Skill> = Vec::new();
    for place in Place::ALL {
        let live = skills_in(&place.folder(&places.home)).into_iter().map(|s| (s, true));
        let away = skills_in(&place.shelf(places)).into_iter().map(|s| (s, false));
        for ((id, path), live) in live.chain(away) {
            if !live && all.iter().any(|s| s.place == place && s.id == id) {
                continue;
            }
            let file = path.join(FILE);
            let (name, description) = front_matter(&text_in(&file).unwrap_or_default());
            let key = match place {
                Place::Claude => Some(id.clone()),
                Place::Codex => Some(file.to_string_lossy().into_owned()),
                _ => None,
            };
            let off = key.as_ref().is_some_and(|key| match place {
                Place::Claude => names_off.contains(key),
                _ => files_off.contains(key),
            });
            all.push(Skill {
                place,
                name: if name.is_empty() { id.clone() } else { name },
                description,
                on: live && !off,
                link: is_link(&path),
                also: if live { same_folder(places, place) } else { Vec::new() },
                key,
                source: records.get(&record_key(place, &id)).cloned(),
                id,
                path,
            });
        }
    }
    all
}

fn json_in(path: &Path) -> Value {
    let text = text_of(path).ok().flatten().unwrap_or_default();
    serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap_or_default()
}

fn keys_of(value: &Value) -> Vec<String> {
    value.as_object().into_iter().flatten().map(|(k, _)| k.clone()).collect()
}

fn plugin(tool: Tool, name: String, on: bool, folder: &Path) -> Extra {
    let about = [".claude-plugin", ".codex-plugin"];
    let about = about[usize::from(tool == Tool::Codex)];
    let named = json_in(&folder.join(about).join("plugin.json"))["mcpServers"].take();
    let all = match &named {
        Value::Object(_) => named,
        Value::String(file) => json_in(&folder.join(file)),
        _ => json_in(&folder.join(".mcp.json")),
    };
    let inner = ["mcpServers", "mcp_servers"].iter().find_map(|k| all.get(k));
    let servers = keys_of(inner.unwrap_or(&all));
    let skills = skills_in(&folder.join("skills")).into_iter().map(|(id, _)| id).collect();
    Extra { tool, name, on, skills, servers }
}

/// The parts that the user did not add one by one. They are only shown.
pub fn extras(places: &Places) -> Vec<Extra> {
    let home = &places.home;
    let mut all = Vec::new();
    let claude = home.join(".claude");
    let enabled = json_in(&claude_settings(home))["enabledPlugins"].take();
    let installed = json_in(&claude.join("plugins").join("installed_plugins.json"));
    for (name, at) in installed["plugins"].as_object().into_iter().flatten() {
        let Some(folder) = at[0]["installPath"].as_str() else { continue };
        let on = enabled[name].as_bool() != Some(false);
        all.push(plugin(Tool::Claude, name.clone(), on, Path::new(folder)));
    }
    // What comes with the account.
    for (_, account) in folders_in(&claude.join("plugins").join("synced")) {
        for (id, folder) in folders_in(&account) {
            let about = json_in(&folder.join(".claude-plugin").join("plugin.json"));
            let name = about["name"].as_str().unwrap_or(&id).to_owned();
            all.push(plugin(Tool::Claude, name, true, &folder));
        }
    }
    let synced: BTreeSet<String> = folders_in(&claude.join("skills").join("synced"))
        .iter()
        .flat_map(|(_, account)| skills_in(account))
        .map(|(id, _)| id)
        .collect();
    all.push(Extra {
        tool: Tool::Claude,
        name: "claude.ai".into(),
        on: true,
        skills: synced.into_iter().collect(),
        servers: Vec::new(),
    });
    let config = text_of(&Tool::Codex.file(home)).ok().flatten().unwrap_or_default();
    let config: DocumentMut = config.trim_start_matches('\u{feff}').parse().unwrap_or_default();
    let plugins = config.get("plugins").and_then(Item::as_table_like);
    for (name, entry) in plugins.into_iter().flat_map(|p| p.iter()) {
        let Some((short, shop)) = name.rsplit_once('@') else { continue };
        let versions = home.join(".codex").join("plugins").join("cache").join(shop).join(short);
        let changed = |path: &Path| fs::metadata(path).and_then(|m| m.modified()).ok();
        let newest = folders_in(&versions).into_iter().max_by_key(|(_, path)| changed(path));
        let Some((_, folder)) = newest else { continue };
        let on = entry.get("enabled").and_then(Item::as_bool) != Some(false);
        all.push(plugin(Tool::Codex, name.to_owned(), on, &folder));
    }
    let system = skills_in(&home.join(".codex").join("skills").join(".system"));
    all.push(Extra {
        tool: Tool::Codex,
        name: String::new(),
        on: true,
        skills: system.into_iter().map(|(id, _)| id).collect(),
        servers: Vec::new(),
    });
    for (name, folder) in folders_in(&home.join(".gemini").join("config").join("plugins")) {
        all.push(plugin(Tool::Antigravity, name, true, &folder));
    }
    all.retain(|e| !e.skills.is_empty() || !e.servers.is_empty());
    all
}

// ---- Folders ----

/// The files of a skill by their names with `/`. Links are left out.
fn files_in(folder: &Path) -> Result<Vec<(String, PathBuf)>> {
    let (mut all, mut size) = (Vec::new(), 0);
    let mut open = vec![(String::new(), folder.to_owned())];
    while let Some((start, folder)) = open.pop() {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let about = fs::symlink_metadata(entry.path())?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if about.is_dir() && name != ".git" {
                open.push((format!("{start}{name}/"), entry.path()));
            } else if about.is_file() {
                size += about.len();
                all.push((format!("{start}{name}"), entry.path()));
            }
            if size > MAX_BYTES || all.len() > MAX_FILES || open.len() > MAX_FILES {
                return Err(Error::TooBig);
            }
        }
    }
    all.sort();
    Ok(all)
}

/// FNV-1a, because it is kept and must stay the same in later versions.
fn hash_of<'a>(parts: impl IntoIterator<Item = &'a [u8]>) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let mut add = |byte: u8| hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    for part in parts {
        (part.len() as u64).to_le_bytes().into_iter().for_each(&mut add);
        part.iter().copied().for_each(&mut add);
    }
    format!("{hash:016x}")
}

fn hash_folder(folder: &Path) -> Result<String> {
    let mut parts = Vec::new();
    for (name, path) in files_in(folder)? {
        parts.push(name.into_bytes());
        parts.push(fs::read(path)?);
    }
    Ok(hash_of(parts.iter().map(Vec::as_slice)))
}

fn copy_files(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for (name, path) in files_in(from)? {
        let to = to.join(name);
        if let Some(folder) = to.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::copy(path, to)?;
    }
    Ok(())
}

/// Everything, or an error: what is left out here would be gone.
fn copy_all(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (about, to) = (fs::symlink_metadata(entry.path())?, to.join(entry.file_name()));
        if about.is_dir() {
            copy_all(&entry.path(), &to)?;
        } else if about.is_file() {
            fs::copy(entry.path(), to)?;
        } else {
            return Err(Error::Io(format!("{} is a link", entry.path().display())));
        }
    }
    Ok(())
}

fn move_folder(from: &Path, to: &Path) -> Result<()> {
    if let Some(folder) = to.parent() {
        fs::create_dir_all(folder)?;
    }
    match fs::rename(from, to) {
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            if let Err(e) = copy_all(from, to) {
                fs::remove_dir_all(to).ok();
                return Err(e);
            }
            Ok(fs::remove_dir_all(from)?)
        }
        done => Ok(done?),
    }
}

fn clear(folder: &Path) -> Result<()> {
    match fs::remove_dir_all(folder) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// A new place for what a change takes away.
fn kept(places: &Places, place: Place, id: &str) -> PathBuf {
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    let name = format!("{}-{id}-{}", place.name(), now.as_millis());
    ours(places).join("replaced").join(name)
}

/// One plain name, also for Windows.
fn good_id(id: &str) -> bool {
    let harmless = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
    let stem = id.split('.').next().unwrap_or_default().to_ascii_uppercase();
    let numbered = |start: &str| {
        stem.strip_prefix(start).is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
    };
    let device =
        ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT");
    !id.is_empty()
        && id.len() <= 64
        && id.chars().all(harmless)
        && !id.starts_with(['.', '-'])
        && !id.ends_with('.')
        && !device
}

/// A path below a folder, and nothing else.
fn below(root: &Path, path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    path.components().all(|c| matches!(c, Component::Normal(_))).then(|| root.join(path))
}

/// Where an installed skill is, and whether the tool sees it there.
fn find(places: &Places, place: Place, id: &str) -> Result<(PathBuf, bool)> {
    let none = || Error::NotFound(id.to_owned());
    if id.is_empty() || id.starts_with('.') || id.contains(['/', '\\', ':']) {
        return Err(none());
    }
    [(place.folder(&places.home), true), (place.shelf(places), false)]
        .into_iter()
        .map(|(folder, live)| (folder.join(id), live))
        .find(|(folder, _)| folder.join(FILE).is_file())
        .ok_or_else(none)
}

// ---- Where they came from ----

fn records_file(places: &Places) -> PathBuf {
    ours(places).join("skills.json")
}

fn record_key(place: Place, id: &str) -> String {
    format!("{}/{id}", place.name())
}

fn records(places: &Places) -> BTreeMap<String, Record> {
    serde_json::from_value(json_in(&records_file(places))).unwrap_or_default()
}

fn set_record(places: &Places, place: Place, id: &str, record: Option<Record>) -> Result<()> {
    let mut all = records(places);
    let key = record_key(place, id);
    match record {
        Some(record) => drop(all.insert(key, record)),
        None if all.remove(&key).is_none() => return Ok(()),
        None => {}
    }
    save(&records_file(places), &all)
}

fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    let text = serde_json::to_string_pretty(value).map_err(|e| Error::Io(e.to_string()))?;
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    if path.exists() {
        return replace(path, &text).map_err(|e| Error::Io(e.to_string()));
    }
    Ok(write_new(path, &text)?)
}

// ---- Looking at new ones ----

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub owner: String,
    pub repo: String,
    pub branch: Option<String>,
    pub path: String,
}

impl Source {
    fn url(&self) -> String {
        let start = format!("https://github.com/{}/{}", self.owner, self.repo);
        match (&self.branch, self.path.as_str()) {
            (None, _) => start,
            (Some(branch), "") => format!("{start}/tree/{branch}"),
            (Some(branch), path) => format!("{start}/tree/{branch}/{path}"),
        }
    }
}

/// What a browser shows for a repository, a folder or a file, or `owner/repo`.
pub fn parse_source(text: &str) -> Result<Source> {
    let text = text.trim();
    let text = text.split(['?', '#']).next().unwrap_or_default();
    let web = text.strip_prefix("https://github.com/");
    let parts: Vec<&str> = web.unwrap_or(text).trim_end_matches('/').split('/').collect();
    let word = |part: &str| {
        let harmless = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
        !part.is_empty()
            && !part.starts_with('-')
            && part.chars().all(harmless)
            && part.chars().any(|c| c != '.')
    };
    let step = |part: &&str| !["", ".", ".."].contains(part) && !part.contains(['\\', ':']);
    let (owner, repo, rest) = match parts.as_slice() {
        [owner, repo, rest @ ..] if web.is_some() || rest.is_empty() => (owner, repo, rest),
        _ => return Err(Error::NotGitHub),
    };
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    let (branch, mut path) = match rest {
        [] => (None, Vec::new()),
        ["tree" | "blob", branch, path @ ..] => (Some(*branch), path.to_vec()),
        _ => return Err(Error::NotGitHub),
    };
    path.pop_if(|last| *last == FILE);
    if !word(owner) || !word(repo) || !branch.is_none_or(word) || !path.iter().all(step) {
        return Err(Error::NotGitHub);
    }
    Ok(Source {
        owner: (*owner).to_owned(),
        repo: repo.to_owned(),
        branch: branch.map(str::to_owned),
        path: path.join("/"),
    })
}

#[derive(Debug, Serialize)]
pub struct Candidate {
    /// Below the repository or the folder.
    pub path: String,
    pub id: String,
    pub name: String,
    pub description: String,
    pub files: Vec<String>,
    pub text: String,
    pub hash: String,
    /// The code of an error if it cannot be installed.
    pub problem: Option<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct Offer {
    pub url: Option<String>,
    pub found: Vec<Candidate>,
}

/// What a download left for the installation.
#[derive(Serialize, Deserialize)]
struct Staged {
    url: String,
    commit: String,
}

fn staging(places: &Places) -> PathBuf {
    ours(places).join("staging")
}

fn git(folder: &Path, args: &[&str]) -> Result<String> {
    let failed = |e: std::io::Error| Error::Git(e.to_string());
    let (mut out, mut errors) = (tempfile::tempfile()?, tempfile::tempfile()?);
    let mut command = Command::new("git");
    command
        .current_dir(folder)
        // Links become plain files, and nothing is changed on the way.
        .args(["-c", "core.symlinks=false", "-c", "core.autocrlf=false"])
        .args(["-c", "core.longpaths=true"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .stdin(Stdio::null())
        .stdout(out.try_clone()?)
        .stderr(errors.try_clone()?);
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
        command.env_remove(name);
    }
    let mut child = command.spawn().map_err(failed)?;
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(failed)? {
            break status;
        }
        if start.elapsed() > GIT_TIME {
            child.kill().ok();
            child.wait().ok();
            return Err(Error::Git("it took too long".into()));
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let text = |file: &mut fs::File| -> Result<String> {
        let mut bytes = Vec::new();
        file.rewind()?;
        file.read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
    };
    if status.success() { text(&mut out) } else { Err(Error::Git(text(&mut errors)?)) }
}

pub fn fetch(places: &Places, source: &str) -> Result<Offer> {
    let source = parse_source(source)?;
    let remote = format!("https://github.com/{}/{}.git", source.owner, source.repo);
    fetch_from(places, &source, &remote)
}

/// Downloads to a folder of Tandra. Nothing in it is run.
pub fn fetch_from(places: &Places, source: &Source, remote: &str) -> Result<Offer> {
    let staging = staging(places);
    clear(&staging)?;
    fs::create_dir_all(&staging)?;
    let mut args = vec!["clone", "-q", "--depth", "1", "--no-tags", "--single-branch"];
    args.push("--template=");
    if let Some(branch) = &source.branch {
        args.extend(["--branch", branch]);
    }
    args.extend(["--", remote, "repo"]);
    git(&staging, &args)?;
    let repo = staging.join("repo");
    let commit = git(&repo, &["rev-parse", "HEAD"])?;
    clear(&repo.join(".git"))?;
    save(&staging.join("source.json"), &Staged { url: source.url(), commit })?;
    let found = candidates(&repo, &source.path, &source.repo)?;
    Ok(Offer { url: Some(source.url()), found })
}

/// The skills in a folder of the user.
pub fn open(folder: &Path) -> Result<Offer> {
    let name = folder.file_name().unwrap_or_default().to_string_lossy();
    Ok(Offer { url: None, found: candidates(folder, "", &name)? })
}

fn candidates(root: &Path, start: &str, root_name: &str) -> Result<Vec<Candidate>> {
    let none = || Error::NotFound(FILE.into());
    let first = below(root, start).filter(|p| p.is_dir()).ok_or_else(none)?;
    let mut open = vec![(start.to_owned(), first, 0)];
    let (mut found, mut looks) = (Vec::new(), 0);
    while let Some((path, folder, depth)) = open.pop() {
        looks += 1;
        if looks > MAX_LOOKS {
            return Err(Error::TooBig);
        }
        if fs::symlink_metadata(folder.join(FILE)).is_ok_and(|m| m.is_file()) {
            let id = path.rsplit('/').next().filter(|id| !id.is_empty()).unwrap_or(root_name);
            found.push(candidate(&folder, id.to_owned(), path.clone()));
            if found.len() == MAX_FOUND {
                break;
            }
            continue;
        }
        if depth == MAX_DEPTH {
            continue;
        }
        for (name, inner) in folders_in(&folder).into_iter().rev() {
            if name != ".git" && name != "node_modules" && !is_link(&inner) {
                let path = if path.is_empty() { name } else { format!("{path}/{name}") };
                open.push((path, inner, depth + 1));
            }
        }
    }
    if found.is_empty() { Err(none()) } else { Ok(found) }
}

fn candidate(folder: &Path, id: String, path: String) -> Candidate {
    let read = || -> Result<(Vec<String>, String, String)> {
        let files = files_in(folder)?.into_iter().map(|(name, _)| name).collect();
        Ok((files, text_in(&folder.join(FILE))?, hash_folder(folder)?))
    };
    let (read, problem) = match read() {
        Ok(read) => (read, (!good_id(&id)).then(|| Error::Name.code())),
        Err(e) => (Default::default(), Some(e.code())),
    };
    let (files, text, hash) = read;
    let (name, description) = front_matter(&text);
    let name = if name.is_empty() { id.clone() } else { name };
    Candidate { path, id, name, description, files, text, hash, problem }
}

// ---- Changes ----

#[derive(Debug, Deserialize)]
pub struct Install {
    /// The user's folder, or nothing for what was downloaded.
    pub folder: Option<PathBuf>,
    pub path: String,
    pub id: String,
    /// Of what the user has seen.
    pub hash: String,
    pub places: Vec<Place>,
    pub replace: bool,
}

pub fn install(places: &Places, what: &Install) -> Result<()> {
    let id = &what.id;
    if !good_id(id) {
        return Err(Error::Name);
    }
    let root = what.folder.clone().unwrap_or_else(|| staging(places).join("repo"));
    let from = below(&root, &what.path)
        .filter(|p| p.join(FILE).is_file())
        .ok_or_else(|| Error::NotFound(id.clone()))?;
    let mut targets = Vec::new();
    for &place in &what.places {
        let live = place.folder(&places.home).join(id);
        let old = find(places, place, id).ok().map(|(folder, _)| folder);
        // Something else with this name also counts.
        let taken = old.is_some() || fs::symlink_metadata(&live).is_ok();
        if taken && (!what.replace || old.is_none()) {
            return Err(Error::Exists(id.clone()));
        }
        if old.as_deref().is_some_and(is_link) {
            return Err(Error::Managed(id.clone()));
        }
        targets.push((place, old, live));
    }
    let record = match &what.folder {
        Some(_) => None,
        None => {
            let staged: Staged =
                serde_json::from_value(json_in(&staging(places).join("source.json")))
                    .map_err(|_| Error::Changed)?;
            let (path, hash) = (what.path.clone(), what.hash.clone());
            Some(Record { url: staged.url, path, commit: staged.commit, hash })
        }
    };
    let incoming = ours(places).join("incoming");
    let mut written: Vec<Place> = Vec::new();
    for (place, old, live) in targets {
        // The one before has written to the same folder.
        if same_folder(places, place).iter().any(|other| written.contains(other)) {
            set_record(places, place, id, record.clone())?;
            continue;
        }
        written.push(place);
        clear(&incoming)?;
        copy_files(&from, &incoming)?;
        if hash_folder(&incoming)? != what.hash {
            clear(&incoming)?;
            return Err(Error::Changed);
        }
        match old {
            None => move_folder(&incoming, &live)?,
            Some(old) => {
                let kept = kept(places, place, id);
                move_folder(&old, &kept)?;
                if let Err(e) = move_folder(&incoming, &old) {
                    move_folder(&kept, &old).ok();
                    return Err(e);
                }
            }
        }
        set_record(places, place, id, record.clone())?;
    }
    Ok(())
}

/// Puts a skill away or back. The other places have a switch in the settings.
pub fn set_on(places: &Places, place: Place, id: &str, on: bool) -> Result<()> {
    let (folder, live) = find(places, place, id)?;
    if place.has_switch() || is_link(&folder) {
        return Err(Error::Managed(id.to_owned()));
    }
    let to = if on { place.folder(&places.home) } else { place.shelf(places) }.join(id);
    if live == on {
        // It is there, but so may be the one that was put away.
        let away = place.shelf(places).join(id).exists();
        return if on && away { Err(Error::Exists(id.to_owned())) } else { Ok(()) };
    }
    if fs::symlink_metadata(&to).is_ok() {
        return Err(Error::Exists(id.to_owned()));
    }
    move_folder(&folder, &to)
}

#[derive(Debug, Serialize)]
pub struct Text {
    pub text: String,
    pub hash: String,
}

pub fn read(places: &Places, place: Place, id: &str) -> Result<Text> {
    let file = find(places, place, id)?.0.join(FILE);
    if fs::metadata(&file)?.len() > MAX_TEXT {
        return Err(Error::TooBig);
    }
    let bytes = fs::read(&file)?;
    let hash = hash_of([bytes.as_slice()]);
    let bad =
        |e: std::string::FromUtf8Error| Error::Malformed { path: file, detail: e.to_string() };
    Ok(Text { text: String::from_utf8(bytes).map_err(bad)?, hash })
}

/// Writes the file if it is still the one with this hash, and keeps the old one.
pub fn write(places: &Places, place: Place, id: &str, text: &str, hash: &str) -> Result<()> {
    let old = read(places, place, id)?;
    if old.hash != hash {
        return Err(Error::Changed);
    }
    let mut text = text.replace("\r\n", "\n");
    if old.text.contains("\r\n") {
        text = text.replace('\n', "\r\n");
    }
    if text == old.text {
        return Ok(());
    }
    let mut kept = kept(places, place, id).into_os_string();
    kept.push(".md");
    let kept = PathBuf::from(kept);
    if let Some(folder) = kept.parent() {
        fs::create_dir_all(folder)?;
    }
    write_new(&kept, &old.text)?;
    let file = find(places, place, id)?.0.join(FILE);
    replace(&file, &text).map_err(|e| Error::Io(e.to_string()))
}

#[derive(Debug, Serialize)]
pub struct Compared {
    /// The downloaded one is the one that was installed.
    pub same: bool,
    pub changed_here: bool,
    /// Where it is in what was downloaded.
    pub path: String,
}

/// Compares an installed skill with the download that was just made for it.
pub fn compare(places: &Places, place: Place, id: &str) -> Result<Compared> {
    let none = || Error::NotFound(id.to_owned());
    let folder = find(places, place, id)?.0;
    let record = records(places).remove(&record_key(place, id)).ok_or_else(none)?;
    let staged = json_in(&staging(places).join("source.json"));
    if staged["url"].as_str() != Some(&record.url) {
        return Err(Error::Changed);
    }
    let new = below(&staging(places).join("repo"), &record.path)
        .filter(|p| p.join(FILE).is_file())
        .ok_or_else(none)?;
    Ok(Compared {
        same: hash_folder(&new)? == record.hash,
        changed_here: hash_folder(&folder).ok().as_ref() != Some(&record.hash),
        path: record.path,
    })
}

/// Gives the folder for the recycle bin. Of a link only the link goes, at once.
pub fn remove(places: &Places, place: Place, id: &str) -> Result<Option<PathBuf>> {
    let folder = find(places, place, id)?.0;
    if !is_link(&folder) {
        return Ok(Some(folder));
    }
    if cfg!(windows) {
        fs::remove_dir(&folder)?
    } else {
        fs::remove_file(&folder)?
    }
    Ok(None)
}

pub fn forget(places: &Places, place: Place, id: &str) -> Result<()> {
    if find(places, place, id).is_ok() {
        return Err(Error::Exists(id.to_owned()));
    }
    set_record(places, place, id, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_to_another_drive_has_everything() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("a"), dir.path().join("b"));
        fs::create_dir_all(from.join(".git")).unwrap();
        fs::write(from.join(".git").join("HEAD"), "x").unwrap();
        copy_all(&from, &to).unwrap();
        assert_eq!(fs::read_to_string(to.join(".git").join("HEAD")).unwrap(), "x");
    }
}
