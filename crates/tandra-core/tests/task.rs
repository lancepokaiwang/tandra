mod common;

use common::store_with_project;
use tandra_core::{Agent, Error, NewDispatch, NewHandoff, Status, Store, TaskPatch};

#[test]
fn new_task_is_todo_and_done_is_hidden() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "修 bug", "中文說明", None).unwrap();
    assert_eq!(t.status, Status::Todo);
    s.update_task(p, t.id, TaskPatch { status: Some(Status::Done), ..Default::default() }).unwrap();
    assert!(s.list_tasks(p, false).unwrap().is_empty());
    assert_eq!(s.list_tasks(p, true).unwrap()[0].description, "中文說明");
}

#[test]
fn empty_title_and_foreign_task_are_rejected() {
    let (s, p) = store_with_project();
    assert!(matches!(s.create_task(p, "  ", "", None), Err(Error::Invalid(_))));
    let other = s.add_project("o", "/w/o").unwrap().id;
    let t = s.create_task(p, "x", "", None).unwrap();
    assert!(matches!(s.update_task(other, t.id, TaskPatch::default()), Err(Error::NotFound(_))));
}

#[test]
fn edits_title_and_description_only() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "舊標題", "舊說明", Some(Agent::Codex)).unwrap();
    let u = s
        .update_task(
            p,
            t.id,
            TaskPatch {
                title: Some("新標題".into()),
                description: Some("新說明".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!((u.title.as_str(), u.description.as_str()), ("新標題", "新說明"));
    assert_eq!((u.status, u.assignee), (Status::Todo, Some(Agent::Codex)));
    let blank = TaskPatch { title: Some("  ".into()), ..Default::default() };
    assert!(matches!(s.update_task(p, t.id, blank), Err(Error::Invalid(_))));
}

#[test]
fn records_an_event_per_status_change() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let start = TaskPatch { status: Some(Status::InProgress), ..Default::default() };
    s.update_task(p, t.id, start).unwrap();
    let same = TaskPatch { status: Some(Status::InProgress), ..Default::default() };
    s.update_task(p, t.id, same).unwrap();
    let e = s.task_events(t.id).unwrap();
    assert_eq!(e.iter().map(|e| e.to).collect::<Vec<_>>(), vec![Status::Todo, Status::InProgress]);
}

#[test]
fn concurrent_writers_do_not_lock() {
    let dir = tempfile::tempdir().unwrap();
    let p = Store::open(dir.path()).unwrap().add_project("a", "/w/a").unwrap().id;
    let handles: Vec<_> = (0..3)
        .map(|_| {
            let path = dir.path().to_owned();
            std::thread::spawn(move || {
                let s = Store::open(&path).unwrap();
                for i in 0..100 {
                    s.create_task(p, &format!("t{i}"), "", None).unwrap();
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(Store::open(dir.path()).unwrap().list_tasks(p, true).unwrap().len(), 300);
}

#[test]
fn rejected_update_changes_nothing() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let patch =
        TaskPatch { title: Some(" ".into()), status: Some(Status::Done), ..Default::default() };
    assert!(s.update_task(p, t.id, patch).is_err());
    assert_eq!(s.list_tasks(p, true).unwrap(), vec![t.clone()]);
    assert_eq!(s.task_events(t.id).unwrap().len(), 1);
}

#[test]
fn event_carries_previous_status_and_utc_time() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let patch = TaskPatch { status: Some(Status::Waiting), ..Default::default() };
    s.update_task(p, t.id, patch).unwrap();
    let e = s.task_events(t.id).unwrap();
    assert_eq!((e[0].from, e[1].from), (None, Some(Status::Todo)));
    // 2026-01-02T03:04:05.678Z
    assert_eq!((e[1].at.len(), &e[1].at[10..11], &e[1].at[23..]), (24, "T", "Z"));
}

#[test]
fn wire_names_match_the_spec() {
    fn wire<T: serde::Serialize>(v: T) -> String {
        serde_json::to_value(v).unwrap().as_str().unwrap().to_owned()
    }
    let statuses = [Status::Todo, Status::InProgress, Status::Waiting, Status::Done];
    assert_eq!(statuses.map(wire), ["todo", "in_progress", "waiting", "done"]);
    assert_eq!(statuses.map(|s| s.as_str().to_owned()), statuses.map(wire));
    let agents = [Agent::ClaudeCode, Agent::Codex, Agent::Antigravity];
    assert_eq!(agents.map(wire), ["claude-code", "codex", "antigravity"]);
    assert_eq!(agents.map(|a| a.as_str().to_owned()), agents.map(wire));
    assert!(matches!("doing".parse::<Status>(), Err(Error::Invalid(_))));
}

#[test]
fn parts_know_their_task_and_their_order() {
    let (s, p) = store_with_project();
    let whole = s.create_task(p, "whole", "", None).unwrap();
    let one = s.create_part(p, "one", "", None, Some(whole.id), &[]).unwrap();
    let two = s.create_part(p, "two", "", None, Some(whole.id), &[one.id, one.id]).unwrap();
    assert_eq!((two.parent_id, two.after.clone()), (Some(whole.id), vec![one.id]));

    let after = |id| TaskPatch { after: Some(vec![id]), ..Default::default() };
    let inside = |id| TaskPatch { parent_id: Some(id), ..Default::default() };
    assert!(matches!(s.update_task(p, one.id, after(two.id)), Err(Error::Invalid(_))));
    assert!(matches!(s.update_task(p, one.id, after(one.id)), Err(Error::Invalid(_))));
    assert!(matches!(s.update_task(p, whole.id, inside(two.id)), Err(Error::Invalid(_))));
    assert!(matches!(s.create_part(p, "x", "", None, Some(99), &[]), Err(Error::NotFound(99))));
    // A refused change leaves nothing behind.
    assert_eq!(s.list_tasks(p, true).unwrap().len(), 3);
    assert!(s.list_tasks(p, true).unwrap()[1].after.is_empty());

    assert_eq!(s.update_task(p, two.id, inside(0)).unwrap().parent_id, None);
    s.delete_task(p, one.id).unwrap();
    assert!(s.list_tasks(p, true).unwrap()[0].after.is_empty());
}

#[test]
fn parts_outlive_their_task() {
    let (s, p) = store_with_project();
    let whole = s.create_task(p, "whole", "", None).unwrap();
    let part = s.create_part(p, "part", "", None, Some(whole.id), &[]).unwrap();
    s.delete_task(p, whole.id).unwrap();
    let left = s.list_tasks(p, true).unwrap();
    assert_eq!((left.len(), left[0].id, left[0].parent_id), (1, part.id, None));
}

#[test]
fn a_dispatch_waits_for_the_tasks_before_it() {
    let (s, p) = store_with_project();
    let one = s.create_task(p, "one", "", None).unwrap();
    let two = s.create_part(p, "two", "", None, None, &[one.id]).unwrap();
    let new = tandra_core::NewDispatch {
        task_id: two.id,
        from: Agent::ClaudeCode,
        to: Agent::Codex,
        depends_on: vec![],
    };
    assert_eq!(s.dispatch_task(p, new).unwrap().depends_on, [one.id]);
}

#[test]
fn a_task_can_belong_to_nobody_again() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", Some(Agent::Codex)).unwrap();
    let nobody = TaskPatch { unassign: true, ..Default::default() };
    assert_eq!(s.update_task(p, t.id, nobody).unwrap().assignee, None);
    assert_eq!(s.list_tasks(p, false).unwrap()[0].assignee, None);
}

#[test]
fn the_history_of_a_task_has_all_that_has_happened() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let other = s.create_task(p, "other", "", None).unwrap();
    for (task_id, done) in [(t.id, "one"), (t.id, "two"), (other.id, "three")] {
        let handoff = NewHandoff {
            task_id,
            from: Agent::Codex,
            to: None,
            done: done.into(),
            next: String::new(),
            request: None,
        };
        s.add_handoff(p, handoff).unwrap();
    }
    let new = NewDispatch {
        task_id: t.id,
        from: Agent::ClaudeCode,
        to: Agent::Codex,
        depends_on: vec![other.id],
    };
    let dispatch = s.dispatch_task(p, new).unwrap();
    let history = s.task_history(p, t.id).unwrap();
    assert_eq!(history.events, s.task_events(t.id).unwrap());
    assert_eq!(
        history.handoffs.iter().map(|h| h.done.as_str()).collect::<Vec<_>>(),
        ["one", "two"]
    );
    assert_eq!(history.dispatches, [dispatch]);
    let foreign = s.add_project("o", "/w/o").unwrap().id;
    assert!(matches!(s.task_history(foreign, t.id), Err(Error::NotFound(_))));
}
