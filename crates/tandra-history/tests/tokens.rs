//! Made-up records in temporary folders, never the ones of the user.

use std::fs;
use std::path::PathBuf;

use rusqlite::{Connection, params};
use tandra_history::{Homes, Ledger, Spent, Tokens, Tool};

struct Setup {
    dir: tempfile::TempDir,
    homes: Homes,
    ledger: Ledger,
}

impl Setup {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name);
        let homes = Homes { claude: at("claude"), codex: at("codex"), gemini: at("gemini") };
        Self { ledger: Ledger::open(&at("tokens.db")).unwrap(), homes, dir }
    }

    fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.dir.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    fn spent(&mut self) -> Vec<Spent> {
        self.ledger.update(&self.homes).unwrap();
        self.ledger.spent(&[(1, "/work/web".into()), (2, "/work/web/inner".into())]).unwrap()
    }
}

/// An answer from Claude: id, day in December, model, five numbers.
fn answer(id: &str, model: &str, [i, short, long, read, out]: [i64; 5]) -> String {
    let written = short + long;
    format!(
        r#"{{"type":"assistant","timestamp":"2026-12-15T10:00:00.000Z","cwd":"/work/web/src","message":{{"id":"{id}","model":"{model}","usage":{{"input_tokens":{i},"cache_creation_input_tokens":{written},"cache_read_input_tokens":{read},"output_tokens":{out},"cache_creation":{{"ephemeral_5m_input_tokens":{short},"ephemeral_1h_input_tokens":{long}}},"speed":"standard"}}}}}}"#
    ) + "\n"
}

/// Input with and without cache, output; and the sums up to here.
fn count(ordinal: i64, [input, cached, output]: [i64; 3], total: i64) -> String {
    format!(
        r#"{{"type":"event_msg","ordinal":{ordinal},"timestamp":"2026-11-15T10:00:00.000Z","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{total},"cached_input_tokens":0,"output_tokens":0}},"last_token_usage":{{"input_tokens":{input},"cached_input_tokens":{cached},"cache_write_input_tokens":0,"output_tokens":{output}}}}}}}}}"#
    ) + "\n"
}

fn meta(cwd: &str, start: i64) -> String {
    format!(
        r#"{{"type":"session_meta","payload":{{"cwd":"{cwd}","subagent_history_start_ordinal":{start}}}}}
{{"type":"turn_context","payload":{{"model":"gpt-6.3-astra"}}}}
"#
    )
}

#[test]
fn claude_answers_count_once() {
    let mut setup = Setup::new();
    let a = answer("a", "claude-opus-5-6", [1, 2, 3, 4, 5]);
    let error = answer("e", "<synthetic>", [9; 5]);
    // What a tool printed is no answer.
    let user = a.replace("assistant", "user").replace("\"a\"", "\"u\"");
    let first = setup.write("claude/projects/p/one.jsonl", &format!("{a}{a}{error}{user}"));
    let old = fs::File::options().append(true).open(first).unwrap();
    old.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(60)).unwrap();
    // Goes on with the first one in a new file.
    let b = answer("b", "claude-opus-5-6", [10, 20, 30, 40, 50]);
    setup.write("claude/projects/p/two.jsonl", &format!("{a}{b}"));
    let sub = answer("c", "claude-opus-5-6", [100, 0, 0, 0, 0]);
    setup.write("claude/projects/p/one/subagents/agent-1.jsonl", &sub);
    let tokens = Tokens { input: 111, cached: 44, write_short: 22, write_long: 33, output: 55 };
    let all = Spent {
        tool: Tool::Claude,
        project_id: Some(1),
        month: "2026-12".into(),
        model: "claude-opus-5-6".into(),
        long: false,
        fast: false,
        tokens,
    };
    assert_eq!(setup.spent(), std::slice::from_ref(&all));
    // Nothing has changed, or the tool has cleaned up.
    assert_eq!(setup.spent(), std::slice::from_ref(&all));
    fs::remove_dir_all(setup.dir.path().join("claude")).unwrap();
    assert_eq!(setup.spent(), [all]);
}

