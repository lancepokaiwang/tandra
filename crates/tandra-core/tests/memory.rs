//! Pauses, checklists, progress, notes and the search.

use tandra_core::{
    Agent, Error, NewCheckpoint, NewDispatch, NewHandoff, NewNote, NewTask, RecordKind, Status,
    Store, TaskPatch,
};

struct Fixture {
    _dir: tempfile::TempDir,
    store: Store,
    project: i64,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("data")).unwrap();
    let project = store.add_project("p", &dir.path().to_string_lossy()).unwrap().id;
    Fixture { _dir: dir, store, project }
}

impl Fixture {
    fn task(&self, title: &str) -> i64 {
        self.store.create_task(self.project, title, "", None).unwrap().id
    }
    fn set(&self, id: i64, status: Status) -> tandra_core::Result<tandra_core::Task> {
        let patch = TaskPatch { status: Some(status), ..Default::default() };
        self.store.update_task(self.project, id, patch)
    }
    fn progress(&self, task_id: i64, done: &str) {
        let new = NewCheckpoint {
            task_id,
            from: Agent::Codex,
            done: done.into(),
            next: "go on".into(),
            files: vec!["a.rs".into()],
        };
        self.store.save_progress(self.project, new).unwrap();
    }
    fn note(
        &self,
        id: Option<i64>,
        title: &str,
        content: &str,
    ) -> tandra_core::Result<tandra_core::Note> {
        let new =
            NewNote { id, title: title.into(), content: content.into(), from: None, seen: None };
        self.store.save_note(self.project, new)
    }
}

fn dispatch(task_id: i64) -> NewDispatch {
    NewDispatch { task_id, from: Agent::ClaudeCode, to: Agent::Codex, depends_on: vec![] }
}

#[test]
fn a_paused_task_waits_until_it_is_resumed() {
    let f = fixture();
    let id = f.task("a");
    f.set(id, Status::InProgress).unwrap();
    assert!(matches!(f.store.pause_task(f.project, id, " ", false), Err(Error::Invalid(_))));
    let task = f.store.pause_task(f.project, id, "too early", false).unwrap();
    assert_eq!((task.status, task.paused.as_deref()), (Status::Todo, Some("too early")));
    let error = f.set(id, Status::InProgress).unwrap_err().to_string();
    assert!(error.contains("too early") && error.contains("resume_task"), "{error}");
    assert!(f.store.dispatch_task(f.project, dispatch(id)).is_err());
    assert_eq!(f.store.resume_task(f.project, id, false).unwrap().paused, None);
    f.set(id, Status::InProgress).unwrap();
    let pauses = f.store.task_history(f.project, id).unwrap().pauses;
    let reasons: Vec<_> = pauses.iter().map(|p| p.reason.as_deref()).collect();
    assert_eq!(reasons, [Some("too early"), None]);
}

#[test]
fn a_dispatch_of_a_paused_task_does_not_start() {
    let f = fixture();
    let id = f.task("a");
    f.store.set_auto_dispatch(f.project, true).unwrap();
    f.store.dispatch_task(f.project, dispatch(id)).unwrap();
    f.store.pause_task(f.project, id, "wait", false).unwrap();
    assert_eq!(f.store.claim_dispatch("r").unwrap(), None);
    f.store.resume_task(f.project, id, false).unwrap();
    assert!(f.store.claim_dispatch("r").unwrap().is_some());
}

#[test]
fn work_that_is_done_is_not_paused() {
    let f = fixture();
    let id = f.task("a");
    f.store.pause_task(f.project, id, "wait", false).unwrap();
    assert_eq!(f.set(id, Status::Done).unwrap().paused, None);
    assert!(f.store.pause_task(f.project, id, "wait", false).is_err());
}

