//! Shows which programs work together here, for a user who looks for the reason
//! of a problem. It only reads, and only when it is asked.

use std::path::{Path, PathBuf};
use std::{fs, io};

use serde::Serialize;
use serde_json::Value;
use tandra_core::check_database;
use tandra_history::{Homes, Ledger};
use tandra_workspace::{Error, Program, installed_tool};
use tauri::{AppHandle, Manager, State};

use crate::commands::{App, Result, cache, in_background};
use crate::setup;

/// What has become of the programs of the installer at the start. `None` for a
/// build from source, which has none.
pub struct Synced(pub Option<std::result::Result<(), String>>);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Health {
    Good,
    /// There is none yet, or this build has none.
    None,
    Bad,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Part {
    name: &'static str,
    state: Health,
    detail: Option<String>,
}

/// The `tandra-mcp` that the settings of a tool name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Server {
    /// The one that this window would set.
    Ours,
    /// Another one with the same content.
    Same,
    /// Another version.
    Other,
    /// There is no such file.
    Gone,
    /// The settings name none.
    None,
    /// The settings could not be read.
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Tool {
    tool: &'static str,
    installed: bool,
    path: Option<String>,
    version: Option<String>,
    server: Server,
    server_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Diagnosis {
    parts: Vec<Part>,
    tools: Vec<Tool>,
    /// Variables that move the settings of a tool to where Tandra does not look.
    moved: Vec<&'static str>,
    /// All of it in English, for a message to somebody else.
    report: String,
}

fn bad(name: &'static str, detail: impl ToString) -> Part {
    Part { name, state: Health::Bad, detail: Some(detail.to_string()) }
}

fn database(
    name: &'static str,
    folder: &Path,
    check: impl Fn(&Path) -> std::result::Result<(), String>,
) -> Part {
    let file = folder.join(name);
    match file.metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            Part { name, state: Health::None, detail: None }
        }
        Err(e) => bad(name, e),
        Ok(_) => match check(&file) {
            Ok(()) => Part { name, state: Health::Good, detail: None },
            Err(e) => bad(name, e),
        },
    }
}

/// `plan` is what `tandra setup` says about the settings.
fn server(plan: &Value, tool: &str) -> (Server, Option<String>) {
    let Some(named) = plan["servers"].get(tool) else { return (Server::Unknown, None) };
    let Some(path) = named.as_str() else { return (Server::None, None) };
    let (file, ours) = (Path::new(path), Path::new(plan["server"].as_str().unwrap_or_default()));
    let state = if same_path(file, ours) {
        Server::Ours
    } else if file.is_absolute() && !file.exists() {
        Server::Gone
    } else if file.is_absolute() && same_content(file, ours).unwrap_or(false) {
        Server::Same
    } else {
        Server::Other
    };
    let state = if state == Server::Ours && !ours.exists() { Server::Gone } else { state };
    // Another command can have secrets in it.
    let is_server = ["tandra-mcp", "tandra-mcp.exe"]
        .iter()
        .any(|name| file.file_name().is_some_and(|own| own.eq_ignore_ascii_case(name)))
        && (file.is_absolute() || file.components().count() == 1)
        && (file.exists() || !path.contains(char::is_whitespace));
    (state, is_server.then(|| path.to_owned()))
}

fn same_path(a: &Path, b: &Path) -> bool {
    a == b || fs::canonicalize(a).is_ok_and(|a| fs::canonicalize(b).is_ok_and(|b| a == b))
}

fn same_content(a: &Path, b: &Path) -> io::Result<bool> {
    Ok(a.metadata()?.len() == b.metadata()?.len() && fs::read(a)? == fs::read(b)?)
}