#[test]
fn a_file_that_grows_is_read_again() {
    let mut setup = Setup::new();
    let a = answer("a", "claude-opus-5-6", [1, 0, 0, 0, 0]);
    setup.write("claude/projects/p/one.jsonl", &a);
    assert_eq!(setup.spent()[0].tokens.input, 1);
    let b = answer("b", "claude-opus-5-6", [2, 0, 0, 0, 0]);
    // The last line may be written only in part.
    setup.write("claude/projects/p/one.jsonl", &format!("{a}{b}{}", &b[..50]));
    assert_eq!(setup.spent()[0].tokens.input, 3);
}

#[test]
fn long_prompts_are_apart() {
    let mut setup = Setup::new();
    let short = answer("a", "claude-haiku-5-5", [1, 0, 0, 99_999, 0]);
    let long = answer("b", "claude-haiku-5-5", [2, 0, 0, 99_999, 0]);
    setup.write("claude/projects/p/one.jsonl", &(short + &long));
    let spent = setup.spent();
    let found: Vec<_> = spent.iter().map(|s| (s.long, s.tokens.input)).collect();
    assert_eq!(found, [(false, 1), (true, 2)]);
}

#[test]
fn codex_repeats_and_copies_do_not_count() {
    let mut setup = Setup::new();
    let text = meta("/work/web/inner", 5)
        + &count(3, [1000, 0, 0], 1000)
        + &count(6, [100, 60, 7], 1100)
        + &count(7, [100, 60, 7], 1100)
        + &count(8, [50, 0, 3], 1150);
    setup.write("codex/sessions/2026/11/15/rollout-x.jsonl", &text);
    let outside = meta("/elsewhere", 0) + &count(1, [5, 0, 0], 5);
    setup.write("codex/archived_sessions/rollout-y.jsonl", &outside);
    let spent = setup.spent();
    let found: Vec<_> = spent.iter().map(|s| (s.project_id, s.tokens)).collect();
    let elsewhere = Tokens { input: 5, ..Tokens::default() };
    let inner = Tokens { input: 90, cached: 60, output: 10, ..Tokens::default() };
    assert_eq!(found, [(None, elsewhere), (Some(2), inner)]);
    assert_eq!((spent[1].month.as_str(), spent[1].model.as_str()), ("2026-11", "gpt-6.3-astra"));
}

#[test]
fn codex_files_that_get_packed_count_once() {
    let mut setup = Setup::new();
    let text = meta("/work/web", 0) + &count(1, [5, 0, 0], 5);
    let file = setup.write("codex/sessions/2026/11/15/rollout-x.jsonl", &text);
    let before = setup.spent();
    fs::remove_file(file).unwrap();
    let packed = ruzstd::encoding::compress_to_vec(
        text.as_bytes(),
        ruzstd::encoding::CompressionLevel::Fastest,
    );
    let to = setup.dir.path().join("codex/archived_sessions");
    fs::create_dir_all(&to).unwrap();
    fs::write(to.join("rollout-x.jsonl.zst"), packed).unwrap();
    assert_eq!(setup.spent(), before);
    // It can also be the first time that it is read.
    setup.ledger = Ledger::open(&setup.dir.path().join("other.db")).unwrap();
    assert_eq!(setup.spent(), before);
}

/// A message of Protocol Buffers: numbers below 128 and parts.
fn message(fields: &[(u8, &[u8])], numbers: &[(u8, u16)]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let key = |number: u8, kind: u8| match number {
        0..16 => vec![number << 3 | kind],
        _ => vec![(number & 15) << 3 | kind | 128, number >> 4],
    };
    for (number, value) in numbers {
        bytes.extend(key(*number, 0));
        bytes.extend([(value & 127) as u8 | 128, (value >> 7) as u8]);
    }
    for (number, part) in fields {
        bytes.extend(key(*number, 2));
        bytes.push(u8::try_from(part.len()).unwrap());
        bytes.extend(*part);
    }
    bytes
}