#[test]
fn a_checklist_keeps_what_is_checked() {
    let f = fixture();
    let new = NewTask {
        title: "a".into(),
        checklist: vec!["one".into(), " two ".into()],
        ..Default::default()
    };
    let task = f.store.create(f.project, new).unwrap();
    let ids: Vec<i64> = task.checklist.iter().map(|i| i.id).collect();
    let task = f.store.check_items(f.project, task.id, &ids[1..], true).unwrap();
    assert!(!task.checklist[0].done && task.checklist[1].done);
    let checklist = Some(vec!["two".into(), "three".into()]);
    let patch = TaskPatch { checklist, ..Default::default() };
    let task = f.store.update_task(f.project, task.id, patch).unwrap();
    let state: Vec<_> = task.checklist.iter().map(|i| (i.text.as_str(), i.done)).collect();
    assert_eq!(state, [("two", true), ("three", false)]);
    assert_eq!(f.store.list_tasks(f.project, false).unwrap()[0], task);
    // Not of this task any more, so nothing is changed.
    let new = task.checklist[1].id;
    assert!(f.store.check_items(f.project, task.id, &[new, ids[0]], true).is_err());
    assert_eq!(f.store.list_tasks(f.project, false).unwrap()[0], task);
    for bad in [vec!["".to_owned()], vec!["x".to_owned(); 51]] {
        let new = NewTask { title: "b".into(), checklist: bad, ..Default::default() };
        assert!(f.store.create(f.project, new).is_err());
    }
    assert_eq!(f.store.list_tasks(f.project, true).unwrap().len(), 1);
}

#[test]
fn the_latest_progress_counts_until_a_handoff() {
    let f = fixture();
    let id = f.task("a");
    f.progress(id, "first");
    f.progress(id, "second");
    let latest = |f: &Fixture| {
        f.store.list_tasks_with_handoff(f.project, false).unwrap()[0].latest_progress.clone()
    };
    let progress = latest(&f).unwrap();
    assert_eq!(
        (progress.done.as_str(), progress.files.as_slice()),
        ("second", &["a.rs".to_owned()][..])
    );
    assert_eq!(f.store.context(f.project).unwrap().progress.len(), 1);
    assert_eq!(f.store.task_history(f.project, id).unwrap().progress.len(), 2);
    let handoff = NewHandoff {
        task_id: id,
        from: Agent::Codex,
        to: None,
        done: "all".into(),
        next: "".into(),
        request: None,
    };
    f.store.add_handoff(f.project, handoff).unwrap();
    assert_eq!(latest(&f), None);
    assert!(f.store.context(f.project).unwrap().progress.is_empty());
}

#[test]
fn notes_are_in_the_context_as_far_as_they_fit() {
    let f = fixture();
    let first = f.note(None, " Tests ", "Use cargo test").unwrap();
    assert_eq!((first.title.as_str(), first.from), ("Tests", None));
    let long = "長".repeat(4000);
    f.note(None, "b", &long).unwrap();
    f.note(None, "c", &long).unwrap();
    let notes = f.store.context(f.project).unwrap().notes;
    let shown: Vec<_> = notes.iter().map(|n| (n.title.as_str(), n.content.is_some())).collect();
    assert_eq!(shown, [("c", true), ("b", true), ("Tests", false)]);
    let changed = f.note(Some(first.id), "Tests", "Use nextest").unwrap();
    assert_eq!((changed.id, f.store.notes(f.project).unwrap().len()), (first.id, 3));
    f.store.delete_note(f.project, first.id).unwrap();
    assert!(f.note(Some(first.id), "x", "y").is_err());
    for (title, content) in [("", "x"), ("x", " "), ("x", &*format!("{long}x"))] {
        assert!(f.note(None, title, content).is_err());
    }
}

#[test]
fn a_note_of_another_project_stays() {
    let f = fixture();
    let other = f._dir.path().join("other");
    std::fs::create_dir(&other).unwrap();
    let other = f.store.add_project("q", &other.to_string_lossy()).unwrap().id;
    let note = f.note(None, "x", "y").unwrap();
    assert!(f.store.delete_note(other, note.id).is_err());
    let new = NewNote {
        id: Some(note.id),
        title: "z".into(),
        content: "z".into(),
        from: None,
        seen: None,
    };
    assert!(f.store.save_note(other, new).is_err());
    assert!(f.store.search(other, "x", 10).unwrap().is_empty());
}

