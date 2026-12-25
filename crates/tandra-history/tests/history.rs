//! Made-up records in temporary folders, never the ones of the user.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use tandra_history::{Conversation, History, Homes, Origin, Tool};

struct Setup {
    dir: tempfile::TempDir,
    history: History,
}

impl Setup {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name);
        let homes = Homes { claude: at("claude"), codex: at("codex"), gemini: at("gemini") };
        Self { history: History::new(homes), dir }
    }

    fn project(&self) -> PathBuf {
        self.dir.path().join("My web")
    }

    fn list(&self, tool: Tool) -> Vec<Conversation> {
        self.history.list(tool, &self.project()).unwrap()
    }

    /// Writes a Claude Code transcript that was started in `cwd`.
    fn claude(&self, id: &str, cwd: &Path, lines: &[&str]) -> PathBuf {
        let name = cwd.to_string_lossy().replace(|c: char| !c.is_ascii_alphanumeric(), "-");
        let folder = self.dir.path().join("claude/projects").join(name);
        fs::create_dir_all(&folder).unwrap();
        let cwd = serde_json::to_string(&cwd.to_string_lossy()).unwrap();
        let file = folder.join(format!("{id}.jsonl"));
        fs::write(&file, lines.join("\n").replace("$CWD", &cwd)).unwrap();
        file
    }
}

fn titles(list: &[Conversation]) -> Vec<Option<&str>> {
    list.iter().map(|c| c.title.as_deref()).collect()
}

const USER: &str =
    r#"{"type":"user","cwd":$CWD,"entrypoint":"cli","message":{"content":"First\n question"}}"#;

#[test]
fn a_tool_that_was_never_used_has_no_conversations() {
    let setup = Setup::new();
    for tool in [Tool::Claude, Tool::Codex, Tool::Antigravity] {
        assert_eq!(setup.list(tool), []);
    }
}

#[test]
fn claude_titles_come_from_the_best_source() {
    let setup = Setup::new();
    let project = setup.project();
    let ai = r#"{"type":"ai-title","aiTitle":"From the AI"}"#;
    let custom = r#"{"type":"custom-title","customTitle":"Old name"}"#;
    let renamed = r#"{"type":"custom-title","customTitle":"New name"}"#;
    setup.claude("a", &project, &[USER]);
    assert_eq!(titles(&setup.list(Tool::Claude)), [Some("First question")]);
    // The file changes, so what was remembered about it no longer counts.
    setup.claude("a", &project, &[USER, ai]);
    assert_eq!(titles(&setup.list(Tool::Claude)), [Some("From the AI")]);
    setup.claude("a", &project, &[USER, custom, renamed, ai]);
    let list = setup.list(Tool::Claude);
    assert_eq!(titles(&list), [Some("New name")]);
    assert_eq!((list[0].id.as_str(), list[0].origin), ("a", Origin::Terminal));
    assert!(list[0].resumable && list[0].at > 1_600_000_000_000);
}

#[test]
fn claude_skips_what_the_user_did_not_write() {
    let setup = Setup::new();
    let lines = [
        r#"{"type":"queue-operation"}"#,
        "not json",
        r#"{"type":"user","isMeta":true,"cwd":$CWD,"entrypoint":"claude-vscode","message":{"content":"meta"}}"#,
        r#"{"type":"user","isSidechain":true,"cwd":$CWD,"message":{"content":"side"}}"#,
        r#"{"type":"user","cwd":$CWD,"message":{"content":"<command-name>/clear</command-name>"}}"#,
        r#"{"type":"user","cwd":$CWD,"message":{"content":[{"type":"text","text":"<ide_opened_file>x</ide_opened_file>"},{"type":"text","text":"Real"}]}}"#,
        r#"{"type":"user","cwd":$CWD,"message":{"content":"Later"}}"#,
    ];
    setup.claude("a", &setup.project(), &lines);
    // Nothing was said here.
    setup.claude("empty", &setup.project(), &lines[..3]);
    let list = setup.list(Tool::Claude);
    assert_eq!(titles(&list), [Some("Real")]);
    assert_eq!(list[0].origin, Origin::Vscode);
}

#[test]
fn claude_conversations_belong_to_the_folder_where_they_started() {
    let setup = Setup::new();
    let project = setup.project();
    setup.claude("here", &project, &[USER]);
    setup.claude("inside", &project.join("src"), &[USER]);
    // Both folders get names that start like the project's.
    setup.claude("other", &setup.dir.path().join("My web-old"), &[USER]);
    setup.claude("same-name", &setup.dir.path().join("My-web"), &[USER]);
    let mut ids: Vec<_> = setup.list(Tool::Claude).into_iter().map(|c| c.id).collect();
    ids.sort();
    assert_eq!(ids, ["here", "inside"]);
}

