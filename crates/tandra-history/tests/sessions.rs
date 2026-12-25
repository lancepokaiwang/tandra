//! Made-up records in temporary folders, never the ones of the user.

use std::fs::{self, File};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use rusqlite::Connection;
use tandra_history::{Homes, Running, Session, State, Tool, Watch};
use tempfile::TempDir;

struct Setup {
    dir: TempDir,
    homes: Homes,
    watch: Watch,
}

impl Setup {
    fn new() -> Self {
        let dir = TempDir::new().unwrap();
        let folder = |name: &str| dir.path().join(name);
        let homes =
            Homes { claude: folder("claude"), codex: folder("codex"), gemini: folder("gemini") };
        Self { dir, homes, watch: Watch::default() }
    }

    fn write(&self, path: &str, text: &str) -> PathBuf {
        let path = self.dir.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    fn sessions(&mut self, claude: &[Running]) -> Vec<(Tool, String, i64, State)> {
        let projects = [(1, PathBuf::from("/work/web")), (2, PathBuf::from("/work/web/inner"))];
        let found = self.watch.sessions(&self.homes, &projects, claude);
        found.into_iter().map(|s: Session| (s.tool, s.id, s.project_id, s.state)).collect()
    }
}

fn meta(id: &str, folder: &str, source: &str) -> String {
    format!(
        r#"{{"type":"session_meta","payload":{{"id":"{id}","cwd":"{folder}","source":{source}}}}}"#
    ) + "\n"
}

fn event(kind: &str) -> String {
    format!(r#"{{"type":"event_msg","payload":{{"type":"{kind}"}}}}"#) + "\n"
}

fn age(path: &PathBuf, hours: u64) {
    let then = SystemTime::now() - Duration::from_secs(hours * 3600);
    File::options().write(true).open(path).unwrap().set_modified(then).unwrap();
}

#[test]
fn codex_is_busy_between_the_start_and_the_end_of_a_turn() {
    let mut setup = Setup::new();
    let start = meta("a", "/work/web", "\"vscode\"");
    setup.write("codex/sessions/rollout-a.jsonl", &start);
    // Opened, but nothing was asked yet.
    assert_eq!(setup.sessions(&[]), []);
    let mut text = start + &event("task_started");
    setup.write("codex/sessions/rollout-a.jsonl", &text);
    assert_eq!(setup.sessions(&[]), [(Tool::Codex, "a".into(), 1, State::Busy)]);
    // What a message says is no event, and half a line has to wait.
    text += r#"{"type":"event_msg","payload":{"type":"x","text":"\"type\":\"task_complete\""}}"#;
    text += "\n";
    let end = event("task_complete");
    setup.write("codex/sessions/rollout-a.jsonl", &format!("{text}{}", &end[..40]));
    assert_eq!(setup.sessions(&[])[0].3, State::Busy);
    text += &end;
    setup.write("codex/sessions/rollout-a.jsonl", &text);
    assert_eq!(setup.sessions(&[])[0].3, State::Idle);
    text += &(event("task_started") + &event("turn_aborted"));
    setup.write("codex/sessions/rollout-a.jsonl", &text);
    assert_eq!(setup.sessions(&[])[0].3, State::Idle);
}

#[test]
fn helpers_old_records_and_other_folders_are_left_out() {
    let mut setup = Setup::new();
    let busy = event("task_started");
    let helper = meta("b", "/work/web", r#"{"subagent":{"other":"review"}}"#) + &busy;
    setup.write("codex/sessions/rollout-b.jsonl", &helper);
    setup.write("codex/sessions/rollout-c.jsonl", &(meta("c", "/else", "\"cli\"") + &busy));
    let text = meta("d", "/work/web", "\"cli\"") + &busy;
    let old = setup.write("codex/sessions/rollout-d.jsonl", &text);
    age(&old, 3);
    assert_eq!(setup.sessions(&[]), []);
}

#[test]
fn claude_says_itself_what_it_does() {
    let mut setup = Setup::new();
    let one = |id: &str, folder: &str, state, since| Running {
        id: id.into(),
        folder: folder.into(),
        state,
        since,
    };
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis();
    let (now, old) = (now as i64, now as i64 - 3 * 3_600_000);
    let claude = [
        one("a", "/work/web/inner/src", State::Waiting, old),
        one("b", "/work/web", State::Idle, now),
        one("c", "/work/web", State::Idle, old),
        one("d", "/work/web", State::Busy, old),
        one("e", "/else", State::Busy, now),
    ];
    // What waits stays, however long, but what has ended does not.
    assert_eq!(
        setup.sessions(&claude),
        [
            (Tool::Claude, "a".into(), 2, State::Waiting),
            (Tool::Claude, "d".into(), 1, State::Busy),
            (Tool::Claude, "b".into(), 1, State::Idle),
        ]
    );
}

#[test]
fn claude_tells_since_when() {
    let setup = Setup::new();
    let before = Watch::claude_since(&setup.homes);
    setup.write("claude/sessions/12.json", r#"{"sessionId":"a","statusUpdatedAt":5}"#);
    setup.write("claude/sessions/12.secret.key", "not to be read");
    let since = Watch::claude_since(&setup.homes);
    assert_ne!(before, since);
    assert_eq!(since.get("a"), Some(&5));
    assert_eq!(since.len(), 1);
}

#[test]
fn antigravity_is_known_by_its_last_steps() {
    let mut setup = Setup::new();
    let home = setup.dir.path().join("gemini/antigravity");
    fs::create_dir_all(home.join("conversations")).unwrap();
    let db = Connection::open(home.join("conversation_summaries.db")).unwrap();
    db.execute_batch(
        r#"CREATE TABLE conversation_summaries (conversation_id, workspace_uris, nesting_depth);
           INSERT INTO conversation_summaries VALUES ('a', '["file:///work/web"]', 0);
           INSERT INTO conversation_summaries VALUES ('b', '["file:///work/web"]', 1)"#,
    )
    .unwrap();
    // The type and the status of each step.
    let mut state = |steps: &[(i64, i64)]| {
        for id in ["a", "b"] {
            let file = home.join(format!("conversations/{id}.db"));
            let _ = fs::remove_file(&file);
            let db = Connection::open(file).unwrap();
            db.execute_batch("CREATE TABLE steps (idx, step_type, status)").unwrap();
            for (i, (kind, status)) in steps.iter().enumerate() {
                db.execute("INSERT INTO steps VALUES (?1, ?2, ?3)", (i as i64, kind, status))
                    .unwrap();
            }
        }
        let found = setup.sessions(&[]);
        assert!(found.len() < 2, "{found:?}");
        found.first().map(|(.., state)| *state)
    };
    assert_eq!(state(&[]), None);
    assert_eq!(state(&[(14, 3)]), Some(State::Busy));
    assert_eq!(state(&[(14, 3), (15, 8)]), Some(State::Busy));
    assert_eq!(state(&[(14, 3), (15, 3), (132, 9)]), Some(State::Waiting));
    // Two tools at once, and only the first one waits.
    assert_eq!(state(&[(15, 3), (132, 9), (132, 1)]), Some(State::Waiting));
    assert_eq!(state(&[(15, 3), (132, 3)]), Some(State::Busy));
    assert_eq!(state(&[(14, 3), (15, 3), (132, 3), (15, 3)]), Some(State::Idle));
    assert_eq!(state(&[(14, 3), (15, 3), (132, 6)]), Some(State::Idle));
}

#[cfg(windows)]
#[test]
fn codex_is_not_busy_once_its_program_is_gone() {
    let mut setup = Setup::new();
    let text = meta("a", "/work/web", "\"cli\"") + &event("task_started");
    setup.write("codex/sessions/rollout-a.jsonl", &text);
    let lock = setup.write("codex/thread-writer-locks/a.lock", "");
    let held = File::options().write(true).open(&lock).unwrap();
    held.lock().unwrap();
    assert_eq!(setup.sessions(&[])[0].3, State::Busy);
    drop(held);
    assert_eq!(setup.sessions(&[])[0].3, State::Idle);
    fs::remove_file(lock).unwrap();
    assert_eq!(setup.sessions(&[])[0].3, State::Idle);
}

#[test]
fn a_codex_that_knows_no_locks_is_busy_as_long_as_it_writes() {
    let mut setup = Setup::new();
    let text = meta("a", "/work/web", "\"cli\"") + &event("task_started");
    let file = setup.write("codex/sessions/rollout-a.jsonl", &text);
    // Another version has made this folder.
    setup.write("codex/thread-writer-locks/b.lock", "");
    assert_eq!(setup.sessions(&[])[0].3, State::Busy);
    let before = SystemTime::now() - Duration::from_secs(11 * 60);
    File::options().write(true).open(file).unwrap().set_modified(before).unwrap();
    assert_eq!(setup.sessions(&[])[0].3, State::Idle);
}

#[test]
fn antigravity_is_as_new_as_the_log_beside_its_record() {
    let mut setup = Setup::new();
    let home = setup.dir.path().join("gemini/antigravity");
    fs::create_dir_all(home.join("conversations")).unwrap();
    let db = Connection::open(home.join("conversation_summaries.db")).unwrap();
    db.execute_batch(
        r#"CREATE TABLE conversation_summaries (conversation_id, workspace_uris, nesting_depth);
           INSERT INTO conversation_summaries VALUES ('a', '["file:///work/web"]', 0)"#,
    )
    .unwrap();
    let file = home.join("conversations/a.db");
    let db = Connection::open(&file).unwrap();
    db.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE steps (idx, step_type, status)")
        .unwrap();
    db.execute("INSERT INTO steps VALUES (0, 15, 3)", ()).unwrap();
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60);
    File::options().write(true).open(&file).unwrap().set_modified(old).unwrap();
    let found = setup.sessions(&[]);
    assert_eq!(found.first().map(|(.., state)| *state), Some(State::Idle));
}

#[test]
fn codex_waits_only_if_the_user_decides() {
    let context = |reviewer: &str| {
        format!(
            r#"{{"type":"turn_context","payload":{{"approval_policy":"on-request","approvals_reviewer":"{reviewer}"}}}}"#
        ) + "\n"
    };
    let call = r#"{"type":"response_item","payload":{"type":"function_call","call_id":"c","arguments":"{\"cmd\":\"x\",\"sandbox_permissions\":\"require_escalated\"}"}}"#;
    let script = r#"{"type":"response_item","payload":{"type":"custom_tool_call","call_id":"c","input":"run({cmd: 'x', sandbox_permissions: 'require_escalated'})"}}"#;
    let said = r#"{"type":"response_item","payload":{"type":"function_call","call_id":"c","arguments":"{\"cmd\":\"grep require_escalated\"}"}}"#;
    let result = r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"c","output":"ok"}}"#;
    let state = |reviewer: &str, lines: &[&str]| {
        let mut setup = Setup::new();
        let start = meta("a", "/work/web", "\"cli\"") + &event("task_started") + &context(reviewer);
        let file =
            setup.write("codex/sessions/rollout-a.jsonl", &(start + &lines.join("\n") + "\n"));
        let before = SystemTime::now() - Duration::from_secs(5);
        File::options().write(true).open(file).unwrap().set_modified(before).unwrap();
        setup.sessions(&[])[0].3
    };
    assert_eq!(state("user", &[call]), State::Waiting);
    assert_eq!(state("user", &[script]), State::Waiting);
    assert_eq!(state("user", &[said]), State::Busy);
    assert_eq!(state("user", &[call, result]), State::Busy);
    let talks = result.replace("ok", "see require_escalated");
    assert_eq!(state("user", &[call, &talks]), State::Busy);
    assert_eq!(state("auto_review", &[call]), State::Busy);
}
