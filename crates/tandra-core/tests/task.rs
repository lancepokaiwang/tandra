mod common;

use common::store_with_project;
use tandra_core::{Agent, Error, Status, Store, TaskPatch};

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
