use std::path::Path;
use std::process::{Command, Output};

use tandra_core::{Agent, NewCheckpoint, NewHandoff, NewNote, NewTask, Status, Store, TaskPatch};
use tempfile::TempDir;

struct Env {
    data: TempDir,
    work: TempDir,
}

impl Env {
    fn new() -> Env {
        Env { data: tempfile::tempdir().unwrap(), work: tempfile::tempdir().unwrap() }
    }

    /// Runs `tandra` inside `cwd` with a throwaway database.
    fn run(&self, cwd: &Path, lang: &str, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_tandra"))
            .args(args)
            .current_dir(cwd)
            .env("TANDRA_DATA_DIR", self.data.path())
            .env("TANDRA_LANG", lang)
            .output()
            .unwrap()
    }

    fn ok(&self, args: &[&str]) -> String {
        let o = self.run(self.work.path(), "en", args);
        assert!(o.status.success(), "{args:?}: {}", stderr(&o));
        stdout(&o)
    }

    /// The records of the project in the work folder.
    fn project(&self) -> (Store, i64) {
        let store = Store::open(self.data.path()).unwrap();
        let id = store.resolve_project(self.work.path().to_str().unwrap()).unwrap().id;
        (store, id)
    }
}

fn stdout(o: &Output) -> String {
    String::from_utf8(o.stdout.clone()).unwrap()
}

fn stderr(o: &Output) -> String {
    String::from_utf8(o.stderr.clone()).unwrap()
}

#[test]
fn add_then_list() {
    let e = Env::new();
    let folder = e.work.path().join("我的專案");
    std::fs::create_dir(&folder).unwrap();
    e.ok(&["project", "add", folder.to_str().unwrap()]);
    assert!(e.ok(&["project", "list"]).contains("我的專案"));
}

#[test]
fn relative_paths_are_resolved_from_the_current_folder() {
    let e = Env::new();
    let sub = e.work.path().join("app").join("src");
    std::fs::create_dir_all(&sub).unwrap();
    let o = e.run(&sub, "en", &["project", "add", ".."]);
    assert!(o.status.success(), "{}", stderr(&o));
    let list = e.ok(&["project", "list"]);
    assert!(list.contains("app") && !list.contains(".."), "{list}");
    assert!(e.run(&sub, "en", &["context"]).status.success());
}

/// What agents read of it is cut, but people have no other command for it.
#[test]
fn the_context_shows_all_of_a_long_description() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    let long = format!("{} the last condition", "word ".repeat(600));
    e.ok(&["task", "add", "a", "--desc", &long]);
    assert!(e.ok(&["context"]).contains(&long));
}

#[test]
fn missing_folder_is_rejected() {
    let e = Env::new();
    let o = e.run(e.work.path(), "en", &["project", "add", "no-such-folder"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("no-such-folder"));
}

#[test]
fn unknown_project_hints_add() {
    let e = Env::new();
    for lang in ["en", "zh-TW"] {
        let o = e.run(e.work.path(), lang, &["context"]);
        assert!(!o.status.success());
        assert!(stderr(&o).contains("tandra project add"));
    }
}

#[test]
fn task_lifecycle() {
    let e = Env::new();
    e.ok(&["project", "add", ".", "--name", "demo"]);
    e.ok(&["task", "add", "修 bug", "--desc", "說明"]);
    e.ok(&["task", "update", "1", "--title", "修好 bug", "--status", "waiting"]);
    assert!(e.ok(&["task", "list"]).contains("修好 bug"));
    let context = e.ok(&["context"]);
    assert!(context.contains("demo") && context.contains("說明"), "{context}");
    e.ok(&["task", "update", "1", "--status", "done"]);
    assert!(!e.ok(&["task", "list"]).contains("修好 bug"));
    assert!(e.ok(&["task", "list", "--all"]).contains("修好 bug"));
}

#[test]
fn update_without_changes_is_an_error() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    e.ok(&["task", "add", "x"]);
    assert!(!e.run(e.work.path(), "en", &["task", "update", "1"]).status.success());
}

