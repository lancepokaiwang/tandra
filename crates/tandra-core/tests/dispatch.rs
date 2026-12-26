mod common;

use common::store_with_project;
use rusqlite::Connection;
use tandra_core::{
    Agent, Dispatch, DispatchKind, DispatchStatus, Error, NewDispatch, NewHandoff, Status, Store,
    TaskPatch,
};

fn task(s: &Store, p: i64) -> i64 {
    s.create_task(p, "t", "", None).unwrap().id
}

fn dispatch(s: &Store, p: i64, task_id: i64, depends_on: &[i64]) -> tandra_core::Result<Dispatch> {
    let new = NewDispatch {
        task_id,
        from: Agent::ClaudeCode,
        to: Agent::Codex,
        depends_on: depends_on.to_vec(),
    };
    s.dispatch_task(p, new)
}

fn latest(s: &Store, p: i64, task_id: i64) -> Option<Dispatch> {
    let tasks = s.list_tasks_with_handoff(p, true).unwrap();
    tasks.into_iter().find(|t| t.task.id == task_id).unwrap().latest_dispatch
}

fn status(s: &Store, p: i64, task_id: i64) -> DispatchStatus {
    latest(s, p, task_id).unwrap().status
}

fn assert_invalid<T: std::fmt::Debug>(result: tandra_core::Result<T>) {
    assert!(matches!(result, Err(Error::Invalid(_))), "{result:?}");
}

/// A store whose rows the test can also set directly, for states that no
/// method can reach yet.
fn store_with_raw_access() -> (tempfile::TempDir, Store, Connection, i64) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let raw = Connection::open(dir.path().join("tandra.db")).unwrap();
    let project = store.add_project("p", "/w/p").unwrap().id;
    (dir, store, raw, project)
}

#[test]
fn needs_permission_by_default() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = dispatch(&s, p, t, &[]).unwrap();
    assert_eq!((d.status, d.kind, d.attempts), (DispatchStatus::Pending, DispatchKind::Work, 0));
    assert_eq!((d.project_id, d.task_id, d.from, d.to), (p, t, Agent::ClaudeCode, Agent::Codex));
    assert_eq!((d.work_id, d.reason.as_deref(), d.accepted), (None, None, None));
    assert_eq!(latest(&s, p, t), Some(d.clone()));

    assert_eq!(s.allow_dispatch(p, d.id).unwrap().status, DispatchStatus::Queued);
    assert_eq!(status(&s, p, t), DispatchStatus::Queued);
    assert_invalid(s.allow_dispatch(p, d.id));
}

#[test]
fn another_project_cannot_touch_a_dispatch() {
    let (s, p) = store_with_project();
    let other = s.add_project("q", "/w/q").unwrap().id;
    let t = task(&s, p);
    let d = dispatch(&s, p, t, &[]).unwrap();

    assert_invalid(s.allow_dispatch(other, d.id));
    assert_invalid(s.cancel_dispatch(other, d.id));
    assert!(matches!(dispatch(&s, other, t, &[]), Err(Error::NotFound(_))));
    assert_eq!(status(&s, p, t), DispatchStatus::Pending);
    assert_invalid(s.set_auto_dispatch(other + 1, true));
}

#[test]
fn the_switch_allows_only_later_ones() {
    let (s, p) = store_with_project();
    let other = s.add_project("q", "/w/q").unwrap().id;
    let (a, b, elsewhere) = (task(&s, p), task(&s, p), task(&s, other));
    assert!(!s.list_projects().unwrap()[0].auto_dispatch);

    dispatch(&s, p, a, &[]).unwrap();
    s.set_auto_dispatch(p, true).unwrap();
    s.set_auto_dispatch(other, true).unwrap();
    assert!(s.list_projects().unwrap()[0].auto_dispatch);
    assert!(s.context(p).unwrap().project.auto_dispatch);
    dispatch(&s, p, b, &[]).unwrap();
    dispatch(&s, other, elsewhere, &[]).unwrap();
    assert_eq!(status(&s, p, a), DispatchStatus::Pending);
    assert_eq!(status(&s, p, b), DispatchStatus::Queued);

    s.set_auto_dispatch(p, false).unwrap();
    assert_eq!(status(&s, p, b), DispatchStatus::Pending);
    assert_eq!(status(&s, other, elsewhere), DispatchStatus::Queued);
}

#[test]
fn switching_off_also_takes_back_single_permissions() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = dispatch(&s, p, t, &[]).unwrap();
    s.allow_dispatch(p, d.id).unwrap();
    s.set_auto_dispatch(p, false).unwrap();
    assert_eq!(status(&s, p, t), DispatchStatus::Pending);
}

