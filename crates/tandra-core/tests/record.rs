mod common;

use common::store_with_project;
use tandra_core::{Agent, Error, NewHandoff, Status, Store, TaskPatch};

#[test]
fn handoff_reassigns_task() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", Some(Agent::ClaudeCode)).unwrap();
    s.add_handoff(
        p,
        NewHandoff {
            task_id: t.id,
            from: Agent::ClaudeCode,
            to: Some(Agent::Codex),
            done: "寫完解析器".into(),
            next: "補測試".into(),
            request: None,
        },
    )
    .unwrap();
    let c = s.context(p).unwrap();
    assert_eq!(c.tasks[0].assignee, Some(Agent::Codex));
    assert_eq!(c.handoffs[0].next, "補測試");
}

#[test]
fn context_is_bounded() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    for i in 0..20 {
        s.add_handoff(
            p,
            NewHandoff {
                task_id: t.id,
                from: Agent::Codex,
                to: None,
                done: format!("{i}"),
                next: "n".into(),
                request: None,
            },
        )
        .unwrap();
        s.add_decision(p, &format!("d{i}"), "r").unwrap();
    }
    let c = s.context(p).unwrap();
    assert_eq!((c.handoffs.len(), c.decisions.len()), (5, 10));
    assert_eq!(c.handoffs[0].done, "19");
    s.update_task(p, t.id, TaskPatch { status: Some(Status::Done), ..Default::default() }).unwrap();
    assert!(s.context(p).unwrap().tasks.is_empty());
}

fn handoff(task_id: i64, to: Option<Agent>) -> NewHandoff {
    NewHandoff {
        task_id,
        from: Agent::ClaudeCode,
        to,
        done: "d".into(),
        next: "n".into(),
        request: None,
    }
}

#[test]
fn directed_handoff_reopens_task_and_records_event() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let start = TaskPatch { status: Some(Status::InProgress), ..Default::default() };
    s.update_task(p, t.id, start).unwrap();
    s.add_handoff(p, handoff(t.id, Some(Agent::Codex))).unwrap();
    s.add_handoff(p, handoff(t.id, Some(Agent::Codex))).unwrap();
    let to: Vec<_> = s.task_events(t.id).unwrap().iter().map(|e| e.to).collect();
    assert_eq!(to, vec![Status::Todo, Status::InProgress, Status::Todo]);
}

#[test]
fn undirected_handoff_leaves_task_unchanged() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", Some(Agent::Codex)).unwrap();
    s.add_handoff(p, handoff(t.id, None)).unwrap();
    assert_eq!(s.context(p).unwrap().tasks, vec![t]);
}

#[test]
fn records_stay_inside_their_project() {
    let (s, p) = store_with_project();
    let other = s.add_project("o", "/w/o").unwrap().id;
    let t = s.create_task(p, "x", "", None).unwrap();
    assert!(matches!(s.add_handoff(other, handoff(t.id, None)), Err(Error::NotFound(_))));
    s.add_handoff(p, handoff(t.id, None)).unwrap();
    s.add_decision(p, "c", "r").unwrap();
    let c = s.context(other).unwrap();
    assert_eq!(c.project.name, "o");
    assert!(c.tasks.is_empty() && c.handoffs.is_empty() && c.decisions.is_empty());
}

#[test]
fn blank_decision_is_rejected() {
    let (s, p) = store_with_project();
    assert!(matches!(s.add_decision(p, " ", "r"), Err(Error::Invalid(_))));
}