fn codex(setup: &Setup, file: &str) -> Connection {
    fs::create_dir_all(setup.dir.path().join("codex")).unwrap();
    let db = Connection::open(setup.dir.path().join("codex").join(file)).unwrap();
    db.execute_batch(
        "CREATE TABLE threads (id TEXT, cwd TEXT, name TEXT, preview TEXT, source TEXT,
         thread_source TEXT, archived INTEGER, updated_at_ms INTEGER)",
    )
    .unwrap();
    db
}

#[test]
fn codex_lists_the_threads_of_the_user() {
    let setup = Setup::new();
    // An older version left its database behind.
    codex(&setup, "state_9.sqlite");
    let db = codex(&setup, "state_10.sqlite");
    let project = setup.project().to_string_lossy().into_owned();
    let long = if cfg!(windows) { format!(r"\\?\{project}") } else { project.clone() };
    let rows = [
        ("named", &long, Some("Name"), "cli", Some("user"), 0, 3000),
        ("plain", &project, None, "vscode", Some("agent_created_thread"), 0, 4000),
        ("old", &project, Some(""), "cli", None, 0, 1000),
        ("sub", &project, None, "{}", Some("subagent"), 0, 5000),
        ("review", &project, None, "{}", Some("guardian_review"), 0, 5000),
        ("archived", &project, None, "cli", Some("user"), 1, 5000),
        ("elsewhere", &"/elsewhere".to_owned(), None, "cli", Some("user"), 0, 5000),
    ];
    for (id, cwd, name, source, thread_source, archived, at) in rows {
        let values = params![id, cwd, name, "Preview", source, thread_source, archived, at];
        db.execute("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)", values).unwrap();
    }
    let list = setup.list(Tool::Codex);
    let found: Vec<_> =
        list.iter().map(|c| (c.id.as_str(), c.title.as_deref().unwrap(), c.origin, c.at)).collect();
    let expected = [
        ("plain", "Preview", Origin::AppOrEditor, 4000),
        ("named", "Name", Origin::Terminal, 3000),
        ("old", "Preview", Origin::Terminal, 1000),
    ];
    assert_eq!(found, expected);
}

#[test]
fn a_format_that_changed_is_an_error_for_that_tool_only() {
    let setup = Setup::new();
    let db = codex(&setup, "state_5.sqlite");
    db.execute_batch("ALTER TABLE threads RENAME TO something_else").unwrap();
    setup.claude("a", &setup.project(), &[USER]);
    assert!(setup.history.list(Tool::Codex, &setup.project()).is_err());
    assert_eq!(setup.list(Tool::Claude).len(), 1);
}

#[test]
fn antigravity_lists_its_app_and_its_command_line_once() {
    let setup = Setup::new();
    let path = setup.project().to_string_lossy().replace('\\', "/");
    let encoded = path.replace(':', "%3A").replace(' ', "%20");
    let uri = format!("file://{}{encoded}", if encoded.starts_with('/') { "" } else { "/" });
    let here = serde_json::to_string(&[uri]).unwrap();
    let app = (
        "app",
        "",
        "Asked in the app",
        &here,
        0,
        "/x/antigravity",
        "2026-01-02 00:00:01.1234567+00:00",
    );
    let cli = ("cli", "Title", "p", &here, 0, "/x/antigravity-cli", "2026-01-02 02:00:00+01:00");
    let nested = ("nested", "", "p", &here, 1, "/x/antigravity", "2026-01-03 00:00:00+00:00");
    let elsewhere = r#"["file:///elsewhere"]"#.to_owned();
    let other = ("other", "", "p", &elsewhere, 0, "/x/antigravity", "2026-01-03 00:00:00+00:00");
    for (folder, rows) in
        [("antigravity", vec![app, nested, other]), ("antigravity-cli", vec![app, cli])]
    {
        let folder = setup.dir.path().join("gemini").join(folder);
        fs::create_dir_all(&folder).unwrap();
        let db = Connection::open(folder.join("conversation_summaries.db")).unwrap();
        db.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT,
             workspace_uris TEXT, nesting_depth INTEGER, app_data_dir TEXT,
             last_modified_time datetime)",
        )
        .unwrap();
        for r in rows {
            let values = params![r.0, r.1, r.2, r.3, r.4, r.5, r.6];
            db.execute("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)", values)
                .unwrap();
        }
    }
    let list = setup.list(Tool::Antigravity);
    assert_eq!(titles(&list), [Some("Title"), Some("Asked in the app")]);
    assert_eq!((list[0].origin, list[0].resumable), (Origin::Terminal, true));
    assert_eq!((list[1].origin, list[1].resumable), (Origin::Desktop, false));
    assert_eq!((list[0].at, list[1].at), (1_767_315_600_000, 1_767_312_001_000));
}
