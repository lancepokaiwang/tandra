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

    // One program can delete a conversation that the other one still lists.
    let files = setup.dir.path().join("gemini/antigravity-cli/conversations");
    fs::create_dir_all(&files).unwrap();
    fs::write(files.join("app.db"), "").unwrap();
    assert_eq!(titles(&setup.list(Tool::Antigravity)), [Some("Asked in the app")]);
}

#[test]
fn a_project_reached_through_a_link_has_its_conversations() {
    let setup = Setup::new();
    let project = setup.project();
    fs::create_dir_all(&project).unwrap();
    // Tools record the folder that the link leads to.
    let real = fs::canonicalize(&project).unwrap().to_string_lossy().replace(r"\\?\", "");
    setup.claude("a", Path::new(&real), &[USER]);
    let link = setup.dir.path().join("link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&project, &link).unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .args([&link, &project])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(setup.history.list(Tool::Claude, &link).unwrap().len(), 1);
}

#[test]
fn a_claude_conversation_that_moved_belongs_to_the_new_folder() {
    let setup = Setup::new();
    let (old, new) = (setup.dir.path().join("old"), setup.project());
    let path = |p: &Path| serde_json::to_string(&p.to_string_lossy()).unwrap();
    let before = USER.replace("$CWD", &path(&old));
    let after = format!(r#"{{"type":"assistant","message":{{}},"cwd":{}}}"#, path(&new));
    setup.claude("continued", &new, &[&before, &after]);
    setup.claude("just-moved", &new, &[&before]);
    assert_eq!(setup.list(Tool::Claude).len(), 2);
    assert_eq!(setup.history.list(Tool::Claude, &old).unwrap(), []);
}

#[test]
fn claude_conversations_without_a_title_are_still_listed() {
    let setup = Setup::new();
    let command = r#"{"type":"user","cwd":$CWD,"message":{"content":"<command-name>/review</command-name>"}}"#;
    let html = r#"{"type":"user","cwd":$CWD,"message":{"content":"<div> is not centered"}}"#;
    let answer = r#"{"type":"assistant","cwd":$CWD,"message":{"role":"assistant"}}"#;
    setup.claude("command", &setup.project(), &[command, answer]);
    assert_eq!(titles(&setup.list(Tool::Claude)), [None]);
    setup.claude("command", &setup.project(), &[html, answer]);
    assert_eq!(titles(&setup.list(Tool::Claude)), [Some("<div> is not centered")]);
}

#[test]
fn reading_a_database_leaves_no_files_behind() {
    let setup = Setup::new();
    let db = codex(&setup, "state_5.sqlite");
    db.pragma_update(None, "journal_mode", "wal").unwrap();
    let project = setup.project().to_string_lossy().into_owned();
    let add = "INSERT INTO threads VALUES (?, ?, 'n', 'p', 'cli', 'user', 0, 1)";
    db.execute(add, params!["a", project]).unwrap();
    // In use, with the row only in the log.
    assert_eq!(setup.list(Tool::Codex).len(), 1);
    db.close().unwrap();
    let files = || fs::read_dir(setup.dir.path().join("codex")).unwrap().count();
    assert_eq!(files(), 1);
    assert_eq!(setup.list(Tool::Codex).len(), 1);
    assert_eq!(files(), 1);
}

#[test]
fn the_files_of_a_claude_conversation_are_its_own_only() {
    let setup = Setup::new();
    let project = setup.project();
    let file = setup.claude("a", &project, &[USER]);
    let folder = file.with_extension("");
    fs::create_dir_all(folder.join("subagents")).unwrap();
    let edits = setup.dir.path().join("claude/file-history/a");
    fs::create_dir_all(&edits).unwrap();
    fs::create_dir_all(edits.with_file_name("ab")).unwrap();
    let other = setup.claude("ab", &project, &[USER]);
    let elsewhere = setup.claude("b", &setup.dir.path().join("other"), &[USER]);
    // The transcript comes last: without it, the conversation is gone.
    assert_eq!(setup.history.claude_files(&project, "a"), [folder, edits.clone(), file]);
    assert_eq!(setup.history.claude_files(&project, "ab"), [edits.with_file_name("ab"), other]);
    // Not in this project, or not a conversation.
    assert!(elsewhere.exists());
    for id in ["b", "", "..", "../a", "missing"] {
        assert!(setup.history.claude_files(&project, id).is_empty(), "{id}");
    }
}

#[test]
fn a_transcript_leaves_out_what_the_user_went_back_from() {
    let setup = Setup::new();
    let project = setup.project();
    let line = |id: &str, parent: &str, kind: &str, content: &str| {
        format!(
            r#"{{"type":"{kind}","uuid":"{id}","parentUuid":{parent},"message":{{"content":{content}}}}}"#
        )
    };
    let result = r#"[{"type":"tool_result","tool_use_id":"c","content":"ok"}]"#;
    let lines = [
        line("1", "null", "user", r#""hi""#),
        line("2", "\"1\"", "assistant", r#""old""#),
        line("3", "\"1\"", "assistant", r#""new""#),
        line("4", "\"3\"", "user", result),
        // Ran side by side with the last one.
        line("5", "\"3\"", "user", result),
        r#"{"type":"system","uuid":"6","parentUuid":null,"logicalParentUuid":"5"}"#.into(),
        line("7", "\"6\"", "user", r#""more""#),
    ];
    setup.claude("a", &project, &lines.each_ref().map(String::as_str));
    let said = setup.history.claude_transcript(&project, "a");
    let ids: Vec<_> = said.iter().filter_map(|line| line["uuid"].as_str()).collect();
    assert_eq!(ids, ["1", "3", "4", "5", "6", "7"]);
    assert!(setup.history.claude_transcript(&project, "b").is_empty());
}

#[test]
fn the_subagents_of_a_claude_conversation_are_found() {
    let setup = Setup::new();
    let project = setup.project();
    let folder = setup.claude("a", &project, &[USER]).with_extension("").join("subagents");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("agent-x.jsonl"), "").unwrap();
    let about = r#"{"description":"Look around","toolUseId":"t"}"#;
    fs::write(folder.join("agent-x.meta.json"), about).unwrap();
    // From an older version, which says nothing about it.
    std::thread::sleep(std::time::Duration::from_millis(30));
    fs::write(folder.join("agent-y.jsonl"), "").unwrap();
    let found = setup.history.claude_subagents(&project, "a");
    let found: Vec<_> = found
        .iter()
        .map(|s| (s.id.as_str(), s.description.as_deref(), s.tool.as_deref()))
        .collect();
    assert_eq!(found, [("x", Some("Look around"), Some("t")), ("y", None, None)]);
    assert!(setup.history.claude_subagents(&project, "missing").is_empty());
}

#[test]
fn a_conversation_knows_where_it_was() {
    let setup = Setup::new();
    let project = setup.project();
    let moved = r#"{"type":"user","cwd":"/else/where","message":{"content":"x"}}"#;
    setup.claude("a", &project, &[USER, moved]);
    let folders = setup.history.claude_folders(&project, "a");
    assert_eq!(folders, [project.to_string_lossy().as_ref(), "/else/where"]);
    assert!(setup.history.claude_folders(&project, "b").is_empty());
}