#[test]
fn the_search_finds_every_kind_of_record() {
    let f = fixture();
    let id = f.task("修正登入頁 100%");
    f.task("Something else");
    f.progress(id, "登入 form is there");
    f.store.add_decision(f.project, "登入 with OAuth", "safer").unwrap();
    f.note(None, "Login", "登入 runs on port 80").unwrap();
    let kinds = |query: &str| -> Vec<RecordKind> {
        f.store.search(f.project, query, 10).unwrap().iter().map(|r| r.kind).collect()
    };
    use RecordKind::{Decision, Note, Progress, Task};
    let mut all = kinds("登入");
    all.sort();
    assert_eq!(all, [Task, Progress, Decision, Note]);
    assert_eq!(kinds("OAUTH 登入"), [Decision]);
    assert_eq!(kinds("100%"), [Task]);
    assert_eq!(kinds(&format!("#{id}")), [Progress, Task]);
    assert!(kinds("nowhere").is_empty() && f.store.search(f.project, "  ", 10).is_err());
    assert_eq!(f.store.search(f.project, "登入", 2).unwrap().len(), 2);
    let long = format!("{}needle{}", "長".repeat(1000), "x".repeat(1000));
    f.store.add_decision(f.project, &long, "").unwrap();
    let text = &f.store.search(f.project, "needle", 10).unwrap()[0].text;
    assert!(text.contains("needle") && text.chars().count() < 500, "{text}");
}

#[test]
fn nothing_is_left_of_what_is_deleted() {
    let f = fixture();
    let new = NewTask { title: "a".into(), checklist: vec!["x".into()], ..Default::default() };
    let id = f.store.create(f.project, new).unwrap().id;
    f.progress(id, "x");
    f.store.pause_task(f.project, id, "x", false).unwrap();
    f.store.delete_task(f.project, id).unwrap();
    let count = |f: &Fixture| {
        let conn = rusqlite::Connection::open(f._dir.path().join("data/tandra.db")).unwrap();
        ["checklist", "task_progress", "task_pauses", "notes"].map(|table| {
            conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get::<_, i64>(0))
                .unwrap()
        })
    };
    assert_eq!(count(&f), [0; 4]);
    let new = NewTask { title: "b".into(), checklist: vec!["x".into()], ..Default::default() };
    let id = f.store.create(f.project, new).unwrap().id;
    f.progress(id, "x");
    f.store.pause_task(f.project, id, "x", false).unwrap();
    f.note(None, "x", "y").unwrap();
    f.store.remove_project(f.project).unwrap();
    assert_eq!(count(&f), [0; 4]);
}

#[test]
fn only_the_word_of_the_user_ends_their_pause() {
    let f = fixture();
    let id = f.task("a");
    f.store.pause_task(f.project, id, "mine", true).unwrap();
    assert!(f.store.pause_task(f.project, id, "other", false).is_err());
    let error = f.store.resume_task(f.project, id, false).unwrap_err().to_string();
    assert!(error.contains("mine") && error.contains("user_asked"), "{error}");
    // Finishing it and starting again is no way around.
    f.set(id, Status::Done).unwrap();
    assert!(f.set(id, Status::InProgress).is_err());
    let task = f.set(id, Status::Todo).unwrap();
    assert_eq!((task.paused.as_deref(), task.paused_by_user), (Some("mine"), true));
    // The user may replace the reason, and start the task in one step.
    f.store.pause_task(f.project, id, "new", true).unwrap();
    let start = |checklist| TaskPatch {
        status: Some(Status::InProgress),
        resume: true,
        checklist,
        ..Default::default()
    };
    let bad = Some(vec!["x".to_owned(); 51]);
    assert!(f.store.update_task(f.project, id, start(bad)).is_err());
    assert!(f.store.list_tasks(f.project, false).unwrap()[0].paused.is_some());
    let task = f.store.update_task(f.project, id, start(None)).unwrap();
    assert_eq!((task.status, task.paused, task.paused_by_user), (Status::InProgress, None, false));
    f.store.pause_task(f.project, id, "again", true).unwrap();
    assert_eq!(f.store.resume_task(f.project, id, true).unwrap().paused, None);
}