#[test]
fn other_writes_never_dispatch() {
    let (s, p) = store_with_project();
    s.set_auto_dispatch(p, true).unwrap();
    let t = s.create_task(p, "t", "", Some(Agent::Codex)).unwrap().id;
    assert_eq!(latest(&s, p, t), None);
    let handoff = NewHandoff {
        task_id: t,
        from: Agent::ClaudeCode,
        to: Some(Agent::Codex),
        done: "d".into(),
        next: "n".into(),
        request: None,
    };
    s.add_handoff(p, handoff).unwrap();
    assert_eq!(latest(&s, p, t), None);
    let patch = TaskPatch { assignee: Some(Agent::Antigravity), ..Default::default() };
    s.update_task(p, t, patch).unwrap();
    assert_eq!(latest(&s, p, t), None);
}

#[test]
fn one_active_dispatch_per_task() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let first = dispatch(&s, p, t, &[]).unwrap();
    assert_invalid(dispatch(&s, p, t, &[]));
    s.cancel_dispatch(p, first.id).unwrap();
    let second = dispatch(&s, p, t, &[]).unwrap();
    assert_eq!(latest(&s, p, t), Some(second));
}

#[test]
fn only_todo_tasks() {
    let (s, p) = store_with_project();
    for state in [Status::InProgress, Status::Waiting, Status::Done] {
        let t = task(&s, p);
        s.update_task(p, t, TaskPatch { status: Some(state), ..Default::default() }).unwrap();
        let Err(Error::Invalid(message)) = dispatch(&s, p, t, &[]) else {
            panic!("{state:?} was dispatched");
        };
        assert!(message.contains("call add_handoff with `to`"), "{message}");
        assert_eq!(latest(&s, p, t), None);
    }
}

#[test]
fn dependencies_are_checked() {
    let (s, p) = store_with_project();
    let other = s.add_project("q", "/w/q").unwrap().id;
    let (a, b, c) = (task(&s, p), task(&s, p), task(&s, p));
    let elsewhere = task(&s, other);

    assert!(
        matches!(dispatch(&s, p, a, &[elsewhere]), Err(Error::NotFound(id)) if id == elsewhere)
    );
    assert_invalid(dispatch(&s, p, a, &[a]));
    // A refused dispatch leaves nothing behind.
    assert_eq!(latest(&s, p, a), None);

    let first = dispatch(&s, p, a, &[b, c, b]).unwrap();
    assert_eq!(first.depends_on, [b, c]);
    assert_eq!(latest(&s, p, a).unwrap().depends_on, [b, c]);
    assert_invalid(dispatch(&s, p, b, &[a]));
    // A cancelled dispatch no longer counts, so the reverse order is now fine.
    s.cancel_dispatch(p, first.id).unwrap();
    dispatch(&s, p, b, &[a]).unwrap();
    dispatch(&s, p, c, &[b]).unwrap();
    // Through another task: a -> c -> b -> a.
    assert_invalid(dispatch(&s, p, a, &[c]));
}

#[test]
fn a_finished_dispatch_no_longer_forms_a_cycle() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let (a, b) = (task(&s, p), task(&s, p));
    let first = dispatch(&s, p, a, &[b]).unwrap();
    assert_invalid(dispatch(&s, p, b, &[a]));
    raw.execute("UPDATE dispatches SET status = 'finished' WHERE id = ?1", [first.id]).unwrap();
    dispatch(&s, p, b, &[a]).unwrap();
}

#[test]
fn the_index_refuses_a_second_active_row() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let t = task(&s, p);
    dispatch(&s, p, t, &[]).unwrap();
    let second = raw.execute(
        "INSERT INTO dispatches
         (project_id, task_id, kind, from_agent, to_agent, status, created_at, updated_at)
         VALUES (?1, ?2, 'work', 'claude-code', 'codex', 'queued', 'at', 'at')",
        [p, t],
    );
    let message = second.unwrap_err().to_string();
    assert!(message.contains("UNIQUE constraint failed: dispatches.task_id"), "{message}");
}

#[test]
fn at_most_twenty() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let other = s.add_project("q", "/w/q").unwrap().id;
    let sent: Vec<Dispatch> = (0..20).map(|_| dispatch(&s, p, task(&s, p), &[]).unwrap()).collect();
    let next = task(&s, p);
    assert_invalid(dispatch(&s, p, next, &[]));
    dispatch(&s, other, task(&s, other), &[]).unwrap();

    // Every status of an active dispatch counts.
    for (row, state) in sent.iter().zip(["queued", "running", "waiting"]) {
        raw.execute("UPDATE dispatches SET status = ?1 WHERE id = ?2", (state, row.id)).unwrap();
    }
    assert_invalid(dispatch(&s, p, next, &[]));

    // Rows that are no longer active do not.
    s.cancel_dispatch(p, sent[3].id).unwrap();
    dispatch(&s, p, next, &[]).unwrap();
    for (row, state) in sent[4..].iter().zip(["failed", "interrupted", "finished"]) {
        raw.execute("UPDATE dispatches SET status = ?1 WHERE id = ?2", (state, row.id)).unwrap();
        dispatch(&s, p, task(&s, p), &[]).unwrap();
    }
    assert_invalid(dispatch(&s, p, task(&s, p), &[]));
}