#[test]
fn output_and_help_follow_the_language() {
    let e = Env::new();
    let zh = e.run(e.work.path(), "zh-TW", &["project", "list"]);
    assert!(stdout(&zh).contains("專案"));
    let flag = e.run(e.work.path(), "zh-TW", &["--lang", "en", "project", "list"]);
    assert!(stdout(&flag).is_ascii());
    let help = e.run(e.work.path(), "en", &["--lang=zh-TW", "project", "add", "--help"]);
    assert!(stdout(&help).contains("專案"));
}

impl Env {
    fn store(&self) -> (Store, i64) {
        let store = Store::open(self.data.path()).unwrap();
        let project = store.list_projects().unwrap()[0].id;
        (store, project)
    }

    fn zh(&self, args: &[&str]) -> String {
        stdout(&self.run(self.work.path(), "zh-TW", args))
    }
}

fn set(status: Status) -> TaskPatch {
    TaskPatch { status: Some(status), ..Default::default() }
}

/// A paused task looks like any other one that is to do, or waits.
#[test]
fn lists_mark_paused_tasks() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    for title in ["by user", "by agent", "waits", "waits paused", "done paused"] {
        e.ok(&["task", "add", title]);
    }
    let (s, p) = e.store();
    s.pause_task(p, 1, "r", true).unwrap();
    s.pause_task(p, 2, "r", false).unwrap();
    s.update_task(p, 3, set(Status::Waiting)).unwrap();
    s.pause_task(p, 4, "r", false).unwrap();
    s.update_task(p, 4, set(Status::Waiting)).unwrap();
    s.pause_task(p, 5, "r", true).unwrap();
    s.update_task(p, 5, set(Status::Done)).unwrap();
    let open = [
        "#4 [waiting for you] [paused] waits paused",
        "#3 [waiting for you] waits",
        "#2 [to do] [paused] by agent",
        "#1 [to do] [paused by you] by user",
    ];
    assert_eq!(e.ok(&["task", "list"]).lines().collect::<Vec<_>>(), open);
    let all = e.ok(&["task", "list", "--all"]);
    assert_eq!(all.lines().next(), Some("#5 [done] [paused by you] done paused"));
    let context = e.ok(&["context"]);
    for line in open {
        assert!(context.contains(line), "{context}");
    }
    let zh = e.zh(&["task", "list"]);
    assert!(zh.contains("#2 [待辦] [已暫停] by agent"), "{zh}");
    assert!(zh.contains("#1 [待辦] [你已暫停] by user"), "{zh}");
}

/// People have no tool to resume a task, but the window has a button.
#[test]
fn a_paused_task_says_where_to_resume_it() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    e.ok(&["task", "add", "a"]);
    let (s, p) = e.store();
    s.pause_task(p, 1, "r", true).unwrap();
    let start = ["task", "update", "1", "--status", "in_progress"];
    let o = e.run(e.work.path(), "zh-TW", &start);
    assert_eq!(o.status.code(), Some(1));
    assert_eq!(
        stderr(&o).trim_end(),
        "錯誤：任務 #1 已暫停。若要恢復，請在桌面版的任務頁按「繼續」。"
    );
    let o = e.run(e.work.path(), "en", &start);
    assert_eq!(
        stderr(&o).trim_end(),
        "Error: task #1 is paused. To go on with it, press Resume on its page in the desktop app."
    );
    assert!(stdout(&o).is_empty());
    assert_eq!(s.list_tasks(p, false).unwrap()[0].status, Status::Todo);
    // Agents still read what they have to call.
    let error = s.update_task(p, 1, set(Status::InProgress)).unwrap_err().to_string();
    assert!(error.starts_with("invalid input: task 1 is paused: r."), "{error}");
    assert!(error.contains("resume_task"), "{error}");
}

/// A title with a line break looked like two tasks.
#[test]
fn control_characters_cannot_change_a_list() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    let title = "a\n#9 [done] b\r\u{1b}[2Jc";
    e.ok(&["task", "add", title, "--desc", "one\r\ntwo\u{1b}[2J"]);
    let list = e.ok(&["task", "list"]);
    assert_eq!(list, "#1 [to do] a\\n#9 [done] b\\r\\u{1b}[2Jc\n");
    let context = e.ok(&["context"]);
    assert!(context.contains("    one\n    two\\u{1b}[2J\n"), "{context:?}");
    let (s, p) = e.store();
    assert_eq!(s.list_tasks(p, false).unwrap()[0].title, title);
}

