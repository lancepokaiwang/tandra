//! Made-up records in temporary folders, never the ones of the user.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tandra_history::{Found, History, Homes, Tool};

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
        self.dir.path().join("web")
    }

    fn claude(&self, id: &str, lines: &[Value]) {
        let cwd = self.project().to_string_lossy().into_owned();
        let name = cwd.replace(|c: char| !c.is_ascii_alphanumeric(), "-");
        let folder = self.dir.path().join("claude/projects").join(name);
        fs::create_dir_all(&folder).unwrap();
        let first = json!({"type": "user", "cwd": cwd, "message": {"content": "Start"}});
        let lines: Vec<_> = [&first].into_iter().chain(lines).map(Value::to_string).collect();
        fs::write(folder.join(format!("{id}.jsonl")), lines.join("\n") + "\n").unwrap();
    }

    /// Writes one file for each thread, and a database that knows all of them.
    fn codex(&self, threads: &[(&str, bool, &[Value])]) {
        let home = self.dir.path().join("codex");
        let folder = home.join("sessions/2027/01/02");
        fs::create_dir_all(&folder).unwrap();
        let db = Connection::open(home.join("state_5.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE threads (id TEXT, cwd TEXT, name TEXT, preview TEXT, source TEXT,
             thread_source TEXT, archived INTEGER, updated_at_ms INTEGER)",
        )
        .unwrap();
        for (i, (id, archived, lines)) in threads.iter().enumerate() {
            let cwd = self.project().to_string_lossy().into_owned();
            let values = params![id, cwd, archived, i as i64];
            db.execute("INSERT INTO threads VALUES (?, ?, 'n', 'p', 'cli', NULL, ?, ?)", values)
                .unwrap();
            let lines: Vec<_> = lines.iter().map(Value::to_string).collect();
            let file = folder.join(format!("rollout-2027-01-02T00-00-00-{id}.jsonl"));
            fs::write(file, lines.join("\n") + "\n").unwrap();
        }
    }

    fn search(&self, words: &str) -> Found {
        self.history.search(&self.project(), words, &|| true, &|_, _| {}).unwrap()
    }

    fn ids(&self, words: &str) -> Vec<String> {
        let mut ids: Vec<_> =
            self.search(words).hits.into_iter().map(|hit| hit.conversation.id).collect();
        ids.sort();
        ids
    }
}

fn user(text: &str) -> Value {
    json!({"type": "user", "message": {"role": "user", "content": text}})
}

/// With a place in the conversation.
fn said(kind: &str, id: &str, parent: &str, text: &str) -> Value {
    json!({"type": kind, "uuid": id, "parentUuid": parent,
           "message": {"role": kind, "content": [{"type": "text", "text": text}]}})
}

fn message(role: &str, text: &str) -> Value {
    json!({"type": "response_item", "payload": {"type": "message", "role": role,
           "content": [{"type": "input_text", "text": text}]}})
}

const A: &str = "01900000-0000-7000-8000-00000000000a";
const B: &str = "01900000-0000-7000-8000-00000000000b";

#[test]
fn only_what_the_user_and_the_agent_have_said_is_found() {
    let setup = Setup::new();
    let lines = [
        said("user", "1", "", "Why is WINDOW.lock\n  kept?"),
        said("assistant", "2", "1", "It says \"busy\\free\" in Ünïcode 視窗鎖"),
        json!({"type": "assistant", "uuid": "3", "parentUuid": "2", "message": {"content": [
            {"type": "thinking", "thinking": "a hidden thought"},
            {"type": "tool_use", "name": "Bash", "input": {"text": "a hidden input"}}]}}),
        json!({"type": "user", "uuid": "4", "parentUuid": "3", "toolUseResult": "a hidden thing",
               "message": {"content": [{"type": "tool_result", "content": [
                   {"type": "text", "text": "a hidden result"}]}]}}),
        json!({"type": "user", "uuid": "5", "parentUuid": "4", "isMeta": true,
               "message": {"content": "a hidden note"}}),
        said("user", "6", "5", "<command-name>hidden</command-name>"),
        said("assistant", "7", "6", "Done"),
    ];
    setup.claude("a", &lines);
    for words in ["window.lock kept", " Window.LOCK ", "\"busy\\free\"", "ÜNÏCODE", "視窗鎖"] {
        assert_eq!(setup.ids(words), ["a"], "{words}");
    }
    for words in ["hidden", "parentUuid", "assistant", "gone"] {
        assert_eq!(setup.ids(words), [""; 0], "{words}");
    }
}