#[test]
fn every_task_keeps_its_latest_handoff_readable() {
    let (s, p) = store_with_project();
    let old = s.create_task(p, "old", "", None).unwrap();
    let busy = s.create_task(p, "busy", "", None).unwrap();
    let fresh = s.create_task(p, "fresh", "", None).unwrap();
    for next in ["first", "second"] {
        s.add_handoff(p, NewHandoff { next: next.into(), ..handoff(old.id, None) }).unwrap();
    }
    for _ in 0..6 {
        s.add_handoff(p, handoff(busy.id, None)).unwrap();
    }
    let shown: Vec<_> = s.context(p).unwrap().handoffs.iter().map(|h| h.task_id).collect();
    assert_eq!(shown, vec![busy.id, old.id, busy.id, busy.id, busy.id]);
    let list = s.list_tasks_with_handoff(p, false).unwrap();
    let ids: Vec<_> = list.iter().map(|t| t.task.id).collect();
    assert_eq!(ids, vec![fresh.id, busy.id, old.id]);
    assert_eq!(list[0].latest_handoff, None);
    assert_eq!(list[2].latest_handoff.as_ref().unwrap().next, "second");
}

#[test]
fn context_prefers_the_handoffs_of_unfinished_tasks() {
    let (s, p) = store_with_project();
    let open: Vec<_> = (0..2).map(|_| s.create_task(p, "open", "", None).unwrap().id).collect();
    for id in &open {
        s.add_handoff(p, handoff(*id, None)).unwrap();
    }
    let done = s.create_task(p, "done", "", None).unwrap().id;
    for _ in 0..6 {
        s.add_handoff(p, handoff(done, None)).unwrap();
    }
    s.update_task(p, done, TaskPatch { status: Some(Status::Done), ..Default::default() }).unwrap();
    let shown: Vec<_> = s.context(p).unwrap().handoffs.iter().map(|h| h.task_id).collect();
    assert_eq!(shown, vec![open[1], open[0], done, done, done]);
}

#[test]
fn handoff_without_any_text_is_rejected() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let with = |done: &str, next: &str| NewHandoff {
        done: done.into(),
        next: next.into(),
        ..handoff(t.id, Some(Agent::Codex))
    };
    assert!(matches!(s.add_handoff(p, with("", " \n")), Err(Error::Invalid(_))));
    assert_eq!(s.context(p).unwrap().tasks, vec![t.clone()]);
    s.add_handoff(p, with("", "start here")).unwrap();
}

#[test]
fn a_handoff_keeps_the_code_of_its_request() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let asked = NewHandoff { request: Some(" abc ".into()), ..handoff(t.id, Some(Agent::Codex)) };
    assert_eq!(s.add_handoff(p, asked).unwrap().request.as_deref(), Some("abc"));
    let latest = s.list_tasks_with_handoff(p, false).unwrap().remove(0).latest_handoff.unwrap();
    assert_eq!(latest.request.as_deref(), Some("abc"));
}

/// The records of an earlier version have no such code.
#[test]
fn records_of_an_earlier_version_stay_readable() {
    let dir = tempfile::tempdir().unwrap();
    let old = rusqlite::Connection::open(dir.path().join("tandra.db")).unwrap();
    old.execute_batch(
        "CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
             path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE);
         CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL,
             title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, assignee TEXT,
             updated_at TEXT NOT NULL);
         CREATE TABLE handoffs (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL,
             task_id INTEGER NOT NULL, from_agent TEXT NOT NULL, to_agent TEXT, done TEXT NOT NULL,
             next TEXT NOT NULL, at TEXT NOT NULL);
         INSERT INTO projects VALUES (1, 'a', '/w/a', '/w/a');
         INSERT INTO tasks VALUES (1, 1, 'x', '', 'todo', NULL, '2026-12-25T00:00:00Z');
         INSERT INTO handoffs VALUES (1, 1, 1, 'codex', NULL, 'd', 'n', '2026-12-25T00:00:00Z');",
    )
    .unwrap();
    drop(old);
    // Twice, because the change must be made only once.
    for _ in 0..2 {
        let s = Store::open(dir.path()).unwrap();
        let first = s.context(1).unwrap().handoffs.pop().unwrap();
        assert_eq!((first.next.as_str(), first.request), ("n", None));
    }
}

#[test]
fn all_decisions_can_be_read() {
    let (s, p) = common::store_with_project();
    for i in 0..15 {
        s.add_decision(p, &format!("d{i}"), "").unwrap();
    }
    let all = s.decisions(p).unwrap();
    assert_eq!(all.len(), 15);
    assert_eq!(all[0].content, "d14");
}