/// Marks of the direction can make a line look like another one.
#[test]
fn marks_of_the_direction_are_written_out() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    e.ok(&["task", "add", "a\u{202e}b\u{2066}c\u{200f}d 中文 👩\u{200d}💻"]);
    let list = e.ok(&["task", "list"]);
    assert_eq!(list, "#1 [to do] a\\u{202e}b\\u{2066}c\\u{200f}d 中文 👩\u{200d}💻\n");
}

#[test]
fn shows_all_of_one_task() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    let (s, p) = e.store();
    let new = NewTask {
        title: "a".into(),
        description: "line one\nline two".into(),
        assignee: Some(Agent::Codex),
        checklist: vec!["first".into(), "second".into()],
        ..Default::default()
    };
    let task = s.create(p, new).unwrap();
    s.check_items(p, 1, &[task.checklist[0].id], true).unwrap();
    let empty = e.ok(&["task", "show", "1"]);
    assert!(empty.starts_with("#1 [to do] a  @codex\n"), "{empty}");
    assert!(empty.contains("\nDescription\n  line one\n  line two\n"), "{empty}");
    assert!(empty.contains("\nChecklist (1/2)\n  [x] first\n  [ ] second\n"), "{empty}");
    assert!(empty.contains("\nLatest handoff\n  (none)\n"), "{empty}");
    assert!(empty.contains("\nLatest progress\n  (none)\n"), "{empty}");
    assert!(!empty.contains("Paused"), "{empty}");

    let save = |done: &str| {
        let new = NewCheckpoint {
            task_id: 1,
            from: Agent::ClaudeCode,
            done: done.into(),
            next: "pn".into(),
            files: vec!["src/a.rs".into()],
        };
        s.save_progress(p, new).unwrap()
    };
    let hand = |done: &str| {
        let new = NewHandoff {
            task_id: 1,
            from: Agent::Codex,
            to: None,
            done: done.into(),
            next: "hn".into(),
            request: Some("secret-code".into()),
        };
        s.add_handoff(p, new).unwrap()
    };
    let progress = save("saved");
    let fresh = e.ok(&["task", "show", "1"]);
    let head = format!("  progress:{}  claude-code  {}\n", progress.id, progress.at);
    assert!(fresh.contains(&head), "{fresh}");
    assert!(fresh.contains("    Done: saved\n    Next: pn\n    Files: src/a.rs\n"), "{fresh}");
    hand("older");
    let handoff = hand("handed");
    s.pause_task(p, 1, "no time", true).unwrap();
    let shown = e.ok(&["task", "show", "1"]);
    assert!(shown.starts_with("#1 [to do] [paused by you] a  @codex\n"), "{shown}");
    assert!(shown.contains("\nPaused because\n  no time\n"), "{shown}");
    let head = format!("  handoff:{}  codex  {}\n", handoff.id, handoff.at);
    assert!(shown.contains(&head), "{shown}");
    assert!(shown.contains("    Done: handed\n    Next: hn\n"), "{shown}");
    assert!(!shown.contains("older") && !shown.contains("secret-code"), "{shown}");
    // The handoff came later, so it has the last word.
    assert!(shown.contains(&format!("{}  (may be out of date)\n", progress.at)), "{shown}");

    s.update_task(p, 1, set(Status::Done)).unwrap();
    let zh = e.zh(&["task", "show", "1"]);
    for part in ["#1 [完成]", "說明\n", "完成條件（1/2）", "最近交接", "最近進度", "可能已過期"]
    {
        assert!(zh.contains(part), "{part}: {zh}");
    }
}