#[test]
fn what_the_user_went_back_from_is_left_out() {
    let setup = Setup::new();
    let lines = [
        said("user", "1", "", "apple"),
        said("assistant", "2", "1", "banana"),
        said("user", "3", "1", "cherry"),
        // A summary took the place of what was before.
        json!({"type": "system", "uuid": "4", "parentUuid": null, "logicalParentUuid": "3"}),
        said("assistant", "5", "4", "date"),
    ];
    setup.claude("a", &lines);
    for (words, count) in [("apple", 1), ("banana", 0), ("cherry", 1), ("date", 1)] {
        assert_eq!(setup.ids(words).len(), count, "{words}");
    }
}

#[test]
fn a_summary_of_the_tool_is_not_what_somebody_has_said() {
    let setup = Setup::new();
    let mut summary = said("user", "3", "2", "apple and banana");
    summary["isCompactSummary"] = json!(true);
    let lines = [
        said("user", "1", "", "apple"),
        json!({"type": "system", "uuid": "2", "parentUuid": null, "logicalParentUuid": "1"}),
        summary,
        said("assistant", "4", "3", "date"),
    ];
    setup.claude("a", &lines);
    assert_eq!(setup.ids("banana"), [""; 0]);
    assert_eq!(setup.search("apple").hits[0].excerpts.len(), 1);
    assert_eq!(setup.ids("date"), ["a"]);
}

#[test]
fn an_excerpt_shows_the_words_in_their_place() {
    let setup = Setup::new();
    let long = format!("{} The Needle is\nhere {}", "before ".repeat(40), "after ".repeat(40));
    setup.claude("a", &[user(&long), user("needle two"), user("needle three")]);
    let hit = setup.search("needle IS here").hits.remove(0);
    assert_eq!(hit.conversation.title.as_deref(), Some("Start"));
    let [one] = &hit.excerpts[..] else { panic!("{:?}", hit.excerpts) };
    assert_eq!(one.hit, "Needle is here");
    assert!(one.before.starts_with('…') && one.before.ends_with("before The "), "{one:?}");
    assert!(one.after.starts_with(" after ") && one.after.ends_with('…'), "{one:?}");
    assert!(one.before.chars().count() < 80 && one.after.chars().count() < 120);
    assert_eq!(setup.search("needle").hits[0].excerpts.len(), 2);
}

#[test]
fn codex_threads_are_read_also_when_they_are_packed() {
    let setup = Setup::new();
    let lines = [
        message("developer", "hidden rules"),
        message("user", "# AGENTS.md instructions for web\nhidden"),
        message("user", "<environment_context>hidden</environment_context>"),
        message("user", "Find the Needle"),
        json!({"type": "response_item", "payload": {"type": "function_call_output",
               "output": "hidden"}}),
        message("assistant", "Found it"),
    ];
    setup.codex(&[(A, false, &lines), (B, true, &lines)]);
    assert_eq!(setup.ids("needle"), [A], "the archived one is left out");
    assert_eq!(setup.ids("found it"), [A]);
    assert_eq!(setup.ids("hidden"), [""; 0]);

    let folder = setup.dir.path().join("codex/sessions/2027/01/02");
    let plain = folder.join(format!("rollout-2027-01-02T00-00-00-{A}.jsonl"));
    let packed = ruzstd::encoding::compress_to_vec(
        &fs::read(&plain).unwrap()[..],
        ruzstd::encoding::CompressionLevel::Fastest,
    );
    fs::write(plain.with_extension("jsonl.zst"), packed).unwrap();
    fs::remove_file(plain).unwrap();
    assert_eq!(setup.ids("needle"), [A]);
}