#[test]
fn cancel_only_before_or_after_a_run() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let pending = dispatch(&s, p, task(&s, p), &[]).unwrap();
    let cancelled = s.cancel_dispatch(p, pending.id).unwrap();
    assert_eq!(cancelled.status, DispatchStatus::Cancelled);
    assert_invalid(s.cancel_dispatch(p, pending.id));
    assert_invalid(s.allow_dispatch(p, pending.id));

    let queued = dispatch(&s, p, task(&s, p), &[]).unwrap();
    s.allow_dispatch(p, queued.id).unwrap();
    assert_eq!(s.cancel_dispatch(p, queued.id).unwrap().status, DispatchStatus::Cancelled);

    let busy = dispatch(&s, p, task(&s, p), &[]).unwrap();
    for state in ["running", "waiting", "finished"] {
        raw.execute("UPDATE dispatches SET status = ?1 WHERE id = ?2", (state, busy.id)).unwrap();
        assert_invalid(s.cancel_dispatch(p, busy.id));
    }
}

#[test]
fn a_review_stands_for_its_work() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let t = task(&s, p);
    let work = dispatch(&s, p, t, &[]).unwrap();
    raw.execute("UPDATE dispatches SET status = 'finished' WHERE id = ?1", [work.id]).unwrap();
    raw.execute(
        "INSERT INTO dispatches
         (project_id, task_id, kind, work_id, from_agent, to_agent, status, created_at, updated_at)
         VALUES (?1, ?2, 'review', ?3, 'codex', 'claude-code', 'finished', 'at', 'at')",
        [p, t, work.id],
    )
    .unwrap();
    let review = latest(&s, p, t).unwrap();
    assert_eq!((review.kind, review.work_id), (DispatchKind::Review, Some(work.id)));
    assert_ne!(review.id, work.id);

    // A later work row is newer than the review of the earlier one.
    let again = dispatch(&s, p, t, &[]).unwrap();
    assert_eq!(latest(&s, p, t), Some(again));
}

#[test]
fn opens_a_database_without_dispatches() {
    let dir = tempfile::tempdir().unwrap();
    let old = Connection::open(dir.path().join("tandra.db")).unwrap();
    // The schema of 27976ca.
    old.execute_batch(
        "CREATE TABLE projects (
             id       INTEGER PRIMARY KEY AUTOINCREMENT,
             name     TEXT NOT NULL,
             path     TEXT NOT NULL,
             path_key TEXT NOT NULL UNIQUE
         );
         CREATE TABLE tasks (
             id          INTEGER PRIMARY KEY AUTOINCREMENT,
             project_id  INTEGER NOT NULL REFERENCES projects(id),
             title       TEXT NOT NULL,
             description TEXT NOT NULL,
             status      TEXT NOT NULL,
             assignee    TEXT,
             updated_at  TEXT NOT NULL
         );
         CREATE TABLE task_events (
             id          INTEGER PRIMARY KEY AUTOINCREMENT,
             task_id     INTEGER NOT NULL REFERENCES tasks(id),
             from_status TEXT,
             to_status   TEXT NOT NULL,
             at          TEXT NOT NULL
         );
         CREATE TABLE handoffs (
             id         INTEGER PRIMARY KEY AUTOINCREMENT,
             project_id INTEGER NOT NULL REFERENCES projects(id),
             task_id    INTEGER NOT NULL REFERENCES tasks(id),
             from_agent TEXT NOT NULL,
             to_agent   TEXT,
             done       TEXT NOT NULL,
             next       TEXT NOT NULL,
             at         TEXT NOT NULL,
             request    TEXT
         );
         CREATE TABLE decisions (
             id         INTEGER PRIMARY KEY AUTOINCREMENT,
             project_id INTEGER NOT NULL REFERENCES projects(id),
             content    TEXT NOT NULL,
             reason     TEXT NOT NULL,
             at         TEXT NOT NULL
         );
         INSERT INTO projects (name, path, path_key) VALUES ('p', '/w/p', '/w/p');
         INSERT INTO tasks (project_id, title, description, status, assignee, updated_at)
         VALUES (1, 'old', 'kept', 'todo', 'codex', '2026-12-01T00:00:00.000Z');",
    )
    .unwrap();

    let s = Store::open(dir.path()).unwrap();
    let project = s.list_projects().unwrap().remove(0);
    assert!(!project.auto_dispatch);
    let listed = s.list_tasks_with_handoff(project.id, true).unwrap().remove(0);
    let t = listed.task;
    assert_eq!((t.title.as_str(), t.description.as_str()), ("old", "kept"));
    assert_eq!((t.status, t.assignee), (Status::Todo, Some(Agent::Codex)));
    assert_eq!(t.updated_at, "2026-12-01T00:00:00.000Z");
    assert_eq!(listed.latest_dispatch, None);

    // An earlier version still adds projects, naming the columns that it knows.
    old.execute("INSERT INTO projects (name, path, path_key) VALUES ('q', '/w/q', '/w/q')", [])
        .unwrap();
    assert!(!s.list_projects().unwrap()[1].auto_dispatch);
}