#[test]
fn an_agent_replaces_only_the_note_that_it_has_read() {
    let f = fixture();
    let old = f.note(None, "Port", "80").unwrap();
    let save = |seen: Option<&str>| {
        let from = Some(Agent::Codex);
        let (title, content) = ("Port".into(), "8080".into());
        let new = NewNote { id: Some(old.id), title, content, from, seen: seen.map(Into::into) };
        f.store.save_note(f.project, new)
    };
    std::thread::sleep(std::time::Duration::from_millis(3));
    let now = f.note(Some(old.id), "Port", "81, said the user").unwrap();
    for seen in [None, Some(old.updated_at.as_str())] {
        let error = save(seen).unwrap_err().to_string();
        assert!(error.contains("81, said the user") && error.contains(&now.updated_at), "{error}");
    }
    let shown = f.store.context(f.project).unwrap().notes[0].updated_at.clone();
    assert_eq!(save(shown.as_deref()).unwrap().content, "8080");
}

#[test]
fn a_changed_checklist_keeps_what_was_added_meanwhile() {
    let f = fixture();
    let id = f.task("a");
    let list = |items: &[&str], before: Option<&[&str]>| {
        let own = |all: &[&str]| all.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        let (checklist, checklist_before) = (Some(own(items)), before.map(own));
        let patch = TaskPatch { checklist, checklist_before, ..Default::default() };
        let task = f.store.update_task(f.project, id, patch).unwrap();
        task.checklist.into_iter().map(|i| i.text).collect::<Vec<_>>()
    };
    list(&["a", "b", "of the agent"], None);
    assert_eq!(list(&["a", "c"], Some(&["a", "b"])), ["a", "c", "of the agent"]);
    assert_eq!(list(&["a"], Some(&["a", "c", "of the agent"])), ["a"]);
}

#[test]
fn the_search_does_not_flood_the_reader() {
    let f = fixture();
    let ids: Vec<i64> =
        (0..60).map(|n| f.note(None, &format!("n{n}"), &"word ".repeat(700)).unwrap().id).collect();
    let size = |query: &str| -> usize {
        let found = f.store.search(f.project, query, 50).unwrap();
        found.iter().map(|m| m.text.chars().count()).sum()
    };
    assert!(size("word") < 32_000, "{}", size("word"));
    // One note can always be read as a whole.
    let found = f.store.search(f.project, &format!("note:{}", ids[0]), 20).unwrap();
    assert_eq!((found.len(), found[0].id), (1, ids[0]));
    assert!(found[0].text.chars().count() > 3400);
}

#[test]
fn a_number_is_not_the_start_of_a_longer_one() {
    let f = fixture();
    for n in 1..=12 {
        f.task(&format!("t{n}"));
    }
    f.store.add_decision(f.project, "After #12", "").unwrap();
    f.store.add_decision(f.project, "Like #1, too", "").unwrap();
    let found = |query: &str| f.store.search(f.project, query, 50).unwrap().len();
    assert_eq!((found("#1"), found("#12")), (2, 2));
}

#[test]
fn what_an_older_program_leaves_is_cleaned_up() {
    let f = fixture();
    let new = NewTask { title: "a".into(), checklist: vec!["x".into()], ..Default::default() };
    let id = f.store.create(f.project, new).unwrap().id;
    f.progress(id, "x");
    f.store.pause_task(f.project, id, "x", true).unwrap();
    f.note(None, "x", "y").unwrap();
    let data = f._dir.path().join("data");
    let conn = rusqlite::Connection::open(data.join("tandra.db")).unwrap();
    conn.execute_batch("DELETE FROM task_events; DELETE FROM tasks; DELETE FROM projects;")
        .unwrap();
    Store::open(&data).unwrap();
    for table in ["checklist", "task_progress", "task_pauses", "notes"] {
        let sql = format!("SELECT count(*) FROM {table}");
        assert_eq!(conn.query_row(&sql, [], |r| r.get::<_, i64>(0)).unwrap(), 0, "{table}");
    }
}