#[test]
fn turns_that_codex_has_taken_back_are_left_out() {
    let setup = Setup::new();
    let back =
        json!({"type": "event_msg", "payload": {"type": "thread_rolled_back", "num_turns": 1}});
    let lines = [
        message("user", "apple"),
        message("assistant", "banana"),
        message("user", "cherry"),
        message("assistant", "date"),
        back,
        message("user", "elder"),
    ];
    setup.codex(&[(A, false, &lines)]);
    for (words, count) in [("apple", 1), ("banana", 1), ("cherry", 0), ("date", 0), ("elder", 1)] {
        assert_eq!(setup.ids(words).len(), count, "{words}");
    }
}

#[test]
fn a_broken_file_does_not_stop_the_others() {
    let setup = Setup::new();
    setup.claude("a", &[user("needle")]);
    setup.codex(&[(A, false, &[message("user", "needle")]), (B, false, &[])]);
    let folder = setup.dir.path().join("codex/sessions/2027/01/02");
    let file = folder.join(format!("rollout-2027-01-02T00-00-00-{A}.jsonl"));
    let mut file = fs::File::options().append(true).open(file).unwrap();
    file.write_all(b"{\"type\":\"response_item\",\"payl\n\xff\xfe\n").unwrap();
    let broken = folder.join(format!("rollout-2027-01-02T00-00-00-{B}.jsonl"));
    fs::rename(&broken, broken.with_extension("jsonl.zst")).unwrap();
    let found = setup.search("needle");
    assert_eq!(found.hits.len(), 2);
    assert_eq!(found.failed, 1);
}

#[test]
fn the_newest_come_first_and_not_too_many() {
    let setup = Setup::new();
    let lines = [message("user", "needle")];
    let ids: Vec<_> =
        (0..40).map(|i| format!("01900000-0000-7000-8000-0000000001{i:02}")).collect();
    let threads: Vec<(&str, bool, &[Value])> =
        ids.iter().map(|id| (id.as_str(), false, &lines[..])).collect();
    setup.codex(&threads);
    let found = setup.search("needle");
    assert_eq!((found.hits.len(), found.more), (30, true));
    let first: Vec<_> = found.hits.iter().map(|hit| hit.conversation.id.as_str()).collect();
    let newest: Vec<_> = ids.iter().rev().take(30).map(String::as_str).collect();
    assert_eq!(first, newest);
    assert!(found.hits.iter().all(|hit| hit.conversation.tool == Tool::Codex));
}

#[test]
fn a_search_can_be_stopped_and_tells_how_far_it_is() {
    let setup = Setup::new();
    setup.claude("a", &[user("needle")]);
    setup.claude("b", &[user("other")]);
    let last = AtomicUsize::new(0);
    let step = |done: usize, all: usize| {
        assert_eq!(all, 2);
        last.fetch_max(done, Ordering::Relaxed);
    };
    assert!(setup.history.search(&setup.project(), "needle", &|| true, &step).is_some());
    assert_eq!(last.load(Ordering::Relaxed), 2);
    assert!(setup.history.search(&setup.project(), "needle", &|| false, &step).is_none());
    // Nothing would be in every conversation.
    assert!(setup.search("  ").hits.is_empty());
}

fn files(folder: &Path) -> Vec<PathBuf> {
    let paths = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path());
    let mut all: Vec<_> =
        paths.flat_map(|path| if path.is_dir() { files(&path) } else { vec![path] }).collect();
    all.sort();
    all
}

#[test]
fn a_search_writes_nothing() {
    let setup = Setup::new();
    setup.claude("a", &[user("needle")]);
    setup.codex(&[(A, false, &[message("user", "needle")])]);
    let before = files(setup.dir.path());
    assert_eq!(setup.search("needle").hits.len(), 2);
    assert_eq!(files(setup.dir.path()), before);
}