/// Folders that say who the user is or what they work on, and what stands for
/// each of them.
struct Mask {
    folders: Vec<(Vec<char>, &'static str)>,
    /// How the user is called on this computer, which other folders can name.
    user: Vec<char>,
}

impl Mask {
    fn new(folders: impl IntoIterator<Item = (PathBuf, &'static str)>, user: &str) -> Self {
        let plain = |folder: PathBuf| {
            let folder = folder.to_string_lossy().into_owned();
            let folder = folder.trim_start_matches(r"\\?\").trim_end_matches(['/', '\\']);
            folder.chars().collect::<Vec<_>>()
        };
        let mut all: Vec<_> =
            folders.into_iter().map(|(folder, name)| (plain(folder), name)).collect();
        // Nothing but a drive or a slash would hide too much.
        all.retain(|(folder, _)| folder.len() > 3);
        all.sort_by_key(|(folder, _)| std::cmp::Reverse(folder.len()));
        Self { folders: all, user: user.chars().collect() }
    }

    fn hide(&self, text: &str) -> String {
        let chars: Vec<char> = text.chars().collect();
        let mut out = String::new();
        let mut at = 0;
        while at < chars.len() {
            let mut folders = self.folders.iter();
            let folder = folders.find_map(|(f, name)| Some((length_of(f, &chars[at..])?, *name)));
            let found = folder.or_else(|| {
                // Two letters can be a part of many things.
                let is_short = self.user.len() <= 2 && self.user.iter().all(char::is_ascii);
                let length = length_of(&self.user, &chars[at..]).filter(|_| !is_short)?;
                let in_word = |c: Option<&char>| c.is_some_and(|c| c.is_alphanumeric());
                let before = at.checked_sub(1).and_then(|at| chars.get(at));
                let is_part = in_word(before) || in_word(chars.get(at + length));
                (!is_part).then_some((length, "<user>"))
            });
            match found {
                Some((length, name)) => {
                    out += name;
                    at += length;
                }
                None => {
                    out.push(chars[at]);
                    at += 1;
                }
            }
        }
        out
    }
}

/// How much of the text is this folder, if it begins with it. Both kinds of
/// slashes count, and doubled ones as they stand in JSON.
fn length_of(folder: &[char], text: &[char]) -> Option<usize> {
    let is_slash = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let mut at = 0;
    for c in folder {
        let other = *text.get(at)?;
        let same = if is_slash(*c) {
            is_slash(other)
        } else if cfg!(windows) {
            c.to_lowercase().eq(other.to_lowercase())
        } else {
            *c == other
        };
        if !same {
            return None;
        }
        at += 1;
        while is_slash(*c) && text.get(at).is_some_and(|c| is_slash(*c)) {
            at += 1;
        }
    }
    Some(at)
}

impl Diagnosis {
    fn new(
        mut parts: Vec<Part>,
        mut tools: Vec<Tool>,
        moved: Vec<&'static str>,
        mask: &Mask,
    ) -> Self {
        let hide = |text: &mut Option<String>| *text = text.as_deref().map(|text| mask.hide(text));
        parts.iter_mut().for_each(|part| hide(&mut part.detail));
        for tool in &mut tools {
            hide(&mut tool.path);
            hide(&mut tool.version);
            hide(&mut tool.server_path);
        }
        let report = report(&parts, &tools, &moved);
        Self { parts, tools, moved, report }
    }
}

fn report(parts: &[Part], tools: &[Tool], moved: &[&str]) -> String {
    use std::env::consts::{ARCH, OS};
    use std::fmt::Write;
    let mut text = format!("Tandra {} ({OS} {ARCH})\n", env!("CARGO_PKG_VERSION"));
    for Part { name, state, detail } in parts {
        let state = match state {
            Health::Good => "good",
            Health::None => "none",
            Health::Bad => "failed",
        };
        let detail = detail.as_deref().map(|d| format!(": {d}")).unwrap_or_default();
        let _ = writeln!(text, "{name}: {state}{detail}");
    }
    for tool in tools {
        let or = |text: &Option<String>, other: &str| text.as_deref().unwrap_or(other).to_owned();
        let found = if tool.installed {
            format!("{} at {}", or(&tool.version, "no version"), or(&tool.path, "unknown place"))
        } else {
            "not found".into()
        };
        let server = match tool.server {
            Server::Ours => "this window's",
            Server::Same => "a copy of this window's",
            Server::Other => "another one",
            Server::Gone => "missing file",
            Server::None => "not set",
            Server::Unknown => "unknown",
        };
        let place = tool.server_path.as_deref().map(|p| format!(" at {p}")).unwrap_or_default();
        let _ = writeln!(text, "{}: {found}; tandra-mcp: {server}{place}", tool.tool);
    }
    for name in moved {
        let _ = writeln!(text, "{name} is set");
    }
    text
}

#[tauri::command]
pub async fn diagnose_toolchain(handle: AppHandle) -> Result<Diagnosis> {
    let folder = cache(&handle, "usage", "io")?;
    in_background(move || {
        let synced: State<Synced> = handle.state();
        let programs = match &synced.0 {
            None => Part { name: "programs", state: Health::None, detail: None },
            Some(Ok(())) => Part { name: "programs", state: Health::Good, detail: None },
            Some(Err(e)) => bad("programs", e),
        };
        let data = tandra_core::default_data_dir()?;
        let parts = vec![
            programs,
            database("tandra.db", &data, |file| check_database(file).map_err(|e| e.to_string())),
            database("tokens.db", &data, |file| Ledger::check(file).map_err(|e| e.to_string())),
        ];
        // The window says more about these errors where the settings are.
        let plan = setup::plan(None, "en").unwrap_or_default();
        let programs = [
            ("claude", Program::Claude),
            ("codex", Program::Codex),
            ("antigravity", Program::Antigravity),
        ];
        // Each can take some seconds.
        let tools = std::thread::scope(|scope| {
            let asked = programs.map(|(tool, program)| {
                let folder = &folder;
                (tool, scope.spawn(move || installed_tool(program, folder)))
            });
            asked.map(|(tool, asked)| {
                let found = asked.join().unwrap_or(Err(Error::NotFound));
                let (server, server_path) = server(&plan, tool);
                let installed = !matches!(found, Err(Error::NotInstalled(_)));
                let found = found.unwrap_or_default();
                let (path, version) = (found.path, found.version);
                Tool { tool, installed, path, version, server, server_path }
            })
        });
        let is_set = |name: &&str| std::env::var_os(name).is_some_and(|value| !value.is_empty());
        let moved = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"].into_iter().filter(is_set).collect();
        let homes = Homes::of_user();
        let mut folders = vec![
            (std::env::home_dir().unwrap_or_default(), "~"),
            (data, "<Tandra data>"),
            (homes.claude, "<Claude data>"),
            (homes.codex, "<Codex data>"),
        ];
        let projects = handle.state::<App>().store().and_then(|s| Ok(s.list_projects()?));
        let projects = projects.unwrap_or_default();
        folders.extend(projects.into_iter().map(|project| (project.path.into(), "<project>")));
        let user = std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" });
        let mask = Mask::new(folders, &user.unwrap_or_default());
        Ok(Diagnosis::new(parts, tools.into(), moved, &mask))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn folders_of_the_user_are_hidden_in_every_spelling() {
        let (home, data) = if cfg!(windows) {
            (r"C:\Users\Me Too", r"D:\Me\data")
        } else {
            ("/home/me too", "/mnt/me/data")
        };
        let mask = Mask::new(
            [
                (home.into(), "~"),
                (data.into(), "<Tandra data>"),
                (Path::new(home).join("shop"), "<project>"),
                ("/".into(), "<all>"),
                (PathBuf::new(), "<none>"),
            ],
            "ann",
        );
        assert_eq!(mask.hide("/opt/ann/x ann. manner ann2"), "/opt/<user>/x <user>. manner ann2");
        let named = |user| Mask::new([], user).hide("/opt/王明/al/x");
        assert_eq!(
            (named("王明"), named("al")),
            ("/opt/<user>/al/x".into(), "/opt/王明/al/x".into())
        );
        let sep = std::path::MAIN_SEPARATOR;
        assert_eq!(mask.hide(&format!("{home}{sep}bin")), format!("~{sep}bin"));
        assert_eq!(
            mask.hide(&format!("a {home}{sep}shop{sep}x, {data}")),
            format!("a <project>{sep}x, <Tandra data>")
        );
        assert_eq!(mask.hide("nothing / here"), "nothing / here");
        if cfg!(windows) {
            for text in ["c:/users/ME TOO/x", r"C:\\Users\\me too\x", r"c:\Users/Me Too\x"] {
                assert!(mask.hide(text).starts_with('~'), "{text}");
            }
            assert_eq!(mask.hide(r"\\?\C:\Users\Me Too"), r"\\?\~");
        }
    }

    #[test]
    fn it_is_clear_which_server_a_tool_starts() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, text: &str| {
            let file = dir.path().join(name).join("tandra-mcp.exe");
            fs::create_dir(file.parent().unwrap()).unwrap();
            fs::write(&file, text).unwrap();
            file.to_string_lossy().into_owned()
        };
        let ours = file("ours", "1");
        let (copy, old) = (file("copy", "1"), file("old", "2"));
        let gone = dir.path().join("gone/tandra-mcp").to_string_lossy().into_owned();
        for (named, state) in [
            (json!(ours), Server::Ours),
            (json!(copy), Server::Same),
            (json!(old), Server::Other),
            (json!(gone), Server::Gone),
            (json!("tandra-mcp"), Server::Other),
            (Value::Null, Server::None),
        ] {
            let plan = json!({ "server": ours, "servers": { "codex": named } });
            assert_eq!(server(&plan, "codex"), (state, named.as_str().map(Into::into)));
        }
        // Another command can have secrets in it.
        for command in [
            "npx --key=secret",
            "start --key=secret /bin/tandra-mcp",
            "/opt/secret",
            "/bin/env KEY=secret /bin/tandra-mcp",
            "C:/run.exe --key=secret C:/bin/tandra-mcp.exe",
        ] {
            let plan = json!({ "server": ours, "servers": { "codex": command } });
            assert_eq!(server(&plan, "codex").1, None, "{command}");
        }
        // An older program does not tell.
        assert_eq!(server(&json!({ "changes": [] }), "codex"), (Server::Unknown, None));
        assert_eq!(server(&Value::Null, "codex"), (Server::Unknown, None));
    }

    #[test]
    fn a_database_is_only_looked_at() {
        let dir = tempfile::tempdir().unwrap();
        let fine = |_: &Path| Ok(());
        assert_eq!(database("tandra.db", dir.path(), fine).state, Health::None);
        fs::write(dir.path().join("tandra.db"), "x").unwrap();
        assert_eq!(database("tandra.db", dir.path(), fine).state, Health::Good);
        let broken = database("tandra.db", dir.path(), |file| {
            check_database(file).map_err(|e| e.to_string())
        });
        assert_eq!(broken.state, Health::Bad);
        assert_eq!(fs::read_to_string(dir.path().join("tandra.db")).unwrap(), "x");
    }

    #[test]
    fn nothing_in_the_report_names_the_user() {
        let home = if cfg!(windows) { r"C:\Users\secret" } else { "/home/secret" };
        let path = |name: &str| Some(Path::new(home).join(name).to_string_lossy().into_owned());
        let tool = Tool {
            tool: "codex",
            installed: true,
            path: path("codex"),
            version: Some(format!("codex 1.2 {home}")),
            server: Server::Other,
            server_path: Some("/other/secret/tandra-mcp".into()),
        };
        let parts = vec![bad("tandra.db", format!("cannot open {home}"))];
        let mask = Mask::new([(home.into(), "~")], "secret");
        let found = Diagnosis::new(parts, vec![tool], vec!["CODEX_HOME"], &mask);
        assert!(!serde_json::to_string(&found).unwrap().contains("secret"));
        for part in ["codex 1.2", "tandra.db: failed: cannot open ~", "another one", "CODEX_HOME"] {
            assert!(found.report.contains(part), "{part}: {}", found.report);
        }
    }
}