/// A conversation with one answer and one checkpoint, on 2026-12-15.
fn antigravity(setup: &Setup, output: u16) {
    let home = setup.dir.path().join("gemini/antigravity-cli");
    fs::create_dir_all(home.join("conversations")).unwrap();
    let db = Connection::open(home.join("conversation_summaries.db")).unwrap();
    db.execute_batch(
        r#"CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id, workspace_uris);
           INSERT INTO conversation_summaries VALUES ('a', '["file:///work/web"]')"#,
    )
    .unwrap();
    let file = home.join("conversations/a.db");
    let _ = fs::remove_file(&file);
    let db = Connection::open(file).unwrap();
    db.execute_batch(
        "CREATE TABLE steps (idx, status, metadata); CREATE TABLE gen_metadata (idx, data)",
    )
    .unwrap();
    let usage = message(&[], &[(2, 300), (3, output), (5, 9000), (9, 30), (10, 10)]);
    let answer = message(&[(4, &usage), (19, b"gemini-4-neon")], &[]);
    db.execute("INSERT INTO gen_metadata VALUES (0, ?1)", [message(&[(1, &answer)], &[])]).unwrap();
    // 1797321600 seconds since 1970.
    let time = [0x08, 0x80, 0xE7, 0x83, 0xD9, 0x06];
    let checkpoint = message(&[], &[(2, 5), (3, 1), (9, 1)]);
    for (i, usage) in [(0, &usage), (1, &checkpoint)] {
        let step = message(&[(1, &time), (9, usage)], &[]);
        db.execute("INSERT INTO steps VALUES (?1, 3, ?2)", params![i, step]).unwrap();
    }
}

#[test]
fn antigravity_answers_count_with_their_model() {
    let mut setup = Setup::new();
    antigravity(&setup, 40);
    let spent = setup.spent();
    let found: Vec<_> = spent
        .iter()
        .map(|s| (s.project_id, s.month.as_str(), s.model.as_str(), s.tokens))
        .collect();
    let answer = Tokens { input: 300, cached: 9000, output: 40, ..Tokens::default() };
    let checkpoint = Tokens { input: 5, output: 1, ..Tokens::default() };
    assert_eq!(
        found,
        [
            (Some(1), "2026-12", "gemini-4-neon", answer),
            (Some(1), "2026-12", "unknown", checkpoint)
        ]
    );
}

#[test]
fn antigravity_numbers_that_do_not_add_up_are_left_out() {
    let mut setup = Setup::new();
    antigravity(&setup, 41);
    assert_eq!(setup.spent(), []);
}

#[test]
fn copies_of_a_file_do_not_push_each_other_out() {
    let mut setup = Setup::new();
    let a = answer("a", "claude-opus-5-6", [1, 0, 0, 0, 0]);
    let b = answer("b", "claude-opus-5-6", [2, 0, 0, 0, 0]);
    let c = answer("c", "claude-opus-5-6", [4, 0, 0, 0, 0]);
    setup.write("claude/projects/old/one.jsonl", &format!("{a}{b}"));
    setup.write("claude/projects/new/one.jsonl", &format!("{a}{c}"));
    for _ in 0..3 {
        assert_eq!(setup.spent()[0].tokens.input, 7);
    }
}

#[test]
fn a_file_that_shrinks_keeps_its_sums() {
    let mut setup = Setup::new();
    let a = answer("a", "claude-opus-5-6", [1, 0, 0, 0, 0]);
    setup.write("claude/projects/p/one.jsonl", &a);
    let text = meta("/work/web", 0) + &count(1, [5, 0, 0], 5);
    setup.write("codex/sessions/rollout-x.jsonl", &text);
    let before = setup.spent();
    assert_eq!(before.len(), 2);
    setup.write("claude/projects/p/one.jsonl", "");
    setup.write("codex/sessions/rollout-x.jsonl", &meta("/work/web", 0));
    assert_eq!(setup.spent(), before);
}

#[test]
fn files_that_cannot_be_read_are_counted() {
    let mut setup = Setup::new();
    antigravity(&setup, 41);
    assert_eq!(setup.ledger.update(&setup.homes).unwrap(), 1);
    antigravity(&setup, 40);
    assert_eq!(setup.ledger.update(&setup.homes).unwrap(), 0);
}
