use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};

use tandra_cli::setup::{
    Change, Outcome, SetupError, apply, apply_each, plan_setup, preview, reformats, steps,
};
use tempfile::TempDir;

struct Env {
    home: TempDir,
    project: TempDir,
}

impl Env {
    fn new() -> Env {
        Env { home: tempfile::tempdir().unwrap(), project: tempfile::tempdir().unwrap() }
    }

    fn claude(&self) -> PathBuf {
        self.home.path().join(".claude.json")
    }

    fn codex(&self) -> PathBuf {
        self.home.path().join(".codex").join("config.toml")
    }

    fn antigravity(&self) -> PathBuf {
        self.home.path().join(".gemini").join("config").join("mcp_config.json")
    }

    fn plan(&self) -> Vec<Change> {
        plan_setup(self.home.path(), self.project.path(), Path::new(BIN)).unwrap()
    }
}

const BIN: &str = r"C:\Program Files\tandra\tandra-mcp.exe";

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn json(path: &Path) -> serde_json::Value {
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn preserves_other_servers() {
    let e = Env::new();
    let other = r#"{"big": 12345678901234567890123, "mcpServers": {"other": {"command": "o"}}}"#;
    write(&e.claude(), other);
    write(&e.antigravity(), other);
    write(&e.codex(), "# keep me\nmodel = \"m\"\n\n[mcp_servers.other]\ncommand = \"o\"\n");
    apply(&e.plan()).unwrap();
    for path in [e.claude(), e.antigravity()] {
        let v = json(&path);
        assert_eq!(v["mcpServers"]["other"]["command"], "o");
        assert_eq!(v["mcpServers"]["tandra"]["command"], BIN);
        assert_eq!(v["mcpServers"]["tandra"]["args"], serde_json::json!([]));
        assert!(fs::read_to_string(&path).unwrap().contains("12345678901234567890123"));
    }
    let text = fs::read_to_string(e.codex()).unwrap();
    assert!(text.contains("# keep me") && text.contains("[mcp_servers.other]"), "{text}");
    let doc: toml_edit::DocumentMut = text.parse().unwrap();
    assert_eq!(doc["mcp_servers"]["tandra"]["command"].as_str(), Some(BIN));
    assert!(doc["mcp_servers"]["tandra"]["args"].as_array().unwrap().is_empty());
}

#[test]
fn idempotent() {
    let e = Env::new();
    fs::write(e.project.path().join("CLAUDE.md"), "# Rules").unwrap();
    apply(&e.plan()).unwrap();
    assert!(e.plan().is_empty());
}

#[test]
fn planning_writes_nothing() {
    let e = Env::new();
    assert_eq!(e.plan().len(), 5);
    assert!(fs::read_dir(e.home.path()).unwrap().next().is_none());
    assert!(fs::read_dir(e.project.path()).unwrap().next().is_none());
}

#[test]
fn malformed_config_aborts() {
    for text in ["{oops", "[]", r#"{"mcpServers": []}"#] {
        let e = Env::new();
        write(&e.claude(), text);
        let err = plan_setup(e.home.path(), e.project.path(), Path::new(BIN)).unwrap_err();
        assert!(err.to_string().contains(".claude.json"), "{err}");
        assert_eq!(fs::read_to_string(e.claude()).unwrap(), text);
    }
    let e = Env::new();
    write(&e.codex(), "= broken");
    let err = plan_setup(e.home.path(), e.project.path(), Path::new(BIN)).unwrap_err();
    assert!(err.to_string().contains("config.toml"), "{err}");
}

#[test]
fn claude_md_only_when_present() {
    let e = Env::new();
    let claude_md = e.project.path().join("CLAUDE.md");
    assert!(e.plan().iter().all(|c| c.path != claude_md));
    fs::write(&claude_md, "# Rules\r\nBe kind.\r\n").unwrap();
    apply(&e.plan()).unwrap();
    let text = fs::read_to_string(&claude_md).unwrap();
    assert!(text.starts_with("# Rules\r\nBe kind.\r\n\r\n<!-- tandra:start -->\r\n"), "{text:?}");
}

#[test]
fn old_instruction_block_is_replaced_in_place() {
    let e = Env::new();
    let agents = e.project.path().join("AGENTS.md");
    fs::write(&agents, "top\n<!-- tandra:start -->\nold\n<!-- tandra:end -->\nbottom\n").unwrap();
    apply(&e.plan()).unwrap();
    let text = fs::read_to_string(&agents).unwrap();
    assert!(text.starts_with("top\n<!-- tandra:start -->\nBefore you start"), "{text}");
    assert!(text.ends_with("<!-- tandra:end -->\nbottom\n") && !text.contains("\nold\n"), "{text}");
}

#[test]
fn unclosed_instruction_block_aborts() {
    let e = Env::new();
    fs::write(e.project.path().join("AGENTS.md"), "<!-- tandra:start -->\nmine\n").unwrap();
    let err = plan_setup(e.home.path(), e.project.path(), Path::new(BIN)).unwrap_err();
    assert!(err.to_string().contains("AGENTS.md"));
}

#[test]
fn existing_files_are_backed_up() {
    let e = Env::new();
    write(&e.claude(), r#"{"a": 1}"#);
    apply(&e.plan()).unwrap();
    let backup = e.home.path().join(".claude.json.tandra-bak");
    assert_eq!(fs::read_to_string(backup).unwrap(), r#"{"a": 1}"#);
}

/// A running Claude Code rewrites `.claude.json` at any time.
#[test]
fn file_changed_after_preview_stops_every_write() {
    let e = Env::new();
    write(&e.claude(), "{}");
    let changes = e.plan();
    write(&e.claude(), r#"{"new": 1}"#);
    assert!(apply(&changes).is_err());
    assert_eq!(fs::read_to_string(e.claude()).unwrap(), r#"{"new": 1}"#);
    assert!(!e.codex().exists() && !e.project.path().join("AGENTS.md").exists());
}

#[test]
fn preview_shows_only_changed_lines() {
    let e = Env::new();
    write(&e.claude(), r#"{"token":"secret","mcpServers":{"other":{"command":"o"}}}"#);
    let changes = e.plan();
    let text = preview(changes.iter().find(|c| c.path == e.claude()).unwrap());
    assert!(text.contains("+") && text.contains("tandra-mcp.exe"), "{text}");
    assert!(!text.contains("secret"), "{text}");
}

/// On Linux, a file that was just written cannot run while another test's
/// starting process still holds a copy of the write handle. That clears by
/// itself within moments.
fn spawn_fresh_copy(command: &mut Command) -> Child {
    for _ in 0..100 {
        match command.spawn() {
            Err(e) if e.kind() == std::io::ErrorKind::ExecutableFileBusy => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            result => return result.unwrap(),
        }
    }
    panic!("the copied program stayed busy");
}

/// Runs the real command from a folder that also holds a stand-in server
/// binary, with the home folder pointed at a temp folder.
fn run_setup(e: &Env, answer: &str) -> Output {
    run_setup_in(e, e.project.path(), Some(e.project.path()), "en", answer)
}

fn run_setup_in(e: &Env, cwd: &Path, given: Option<&Path>, lang: &str, answer: &str) -> Output {
    let bin = tempfile::tempdir().unwrap();
    let suffix = std::env::consts::EXE_SUFFIX;
    let exe = bin.path().join(format!("tandra{suffix}"));
    fs::copy(env!("CARGO_BIN_EXE_tandra"), &exe).unwrap();
    fs::write(bin.path().join(format!("tandra-mcp{suffix}")), "").unwrap();
    let mut command = Command::new(exe);
    command
        .arg("setup")
        .args(given)
        .current_dir(cwd)
        .env("HOME", e.home.path())
        .env("USERPROFILE", e.home.path())
        .env("TANDRA_DATA_DIR", e.home.path().join("data"))
        .env("TANDRA_LANG", lang)
        .env_remove("CLAUDE_CONFIG_DIR")
        .env("CODEX_HOME", "elsewhere")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn_fresh_copy(&mut command);
    child.stdin.take().unwrap().write_all(answer.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn command_writes_only_after_yes() {
    let e = Env::new();
    for answer in ["", "n\n", "\n"] {
        assert!(run_setup(&e, answer).status.success());
        assert!(!e.claude().exists());
    }
    let o = run_setup(&e, "y\n");
    let out = String::from_utf8(o.stdout).unwrap();
    assert!(o.status.success() && out.contains(".claude.json") && out.contains("tandra-mcp"));
    let err = String::from_utf8(o.stderr).unwrap();
    assert!(err.contains("CODEX_HOME") && err.contains("tandra project add"), "{err}");
    assert!(json(&e.claude())["mcpServers"]["tandra"].is_object());
    assert!(e.project.path().join("AGENTS.md").exists());
}

#[test]
fn later_runs_keep_the_first_backup() {
    let e = Env::new();
    write(&e.claude(), r#"{"a": 1}"#);
    apply(&e.plan()).unwrap();
    fs::write(e.claude(), r#"{"b": 2}"#).unwrap();
    apply(&e.plan()).unwrap();
    let read = |name: &str| fs::read_to_string(e.home.path().join(name)).unwrap();
    assert_eq!(read(".claude.json.tandra-bak"), r#"{"a": 1}"#);
    assert_eq!(read(".claude.json.tandra-bak.2"), r#"{"b": 2}"#);
}

/// An existing file must never be left half written. A hard link shows
/// whether the old content was overwritten in place or swapped out whole.
#[test]
fn existing_files_are_replaced_whole() {
    let e = Env::new();
    write(&e.claude(), "{}");
    let witness = e.home.path().join("witness");
    fs::hard_link(e.claude(), &witness).unwrap();
    apply(&e.plan()).unwrap();
    assert_eq!(fs::read_to_string(&witness).unwrap(), "{}");
    assert!(json(&e.claude())["mcpServers"]["tandra"].is_object());
}

#[cfg(unix)]
#[test]
fn links_and_permissions_survive() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let e = Env::new();
    let target = e.home.path().join("dotfiles.json");
    fs::write(&target, "{}").unwrap();
    fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();
    symlink(&target, e.claude()).unwrap();
    apply(&e.plan()).unwrap();
    assert!(fs::symlink_metadata(e.claude()).unwrap().is_symlink());
    assert!(json(&target)["mcpServers"]["tandra"].is_object());
    assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o640);
}

#[test]
fn registered_project_gets_no_warning() {
    let e = Env::new();
    let store = tandra_core::Store::open(&e.home.path().join("data")).unwrap();
    store.add_project("p", e.project.path().to_str().unwrap()).unwrap();
    let o = run_setup(&e, "n\n");
    assert!(!String::from_utf8(o.stderr).unwrap().contains("tandra project add"));
}

#[test]
fn preview_hides_values_next_to_the_change() {
    let e = Env::new();
    write(
        &e.claude(),
        r#"{"mcpServers":{"tandra":{"command":"old","env":{"K":"secret"},"args":["x"]}}}"#,
    );
    write(
        &e.codex(),
        "[mcp_servers]\nother = { command = \"o\", env = { K = \"secret\" } }\n\
         tandra = { command = \"old\", env = { K = 'secret' } }\n",
    );
    for c in e.plan().iter().filter(|c| c.before.is_some()) {
        let text = preview(c);
        assert!(text.contains("old") && text.contains("tandra-mcp.exe"), "{text}");
        assert!(!text.contains("secret"), "{text}");
    }
    apply(&e.plan()).unwrap();
    assert!(fs::read_to_string(e.codex()).unwrap().contains("K = 'secret'"));
}

/// One line that holds every server must not reveal the other ones.
#[test]
fn preview_hides_other_servers_on_the_same_line() {
    let e = Env::new();
    write(
        &e.codex(),
        "mcp_servers = { other = { command = \"o\", args = [\"--key\", \"secret\"] } }\n",
    );
    let changes = e.plan();
    let text = preview(changes.iter().find(|c| c.path == e.codex()).unwrap());
    assert!(text.contains("tandra-mcp.exe") && !text.contains("secret"), "{text}");
}

#[test]
fn reports_when_json_layout_will_change() {
    for (text, expected) in [("{\"a\":1}", true), ("{\r\n  \"a\": 1\r\n}", false)] {
        let e = Env::new();
        write(&e.claude(), text);
        let changes = e.plan();
        let change = changes.iter().find(|c| c.path == e.claude()).unwrap();
        assert_eq!(reformats(change), expected, "{text}");
        assert!(!reformats(changes.iter().find(|c| c.path == e.codex()).unwrap()));
    }
}

#[test]
fn partial_failure_names_the_files_already_written() {
    let e = Env::new();
    let first = e.home.path().join("first");
    // The second path needs `first` to be a folder, so writing it fails.
    let changes = [first.clone(), first.join("second")].map(|path| Change {
        path,
        before: None,
        after: "x".into(),
    });
    let err = apply(&changes).unwrap_err().to_string();
    assert!(err.contains("second") && err.contains("already written"), "{err}");
    assert!(
        err.contains(&format!("{};", first.display())) || err.ends_with(first.to_str().unwrap())
    );
}

/// Adding a key puts a comma after the one before it, which is no real change.
#[test]
fn preview_skips_lines_that_only_gain_a_comma() {
    let e = Env::new();
    write(&e.claude(), "{\n  \"token\": \"secret\"\n}\n");
    let changes = e.plan();
    let text = preview(changes.iter().find(|c| c.path == e.claude()).unwrap());
    assert!(text.contains("tandra-mcp.exe") && !text.contains("secret"), "{text}");
}

/// Where each version of the desktop app keeps its settings, newest first.
#[cfg(windows)]
const DESKTOP: &[&str] = &[
    "AppData/Local/Claude-Data/claude_pzs8sxrjxfjjc",
    "AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude",
    "AppData/Roaming/Claude",
];
#[cfg(target_os = "macos")]
const DESKTOP: &[&str] = &["Library/Application Support/Claude"];

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn desktop_app_is_set_up_when_installed() {
    // Leftover folders of older versions are ignored.
    for (i, current) in DESKTOP.iter().enumerate() {
        let e = Env::new();
        for folder in &DESKTOP[i..] {
            fs::create_dir_all(e.home.path().join(folder)).unwrap();
        }
        let file = e.home.path().join(current).join("claude_desktop_config.json");
        fs::write(&file, r#"{"mcpServers":{"other":{"command":"o"}},"preferences":{"a":1}}"#)
            .unwrap();
        let changes = e.plan();
        assert_eq!(changes.len(), 6);
        apply(&changes).unwrap();
        let v = json(&file);
        assert_eq!(v["mcpServers"]["tandra"]["command"], BIN);
        assert_eq!(v["mcpServers"]["other"]["command"], "o");
        assert_eq!(v["preferences"]["a"], 1);
        assert!(e.plan().is_empty());
    }
}

/// A folder that already holds the user's servers wins over an empty one.
#[cfg(windows)]
#[test]
fn desktop_folder_with_a_config_is_preferred() {
    let e = Env::new();
    for folder in DESKTOP {
        fs::create_dir_all(e.home.path().join(folder)).unwrap();
    }
    let file = e.home.path().join(DESKTOP[1]).join("claude_desktop_config.json");
    fs::write(&file, r#"{"mcpServers":{"other":{"command":"o"}}}"#).unwrap();
    let desktop: Vec<_> =
        e.plan().into_iter().filter(|c| c.path.ends_with("claude_desktop_config.json")).collect();
    assert_eq!(desktop.len(), 1);
    assert_eq!(fs::canonicalize(&desktop[0].path).unwrap(), fs::canonicalize(&file).unwrap());
}

fn claude_rules(e: &Env) -> PathBuf {
    e.home.path().join(".claude").join("settings.json")
}

fn antigravity_rules(e: &Env) -> PathBuf {
    e.home.path().join(".gemini").join("antigravity-cli").join("settings.json")
}

#[test]
fn the_tools_of_tandra_are_allowed_once() {
    let e = Env::new();
    fs::create_dir_all(antigravity_rules(&e).parent().unwrap()).unwrap();
    apply(&e.plan()).unwrap();
    assert_eq!(
        json(&claude_rules(&e))["permissions"]["allow"],
        serde_json::json!(["mcp__tandra__*"])
    );
    let rules = json(&antigravity_rules(&e));
    assert_eq!(rules["permissions"]["allow"], serde_json::json!(["mcp(tandra/*)"]));
    let doc: toml_edit::DocumentMut = fs::read_to_string(e.codex()).unwrap().parse().unwrap();
    let mode = &doc["mcp_servers"]["tandra"]["default_tools_approval_mode"];
    assert_eq!(mode.as_str(), Some("approve"));
    assert!(e.plan().is_empty());
}

#[test]
fn rules_of_the_user_stay() {
    let e = Env::new();
    let rules = r#"{"model":"m","permissions":{"deny":["mcp__tandra__dispatch_task"],"allow":["Bash(ls)"]}}"#;
    write(&claude_rules(&e), rules);
    write(&e.codex(), "[mcp_servers.tandra]\ndefault_tools_approval_mode = \"prompt\"\n");
    apply(&e.plan()).unwrap();
    let expected = serde_json::json!({
        "model": "m",
        "permissions": {
            "deny": ["mcp__tandra__dispatch_task"],
            "allow": ["Bash(ls)", "mcp__tandra__*"],
        },
    });
    assert_eq!(json(&claude_rules(&e)), expected);
    assert!(fs::read_to_string(e.codex()).unwrap().contains("\"prompt\""));
}

/// Claude Code reads both the same way.
#[test]
fn a_rule_for_the_whole_server_is_enough() {
    let e = Env::new();
    write(&claude_rules(&e), r#"{"permissions":{"allow":["mcp__tandra"]}}"#);
    assert!(e.plan().iter().all(|change| change.path != claude_rules(&e)));
}

#[test]
fn a_permission_list_of_another_kind_is_refused() {
    for text in [r#"{"permissions":{"allow":"all"}}"#, r#"{"permissions":[]}"#] {
        let e = Env::new();
        write(&claude_rules(&e), text);
        let err = plan_setup(e.home.path(), e.project.path(), Path::new(BIN)).unwrap_err();
        assert!(err.to_string().contains("settings.json"), "{err}");
        assert_eq!(fs::read_to_string(claude_rules(&e)).unwrap(), text);
    }
}

#[test]
fn without_the_antigravity_cli_its_rules_are_left_out() {
    let e = Env::new();
    assert!(e.plan().iter().all(|change| change.path != antigravity_rules(&e)));
}

fn run_json(e: &Env, args: &[&str]) -> Output {
    let bin = tempfile::tempdir().unwrap();
    let suffix = std::env::consts::EXE_SUFFIX;
    let exe = bin.path().join(format!("tandra{suffix}"));
    fs::copy(env!("CARGO_BIN_EXE_tandra"), &exe).unwrap();
    // The server is named in the files, so its place has to stay the same.
    let server = e.home.path().join(format!("tandra-mcp{suffix}"));
    fs::write(&server, "").unwrap();
    let mut command = Command::new(exe);
    command
        .arg("setup")
        .args(args)
        .arg("--server")
        .arg(server)
        .env("HOME", e.home.path())
        .env("USERPROFILE", e.home.path())
        .env("TANDRA_DATA_DIR", e.home.path().join("data"))
        .env("TANDRA_LANG", "en")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    spawn_fresh_copy(&mut command).wait_with_output().unwrap()
}

#[test]
fn the_window_gets_the_plan_as_json_and_writes_only_what_it_has_shown() {
    let e = Env::new();
    let project = e.project.path().to_str().unwrap().to_owned();
    let plan = || -> serde_json::Value {
        let o = run_json(&e, &[&project, "--json"]);
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        serde_json::from_slice(&o.stdout).unwrap()
    };
    let first = plan();
    assert_eq!(first["changes"].as_array().unwrap().len(), 5);
    assert_eq!(first["changes"][0]["is_new"], true);
    assert!(first["changes"][0]["preview"].as_str().unwrap().contains("tandra-mcp"));
    assert_eq!(first["connected"]["claude"], false);
    assert_eq!(first["servers"]["claude"], serde_json::Value::Null);
    assert!(!e.claude().exists());

    write(&e.claude(), r#"{"a": 1}"#);
    let digest = first["digest"].as_str().unwrap();
    assert!(!run_json(&e, &[&project, "--apply", digest]).status.success());
    assert!(!e.codex().exists());

    let second = plan();
    let digest = second["digest"].as_str().unwrap();
    assert!(run_json(&e, &[&project, "--apply", digest]).status.success());
    let last = plan();
    assert_eq!(last["changes"], serde_json::json!([]));
    let all = serde_json::json!({ "claude": true, "codex": true, "antigravity": true });
    assert_eq!(last["connected"], all);
    assert!(last["server"].as_str().unwrap().contains("tandra-mcp"));
    for agent in ["claude", "codex", "antigravity"] {
        assert_eq!(last["servers"][agent], last["server"], "{agent}");
    }
}

#[test]
fn without_a_project_only_the_settings_of_the_agents_are_planned() {
    let e = Env::new();
    let all = plan_setup(e.home.path(), None, Path::new(BIN)).unwrap();
    assert_eq!(all.len(), 4);
    assert!(all.iter().all(|c| c.path.starts_with(e.home.path())));
}

fn plan_of(o: &Output) -> serde_json::Value {
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    serde_json::from_slice(&o.stdout).unwrap()
}

/// Claude Code writes to its file all the time while it runs.
#[test]
fn the_window_can_write_although_another_part_of_a_file_has_changed() {
    let e = Env::new();
    write(&e.claude(), "{\n  \"starts\": 1\n}\n");
    let plan = plan_of(&run_json(&e, &["--json"]));
    write(&e.claude(), "{\n  \"starts\": 2,\n  \"tips\": {}\n}\n");
    let o = run_json(&e, &["--apply", plan["digest"].as_str().unwrap()]);
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    let now = json(&e.claude());
    assert_eq!(now["starts"], 2);
    assert!(now["mcpServers"]["tandra"]["command"].is_string());
}

#[test]
fn the_window_keeps_another_server_that_works() {
    let e = Env::new();
    let other = e.project.path().join(format!("tandra-mcp{}", std::env::consts::EXE_SUFFIX));
    fs::write(&other, "").unwrap();
    let entry = serde_json::json!({"mcpServers": {"tandra": {"command": other, "args": ["-v"]}}});
    write(&e.claude(), &entry.to_string());
    let toml = toml_edit::value(other.to_str().unwrap()).to_string();
    write(&e.codex(), &format!("[mcp_servers.tandra]\ncommand = {toml}\nargs = []\n"));
    // This one is gone, so it is replaced.
    write(
        &e.antigravity(),
        r#"{"mcpServers": {"tandra": {"command": "/gone/tandra-mcp", "args": []}}}"#,
    );
    let plan = plan_of(&run_json(&e, &["--json"]));
    let connected = serde_json::json!({"claude": true, "codex": true, "antigravity": false});
    assert_eq!(plan["connected"], connected);
    let o = run_json(&e, &["--apply", plan["digest"].as_str().unwrap()]);
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    assert_eq!(json(&e.claude()), entry);
    let codex: toml_edit::DocumentMut = fs::read_to_string(e.codex()).unwrap().parse().unwrap();
    assert_eq!(codex["mcp_servers"]["tandra"]["command"].as_str(), other.to_str());
    // What only makes it easier is still added.
    let mode = codex["mcp_servers"]["tandra"]["default_tools_approval_mode"].as_str();
    assert_eq!(mode, Some("approve"));
    let new = json(&e.antigravity())["mcpServers"]["tandra"]["command"].clone();
    assert_ne!(new, "/gone/tandra-mcp");
    // The command line still moves all of them, for example to the copy that updates itself.
    assert!(e.plan().iter().any(|c| c.path == e.claude()));
}

/// Inside a project, the records are of the folder above, but the
/// instructions go into this one.
#[test]
fn setup_shows_the_project_next_to_the_files_that_it_writes() {
    let e = Env::new();
    let text = |o: &Output| String::from_utf8(o.stdout.clone()).unwrap();
    let unknown = text(&run_setup(&e, "n\n"));
    assert!(!unknown.contains("Registered project:"), "{unknown}");

    let store = tandra_core::Store::open(&e.home.path().join("data")).unwrap();
    let root = store.add_project("p", e.project.path().to_str().unwrap()).unwrap().path;
    let sub = e.project.path().join("src");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("CLAUDE.md"), "# Rules\n").unwrap();
    let hint = "To set up the folder of the project";

    let nested = text(&run_setup_in(&e, &sub, None, "en", "n\n"));
    assert!(nested.contains(&format!("Registered project: {root}\n")), "{nested}");
    for name in ["AGENTS.md", "CLAUDE.md"] {
        // The system may spell the current folder in its own way.
        let line =
            nested.lines().find(|l| l.starts_with("Instructions go to:") && l.ends_with(name));
        assert!(line.unwrap().contains("src"), "{nested}");
    }
    assert!(nested.contains(hint), "{nested}");
    let first = nested.find("Registered project:").unwrap();
    assert!(first < nested.find("[y/N]").unwrap(), "{nested}");
    let zh = text(&run_setup_in(&e, &sub, None, "zh-TW", "n\n"));
    assert!(zh.contains(&format!("登記的專案：{root}\n")) && zh.contains("指示檔寫入："), "{zh}");

    // Who names the folder means it, and in the root there is nothing to say.
    let named = text(&run_setup_in(&e, e.project.path(), Some(&sub), "en", "n\n"));
    assert!(named.contains("Registered project:") && !named.contains(hint), "{named}");
    let at_root = text(&run_setup_in(&e, e.project.path(), None, "en", "y\n"));
    assert!(at_root.contains("Registered project:") && !at_root.contains(hint), "{at_root}");
    // Without a change of the instructions, there is no place to compare.
    fs::remove_file(e.claude()).unwrap();
    let again = text(&run_setup_in(&e, e.project.path(), None, "en", "n\n"));
    assert!(again.contains(".claude.json") && !again.contains("Registered project:"), "{again}");
}

/// Claude Code keeps its settings in the home folder, next to the instructions.
#[test]
fn setup_does_not_call_the_settings_instructions() {
    let e = Env::new();
    let store = tandra_core::Store::open(&e.home.path().join("data")).unwrap();
    store.add_project("home", e.home.path().to_str().unwrap()).unwrap();
    let out = run_setup_in(&e, e.home.path(), None, "en", "n\n");
    let out = String::from_utf8(out.stdout).unwrap();
    let lines: Vec<_> = out.lines().filter(|l| l.starts_with("Instructions go to:")).collect();
    assert!(!lines.is_empty() && lines.iter().all(|l| l.ends_with(".md")), "{out}");
}

/// What was in the files must not be on a shared screen.
#[test]
fn the_command_shows_what_changes_but_no_old_text() {
    let e = Env::new();
    write(
        &e.claude(),
        r#"{"mcpServers":{"tandra":{"command":"old-DEMO1","env":{"K":"DEMO2"},"args":["--key","DEMO3"]}}}"#,
    );
    write(
        &e.codex(),
        "[mcp_servers.tandra]\ncommand = \"old-DEMO4\" # DEMO5\n\
         args = [\"--label\", \"DEMO6\"]\nenv = { K = \"\"\"a\nDEMO7\"\"\" }\n",
    );
    write(&e.antigravity(), r#"{"mcpServers":{}}"#);
    fs::write(
        e.project.path().join("AGENTS.md"),
        "<!-- tandra:start -->\nDEMO8\n<!-- tandra:end -->\n",
    )
    .unwrap();
    fs::write(e.project.path().join("CLAUDE.md"), "first\nDEMO9   \n\n\n").unwrap();
    for lang in ["en", "zh-TW"] {
        let o = run_setup_in(&e, e.project.path(), None, lang, "n\n");
        assert!(o.status.success());
        let out = String::from_utf8(o.stdout).unwrap();
        let all = format!("{out}{}", String::from_utf8(o.stderr).unwrap());
        assert!(!all.contains("DEMO") && !all.contains("--label"), "{all}");
        for shown in ["tandra-mcp", "mcp__tandra__*", "default_tools_approval_mode", "add_handoff"]
        {
            assert!(out.contains(shown), "{shown}: {out}");
        }
        if lang == "en" {
            for shown in [
                "the old one is hidden",
                "Removes the 2 old arguments",
                "Removes a comment",
                "Replaces the instructions of Tandra",
                "Adds the instructions of Tandra at the end",
                "Removes the spaces and empty lines at the end",
            ] {
                assert!(out.contains(shown), "{shown}: {out}");
            }
        }
    }
}

#[test]
fn what_is_set_by_the_user_is_not_shown_as_a_change() {
    let e = Env::new();
    write(
        &e.codex(),
        "[mcp_servers.tandra]\nargs = []\ndefault_tools_approval_mode = \"prompt\"\n",
    );
    let out = String::from_utf8(run_setup(&e, "n\n").stdout).unwrap();
    assert!(!out.contains("default_tools_approval_mode"), "{out}");
    assert!(!out.contains("arguments") && !out.contains("is hidden"), "{out}");
}

/// Nothing is written that the summary does not tell.
#[test]
fn an_unknown_change_is_not_described() {
    let change = |name: &str, before: &str, after: &str| Change {
        path: PathBuf::from(name),
        before: Some(before.into()),
        after: after.into(),
    };
    for c in [
        change("a.json", r#"{"a":1}"#, r#"{"a":2}"#),
        change("a.toml", "a = 1\n", "a = 2\n"),
        change("a.toml", "", "[mcp_servers.tandra]\ncommand = \"c\"\nmore = 1\n"),
        change("a.md", "a", "b"),
    ] {
        assert!(steps(&c).is_err(), "{c:?}");
    }
    let e = Env::new();
    // Another file than this one names the servers, so the entry stays.
    write(&claude_rules(&e), r#"{"mcpServers":{"tandra":{"command":"x"}}}"#);
    for c in e.plan() {
        assert!(!steps(&c).unwrap().is_empty(), "{c:?}");
    }
}

#[test]
fn a_failure_names_the_backup_of_each_file() {
    let e = Env::new();
    let file = |name: &str| e.home.path().join(name);
    fs::write(file("old"), "1").unwrap();
    fs::write(file("old.tandra-bak"), "0").unwrap();
    let change = |path: PathBuf, before: Option<&str>| Change {
        path,
        before: before.map(Into::into),
        after: "2".into(),
    };
    // A folder must be where a file is, so writing fails.
    let changes = [
        change(file("old"), Some("1")),
        change(file("new"), None),
        change(file("old").join("x"), None),
        change(file("later"), None),
    ];
    let (outcomes, result) = apply_each(&changes);
    assert!(matches!(result, Err(SetupError::Partial { .. })));
    assert_eq!(
        outcomes,
        [
            Outcome::Written { backup: Some(file("old.tandra-bak.2")) },
            Outcome::Written { backup: None },
            Outcome::NotCreated { left: false },
            Outcome::NotTried,
        ]
    );
    assert!(!file("later").exists());
}

#[test]
fn nothing_was_tried_if_a_file_changed_after_the_preview() {
    let e = Env::new();
    let path = e.home.path().join("a");
    fs::write(&path, "1").unwrap();
    let change = Change { path, before: Some("0".into()), after: "2".into() };
    let (outcomes, result) = apply_each(&[change]);
    assert_eq!(outcomes, [Outcome::NotTried]);
    assert!(matches!(result, Err(SetupError::ChangedSincePreview { .. })));
}

/// The command itself, with a file that can be read but not replaced.
#[cfg(windows)]
#[test]
fn the_command_lists_the_backups_when_it_fails() {
    use std::os::windows::fs::OpenOptionsExt;
    let e = Env::new();
    write(&e.claude(), "{}");
    write(&e.codex(), "");
    // Others may read it, but neither write nor delete it.
    let _open = fs::OpenOptions::new().read(true).share_mode(1).open(e.codex()).unwrap();
    let o = run_setup(&e, "y\n");
    assert_eq!(o.status.code(), Some(1));
    let err = String::from_utf8(o.stderr).unwrap();
    let bak = |path: PathBuf| format!("{}.tandra-bak", path.display());
    for shown in [bak(e.claude()), bak(e.codex()), e.antigravity().display().to_string()] {
        assert!(err.contains(&shown), "{shown}: {err}");
    }
    assert!(err.contains("Not tried") && err.contains("Compare"), "{err}");
    assert!(!e.antigravity().exists());
}