#[test]
fn the_details_of_a_task_have_its_latest_records_in_full() {
    let f = fixture();
    let id = f.task("a");
    let long = "x".repeat(1000);
    for n in 0..7 {
        let new = NewHandoff {
            task_id: id,
            from: Agent::Codex,
            to: None,
            done: format!("{long}{n}"),
            next: String::new(),
            request: None,
        };
        f.store.add_handoff(f.project, new).unwrap();
    }
    f.progress(id, "half");
    f.set(id, Status::Done).unwrap();
    let all = f.store.task_details(f.project, id).unwrap();
    let ends: Vec<_> = all.handoffs.iter().map(|h| h.done.trim_start_matches('x')).collect();
    assert_eq!(ends, ["6", "5", "4", "3", "2"]);
    assert!(all.handoffs.iter().all(|h| h.done.len() == 1001));
    assert_eq!((all.earlier_handoffs.len(), all.progress.len()), (2, 1));
    assert!(all.earlier_progress.is_empty());
    // The others can be read by their ids.
    let query = format!("handoff:{}", all.earlier_handoffs[1]);
    let found = f.store.search(f.project, &query, 20).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].text.trim(), format!("{long}0"));
    assert!(matches!(f.store.task_details(f.project, 999), Err(Error::NotFound(999))));
}

#[test]
fn a_record_that_is_named_comes_in_full() {
    let f = fixture();
    let id = f.task("a");
    let long = "y".repeat(5000);
    let decision = f.store.add_decision(f.project, &long, "because").unwrap().id;
    f.progress(id, &long);
    for query in [format!("decision:{decision}"), "progress:1".into()] {
        let found = f.store.search(f.project, &query, 20).unwrap();
        assert_eq!(found.len(), 1, "{query}");
        assert!(found[0].text.contains(&long), "{query}");
    }
    // By its words it is still cut.
    assert!(f.store.search(f.project, "yyy", 20).unwrap().iter().all(|m| m.text.len() < 500));
}

#[test]
fn an_agent_hears_that_somebody_already_works_on_a_task() {
    let f = fixture();
    let id = f.store.create_task(f.project, "a", "", Some(Agent::Codex)).unwrap().id;
    let start = |assignee| {
        let status = Some(Status::InProgress);
        let patch = TaskPatch { status, assignee, ..Default::default() };
        f.store.update_task_as_agent(f.project, id, patch, None).unwrap()
    };
    assert_eq!(start(None).warning, None);
    // It names who had the task before this call.
    let again = start(Some(Agent::ClaudeCode));
    assert!(again.warning.unwrap().contains("assigned to codex, since 20"));
    assert_eq!(again.task.status, Status::InProgress);
    f.set(id, Status::Todo).unwrap();
    assert_eq!(start(None).warning, None);
}

#[test]
fn an_agent_replaces_only_the_words_that_it_has_read() {
    let f = fixture();
    let id = f.task("a");
    let change = |description: Option<&str>, checklist: Option<&[&str]>, seen: Option<&str>| {
        let patch = TaskPatch {
            description: description.map(str::to_owned),
            checklist: checklist.map(|all| all.iter().map(|s| (*s).to_owned()).collect()),
            ..Default::default()
        };
        f.store.update_task_as_agent(f.project, id, patch, seen)
    };
    // Nothing is there yet that could be lost.
    let first = change(Some("old"), Some(&["A"]), None).unwrap().task;
    f.set(id, Status::InProgress).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    // The user adds an item.
    let checklist = Some(vec!["A".into(), "B".into()]);
    let now =
        f.store.update_task(f.project, id, TaskPatch { checklist, ..Default::default() }).unwrap();

    for refused in
        [change(None, Some(&["A", "C"]), Some(&first.updated_at)), change(Some("new"), None, None)]
    {
        let text = refused.unwrap_err().to_string();
        assert!(text.contains(&now.updated_at) && text.contains("old"), "{text}");
        assert!(text.contains(r#"["A","B"]"#), "{text}");
    }
    // Adding takes nothing away, and neither do the same words.
    let more = change(Some("old"), Some(&["A", "B", "C"]), None).unwrap().task;
    assert_eq!(more.checklist.len(), 3);
    let last = change(Some("new"), Some(&["C"]), Some(&more.updated_at)).unwrap().task;
    assert_eq!((last.description.as_str(), last.checklist.len()), ("new", 1));
}
