use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use tandra_cli::setup::{apply, plan_setup, preview};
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

    fn plan(&self) -> Vec<tandra_cli::setup::Change> {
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
    assert_eq!(e.plan().len(), 4);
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

/// Runs the real command from a folder that also holds a stand-in server
/// binary, with the home folder pointed at a temp folder.
fn run_setup(e: &Env, answer: &str) -> Output {
    let bin = tempfile::tempdir().unwrap();
    let suffix = std::env::consts::EXE_SUFFIX;
    let exe = bin.path().join(format!("tandra{suffix}"));
    fs::copy(env!("CARGO_BIN_EXE_tandra"), &exe).unwrap();
    fs::write(bin.path().join(format!("tandra-mcp{suffix}")), "").unwrap();
    let mut child = Command::new(exe)
        .arg("setup")
        .arg(e.project.path())
        .env("HOME", e.home.path())
        .env("USERPROFILE", e.home.path())
        .env("TANDRA_DATA_DIR", e.home.path().join("data"))
        .env("TANDRA_LANG", "en")
        .env_remove("CLAUDE_CONFIG_DIR")
        .env("CODEX_HOME", "elsewhere")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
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
    assert!(String::from_utf8(o.stderr).unwrap().contains("CODEX_HOME"));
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