#[test]
fn shows_no_task_of_another_project() {
    let e = Env::new();
    for name in ["a", "b"] {
        let folder = e.work.path().join(name);
        std::fs::create_dir(&folder).unwrap();
        e.ok(&["project", "add", folder.to_str().unwrap()]);
    }
    let run = |folder: &str, args: &[&str]| e.run(&e.work.path().join(folder), "en", args);
    assert!(run("a", &["task", "add", "x"]).status.success());
    assert!(run("a", &["task", "show", "1"]).status.success());
    let o = run("b", &["task", "show", "1"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(stderr(&o).contains("task 1 was not found"), "{}", stderr(&o));
    let help = e.run(e.work.path(), "zh-TW", &["task", "--help"]);
    assert!(stdout(&help).contains("顯示一件任務"), "{}", stdout(&help));
}

/// Windows keeps a private copy of new AppData files for packaged apps, so the
/// default folder is elsewhere and older records are copied over once.
#[cfg(windows)]
mod old_records {
    use super::*;
    use std::path::PathBuf;

    struct Profile {
        home: TempDir,
        work: TempDir,
    }

    impl Profile {
        fn new() -> Profile {
            Profile { home: tempfile::tempdir().unwrap(), work: tempfile::tempdir().unwrap() }
        }

        fn appdata(&self) -> PathBuf {
            self.home.path().join("AppData").join("Roaming")
        }

        fn old_dir(&self) -> PathBuf {
            self.appdata().join("tandra").join("data")
        }

        fn old_store(&self) -> (Store, i64) {
            let old = Store::open(&self.old_dir()).unwrap();
            let id = old.add_project("demo", self.work.path().to_str().unwrap()).unwrap().id;
            old.create_task(id, "from before", "", None).unwrap();
            (old, id)
        }

        fn command(&self, args: &[&str]) -> Command {
            let mut c = Command::new(env!("CARGO_BIN_EXE_tandra"));
            c.args(args)
                .current_dir(self.work.path())
                .env_remove("TANDRA_DATA_DIR")
                .env("USERPROFILE", self.home.path())
                .env("APPDATA", self.appdata())
                .env("TANDRA_LANG", "en");
            c
        }
    }

    #[test]
    fn are_copied_once_with_a_notice() {
        let p = Profile::new();
        let (old, project) = p.old_store();
        let list = || p.command(&["task", "list"]).output().unwrap();
        // `old` is still open, so its newest records are only in the WAL file.
        let first = list();
        assert!(stdout(&first).contains("#1 [to do] from before"), "{}", stderr(&first));
        assert!(stderr(&first).contains(p.old_dir().to_str().unwrap()));
        assert!(stderr(&first).contains("Restart"));
        assert!(p.home.path().join(".tandra").join("tandra.db").is_file());
        // Later changes to the old file must not replace the new records.
        old.create_task(project, "too late", "", None).unwrap();
        assert!(p.command(&["task", "add", "new"]).status().unwrap().success());
        let second = list();
        let text = stdout(&second);
        assert!(text.contains("#2 [to do] new") && !text.contains("too late"), "{text}");
        assert_eq!(stderr(&second), "");
        assert_eq!(old.list_tasks(project, true).unwrap().len(), 2);
        let files = std::fs::read_dir(p.home.path().join(".tandra")).unwrap();
        let names: Vec<_> = files.map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        assert!(names.iter().all(|n| n.starts_with("tandra.db")), "{names:?}");
    }

    /// Some agents start servers with only a few environment variables.
    #[test]
    fn are_found_without_the_appdata_variable() {
        let p = Profile::new();
        p.old_store();
        let o = p.command(&["task", "list"]).env_remove("APPDATA").output().unwrap();
        assert!(stdout(&o).contains("from before"), "{}", stderr(&o));
    }

    /// Starting empty would hide the problem, so the command stops instead.
    #[test]
    fn that_cannot_be_read_are_named_in_the_error() {
        let p = Profile::new();
        std::fs::create_dir_all(p.old_dir()).unwrap();
        std::fs::write(p.old_dir().join("tandra.db"), "this is not a database ".repeat(50))
            .unwrap();
        let o = p.command(&["project", "list"]).output().unwrap();
        assert!(!o.status.success());
        assert!(stderr(&o).contains(p.old_dir().to_str().unwrap()), "{}", stderr(&o));
        assert!(!p.home.path().join(".tandra").join("tandra.db").exists());
    }
}

#[test]
fn the_list_for_scripts_is_the_same_in_every_language() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    assert_eq!(e.ok(&["task", "list", "--json"]), "{\"version\":1,\"tasks\":[]}\n");
    e.ok(&["task", "add", "驗收 \"A\"\n第二行"]);
    e.ok(&["task", "add", "b"]);
    e.ok(&["task", "update", "1", "--status", "waiting"]);
    let (store, id) = e.project();
    let patch = TaskPatch { assignee: Some(Agent::Codex), ..Default::default() };
    store.update_task(id, 2, patch).unwrap();
    store.pause_task(id, 2, "later", false).unwrap();
    let [en, zh] = ["en", "zh-TW"].map(|lang| {
        let o = e.run(e.work.path(), lang, &["task", "list", "--json"]);
        assert!(o.status.success());
        stdout(&o)
    });
    assert_eq!(en, zh);
    let all: serde_json::Value = serde_json::from_str(&en).unwrap();
    assert_eq!(
        all,
        serde_json::json!({ "version": 1, "tasks": [
            { "id": "2", "title": "b", "status": "todo", "assignee": "codex", "paused": true },
            {
                "id": "1", "title": "驗收 \"A\"\n第二行", "status": "waiting",
                "assignee": null, "paused": false
            },
        ] })
    );
    e.ok(&["task", "update", "1", "--status", "done"]);
    assert!(!e.ok(&["task", "list", "--json"]).contains("\"1\""));
    assert!(e.ok(&["task", "list", "--json", "--all"]).contains("\"status\":\"done\""));
}

#[test]
fn what_fails_leaves_the_output_for_scripts_empty() {
    let e = Env::new();
    let o = e.run(e.work.path(), "en", &["task", "list", "--json"]);
    assert_eq!((o.status.code(), stdout(&o).as_str()), (Some(1), ""));
    assert!(stderr(&o).contains("tandra project add"));
}

fn save_note(store: &Store, project: i64, title: &str, content: &str) {
    let (title, content) = (title.into(), content.into());
    store.save_note(project, NewNote { id: None, title, content, from: None, seen: None }).unwrap();
}

#[test]
fn search_finds_notes_handoffs_and_decisions() {
    let e = Env::new();
    e.ok(&["project", "add", ".", "--name", "demo"]);
    let (store, id) = e.project();
    save_note(&store, id, "測試環境", "使用測試站");
    let task = store.create_task(id, "登入", "", None).unwrap();
    let (done, next) = ("交接到測試站".into(), format!("{}結尾", "字".repeat(500)));
    store
        .add_handoff(
            id,
            NewHandoff {
                task_id: task.id,
                from: Agent::Codex,
                to: None,
                done,
                next,
                request: None,
            },
        )
        .unwrap();
    store.add_decision(id, "用測試站", "便宜").unwrap();

    let found = e.ok(&["search", "測試站"]);
    for shown in ["demo", "note:1", "測試環境", "handoff:1", "#1", "decision:1"] {
        assert!(found.contains(shown), "{shown}: {found}");
    }
    // The long one is cut and says how to read the rest.
    assert!(!found.contains("結尾") && found.contains("tandra search handoff:1"), "{found}");
    let whole = e.ok(&["search", "handoff:1"]);
    assert!(whole.contains("結尾") && !whole.contains("decision:1"), "{whole}");
    assert_eq!(e.ok(&["search", "測試站", "--limit", "1"]).matches("測試站").count(), 1);
    // Every word has to be in the record.
    let both = e.ok(&["search", "測試站 便宜"]);
    assert!(both.contains("decision:1") && !both.contains("note:1"), "{both}");
    assert!(e.ok(&["search", "登入"]).contains("tandra task show 1"));
}

#[test]
fn search_without_a_result_is_no_error_but_a_wrong_question_is() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    assert!(e.ok(&["search", "nothing"]).contains("Nothing found"));
    for args in [
        &["search", " "][..],
        &["search"],
        &["search", "a", "--limit", "0"],
        &["search", "a", "--limit", "51"],
    ] {
        let o = e.run(e.work.path(), "en", args);
        assert_eq!(o.status.code(), Some(2), "{args:?}: {}", stderr(&o));
    }
}

#[test]
fn search_stays_in_the_project_and_cannot_control_the_terminal() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    let (store, id) = e.project();
    let other = e.work.path().join("other-folder");
    std::fs::create_dir(&other).unwrap();
    let elsewhere = store.add_project("other", other.to_str().unwrap()).unwrap().id;
    save_note(&store, elsewhere, "secret", "word");
    save_note(&store, id, "a\u{1b}[2J", "word");
    let found = e.ok(&["search", "word"]);
    assert!(!found.contains("secret") && !found.contains('\u{1b}'), "{found}");
}
