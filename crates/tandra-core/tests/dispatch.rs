mod common;

use common::store_with_project;
use rusqlite::Connection;
use tandra_core::{
    Agent, Claimed, Dispatch, DispatchKind, DispatchStatus, Error, NewDispatch, NewHandoff,
    Progress, Review, Status, Store, TaskPatch,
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

/// A dispatch that may start at once.
fn queued(s: &Store, p: i64, task_id: i64, to: Agent, depends_on: &[i64]) -> Dispatch {
    let new = NewDispatch { task_id, from: Agent::ClaudeCode, to, depends_on: depends_on.to_vec() };
    let d = s.dispatch_task(p, new).unwrap();
    s.allow_dispatch(p, d.id).unwrap()
}

fn claim(s: &Store) -> Option<Claimed> {
    s.claim_dispatch("a").unwrap()
}

fn claimed(s: &Store) -> Dispatch {
    claim(s).expect("nothing to claim").dispatch
}

/// Reports on the first attempt, which is what most tests run.
fn report(s: &Store, id: i64, progress: Progress) -> Dispatch {
    s.report_dispatch(id, "a", 1, progress).unwrap().expect("not the owner")
}

fn set_task(s: &Store, p: i64, task_id: i64, state: Status) {
    s.update_task(p, task_id, TaskPatch { status: Some(state), ..Default::default() }).unwrap();
}

fn task_state(s: &Store, p: i64, task_id: i64) -> (Status, Option<Agent>) {
    let tasks = s.list_tasks(p, true).unwrap();
    let task = tasks.into_iter().find(|t| t.id == task_id).unwrap();
    (task.status, task.assignee)
}

/// Claims the next work, completes its task and lets the turn rest.
fn finish_next(s: &Store, p: i64) -> Dispatch {
    let work = claimed(s);
    assert_eq!(work.kind, DispatchKind::Work);
    set_task(s, p, work.task_id, Status::Done);
    report(s, work.id, Progress::Rested)
}

/// Finished work of codex on a new task, and its queued review.
fn finished_work(s: &Store, p: i64) -> (Dispatch, Dispatch) {
    let t = task(s, p);
    queued(s, p, t, Agent::Codex, &[]);
    let work = finish_next(s, p);
    (work, latest(s, p, t).unwrap())
}

fn verdict(review: &Dispatch, accept: bool, note: &str) -> Review {
    Review { dispatch_id: review.id, from: review.to, accept, note: note.into() }
}

fn failure() -> Progress {
    Progress::Failed { reason: "stopped".into() }
}

#[test]
fn one_at_a_time_for_each_agent() {
    let (s, p) = store_with_project();
    let other = s.add_project("q", "/w/q").unwrap().id;
    let title = s.create_task(p, "first", "", None).unwrap().id;
    let first = queued(&s, p, title, Agent::Codex, &[]);
    let second = queued(&s, other, task(&s, other), Agent::Codex, &[]);
    let third = queued(&s, p, task(&s, p), Agent::ClaudeCode, &[]);

    let got = claim(&s).unwrap();
    assert_eq!((got.dispatch.id, got.title.as_str()), (first.id, "first"));
    assert_eq!((got.dispatch.status, got.dispatch.attempts), (DispatchStatus::Running, 1));
    assert_eq!(claimed(&s).id, third.id);
    assert_eq!(claim(&s), None);

    // Waiting for the user still occupies the agent.
    report(&s, first.id, Progress::Asking);
    assert_eq!(claim(&s), None);
    report(&s, first.id, failure());
    assert_eq!(claimed(&s).id, second.id);
}

#[test]
fn two_windows_never_claim_the_same() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    let p = s.add_project("p", "/w/p").unwrap().id;
    for _ in 0..20 {
        let d = queued(&s, p, task(&s, p), Agent::Codex, &[]);
        let barrier = std::sync::Barrier::new(2);
        let got: Vec<Claimed> = std::thread::scope(|scope| {
            let windows: Vec<_> = ["a", "b"]
                .into_iter()
                .map(|runner| {
                    let (dir, barrier) = (dir.path(), &barrier);
                    scope.spawn(move || {
                        let window = Store::open(dir).unwrap();
                        barrier.wait();
                        window.claim_dispatch(runner).unwrap()
                    })
                })
                .collect();
            windows.into_iter().filter_map(|w| w.join().unwrap()).collect()
        });
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0].dispatch.id, d.id);
        s.interrupt_stale(-1).unwrap();
        s.cancel_dispatch(p, d.id).unwrap();
    }
}

#[test]
fn a_blocked_one_does_not_hold_up_the_rest() {
    let (s, p) = store_with_project();
    let needed = task(&s, p);
    queued(&s, p, task(&s, p), Agent::Codex, &[needed]);
    let free = queued(&s, p, task(&s, p), Agent::Codex, &[]);
    assert_eq!(claimed(&s).id, free.id);
}

#[test]
fn waits_until_the_dependency_is_accepted() {
    let (s, p) = store_with_project();
    let needed = task(&s, p);
    queued(&s, p, needed, Agent::Codex, &[]);
    let after = queued(&s, p, task(&s, p), Agent::Antigravity, &[needed]);
    finish_next(&s, p);

    // The review goes to the dispatcher, the dependent one still waits.
    let review = claimed(&s);
    assert_eq!(review.kind, DispatchKind::Review);
    assert_eq!(claim(&s), None);
    s.review_dispatch(p, verdict(&review, true, "")).unwrap();
    assert_eq!(claimed(&s).id, after.id);

    // A task that was never dispatched only has to be done.
    let by_hand = task(&s, p);
    let later = queued(&s, p, task(&s, p), Agent::Codex, &[by_hand]);
    assert_eq!(claim(&s), None);
    set_task(&s, p, by_hand, Status::Done);
    assert_eq!(claimed(&s).id, later.id);
}

#[test]
fn only_the_latest_work_of_a_dependency_counts() {
    let (s, p) = store_with_project();
    let (work, review) = finished_work(&s, p);
    s.accept_dispatch(p, work.id).unwrap();
    assert_eq!(latest(&s, p, work.task_id).unwrap().id, review.id);

    // Newer work of the same task has no result yet.
    set_task(&s, p, work.task_id, Status::Todo);
    let again = dispatch(&s, p, work.task_id, &[]).unwrap();
    set_task(&s, p, work.task_id, Status::Done);
    let after = queued(&s, p, task(&s, p), Agent::Antigravity, &[work.task_id]);
    assert_eq!(claim(&s), None);
    // Once it is cancelled, the accepted work counts again.
    s.cancel_dispatch(p, again.id).unwrap();
    assert_eq!(claimed(&s).id, after.id);
}

#[test]
fn leaves_tasks_alone_that_somebody_has_begun() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = queued(&s, p, t, Agent::Codex, &[]);
    for state in [Status::InProgress, Status::Waiting] {
        set_task(&s, p, t, state);
        assert_eq!(claim(&s), None);
        assert_eq!(status(&s, p, t), DispatchStatus::Queued);
    }
    set_task(&s, p, t, Status::Done);
    assert_eq!(claim(&s), None);
    let cancelled = latest(&s, p, t).unwrap();
    assert_eq!((cancelled.id, cancelled.status), (d.id, DispatchStatus::Cancelled));
    assert_eq!(cancelled.reason.as_deref(), Some("done_before_start"));
}

#[test]
fn rested_decides_by_the_task() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    set_task(&s, p, t, Status::InProgress);
    assert_eq!(report(&s, d.id, Progress::Rested).status, DispatchStatus::Waiting);
    assert_eq!(report(&s, d.id, Progress::Working).status, DispatchStatus::Running);
    assert_eq!(report(&s, d.id, Progress::Asking).status, DispatchStatus::Waiting);
    set_task(&s, p, t, Status::Done);
    assert_eq!(report(&s, d.id, Progress::Rested).status, DispatchStatus::Finished);
}

#[test]
fn a_repeated_report_changes_nothing() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let d = queued(&s, p, task(&s, p), Agent::Codex, &[]);
    claimed(&s);
    for progress in [Progress::Working, Progress::Asking, Progress::Rested] {
        report(&s, d.id, progress.clone());
        raw.execute("UPDATE dispatches SET updated_at = 'before'", []).unwrap();
        assert_eq!(report(&s, d.id, progress).updated_at, "before");
    }
}

#[test]
fn finishing_asks_the_dispatcher_once() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let (work, review) = finished_work(&s, p);
    assert_eq!(work.status, DispatchStatus::Finished);
    assert_eq!((review.kind, review.work_id), (DispatchKind::Review, Some(work.id)));
    assert_eq!((review.from, review.to), (Agent::Codex, Agent::ClaudeCode));
    assert_eq!((review.status, review.attempts), (DispatchStatus::Queued, 0));
    assert_eq!(review.task_id, work.task_id);

    assert_eq!(s.report_dispatch(work.id, "a", 1, Progress::Rested).unwrap(), None);
    let count: i64 = raw
        .query_row("SELECT count(*) FROM dispatches WHERE kind = 'review'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn review_accepts_or_returns() {
    let (s, p) = store_with_project();
    let (work, review) = finished_work(&s, p);
    // Not running yet.
    assert_invalid(s.review_dispatch(p, verdict(&review, true, "")));
    let review = claimed(&s);
    let stranger = Review { from: Agent::Antigravity, ..verdict(&review, true, "") };
    assert_invalid(s.review_dispatch(p, stranger));
    assert_invalid(s.review_dispatch(p, verdict(&review, false, " ")));
    // Work is not something that can be reviewed.
    assert_invalid(s.review_dispatch(p, verdict(&work, true, "")));

    let returned = s.review_dispatch(p, verdict(&review, false, "add a test")).unwrap();
    assert_eq!((returned.status, returned.accepted), (DispatchStatus::Running, Some(false)));
    assert_eq!(task_state(&s, p, work.task_id), (Status::Todo, Some(Agent::Codex)));
    let listed = s.list_tasks_with_handoff(p, true).unwrap().remove(0);
    let handoff = listed.latest_handoff.unwrap();
    assert_eq!((handoff.from, handoff.to), (Agent::ClaudeCode, Some(Agent::Codex)));
    assert_eq!(handoff.next, "add a test");
    assert_invalid(s.review_dispatch(p, verdict(&review, true, "")));
    assert_invalid(s.accept_dispatch(p, work.id));

    // The review ends with its turn, and nothing starts the work again.
    assert_eq!(report(&s, review.id, Progress::Rested).status, DispatchStatus::Finished);
    assert_eq!(claim(&s), None);
    assert_eq!(latest(&s, p, work.task_id).unwrap().id, review.id);

    let (work, _) = finished_work(&s, p);
    let review = claimed(&s);
    assert_eq!(report(&s, review.id, Progress::Rested).status, DispatchStatus::Waiting);
    let accepted = s.review_dispatch(p, verdict(&review, true, "")).unwrap();
    assert_eq!(accepted.accepted, Some(true));
    assert_eq!(task_state(&s, p, work.task_id).0, Status::Done);
    // The result is on the work too.
    assert_invalid(s.accept_dispatch(p, work.id));
}

#[test]
fn the_user_can_accept() {
    let (s, p) = store_with_project();
    let (work, review) = finished_work(&s, p);
    assert_invalid(s.accept_dispatch(p, review.id));
    let other = s.add_project("q", "/w/q").unwrap().id;
    assert_invalid(s.accept_dispatch(other, work.id));

    let accepted = s.accept_dispatch(p, work.id).unwrap();
    assert_eq!((accepted.id, accepted.accepted), (work.id, Some(true)));
    let review = latest(&s, p, work.task_id).unwrap();
    assert_eq!((review.status, review.accepted), (DispatchStatus::Cancelled, Some(true)));
    assert_eq!(claim(&s), None);
    assert_invalid(s.accept_dispatch(p, work.id));

    // A failed review.
    let (work, _) = finished_work(&s, p);
    let review = claimed(&s);
    report(&s, review.id, failure());
    s.accept_dispatch(p, work.id).unwrap();
    assert_eq!(status(&s, p, work.task_id), DispatchStatus::Cancelled);
    assert_invalid(s.retry_dispatch(p, review.id));

    // A running one goes on, but can no longer change the result.
    let (work, _) = finished_work(&s, p);
    let review = claimed(&s);
    s.accept_dispatch(p, work.id).unwrap();
    assert_eq!(status(&s, p, work.task_id), DispatchStatus::Running);
    assert_invalid(s.review_dispatch(p, verdict(&review, false, "no")));
    assert_eq!(task_state(&s, p, work.task_id).0, Status::Done);
    assert_eq!(report(&s, review.id, Progress::Rested).status, DispatchStatus::Finished);
}

#[test]
fn only_finished_work_can_be_accepted() {
    let (s, p) = store_with_project();
    let d = queued(&s, p, task(&s, p), Agent::Codex, &[]);
    assert_invalid(s.accept_dispatch(p, d.id));
    claimed(&s);
    assert_invalid(s.accept_dispatch(p, d.id));
}

#[test]
fn retry_starts_again() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = queued(&s, p, t, Agent::Codex, &[]);
    assert_invalid(s.retry_dispatch(p, d.id));
    claimed(&s);
    assert_invalid(s.retry_dispatch(p, d.id));
    set_task(&s, p, t, Status::InProgress);
    let failed = report(&s, d.id, failure());
    assert_eq!(
        (failed.status, failed.reason.as_deref()),
        (DispatchStatus::Failed, Some("stopped"))
    );

    let again = s.retry_dispatch(p, d.id).unwrap();
    assert_eq!((again.status, again.attempts), (DispatchStatus::Queued, 1));
    assert_eq!(again.reason.as_deref(), Some("stopped"));
    assert_eq!(task_state(&s, p, t).0, Status::Todo);
    let second = claimed(&s);
    assert_eq!((second.id, second.attempts, second.reason), (d.id, 2, None));

    set_task(&s, p, t, Status::Waiting);
    s.interrupt_runner("a", &[]).unwrap();
    assert_eq!(status(&s, p, t), DispatchStatus::Interrupted);
    assert_eq!(s.retry_dispatch(p, d.id).unwrap().status, DispatchStatus::Queued);
    assert_eq!(task_state(&s, p, t).0, Status::Todo);

    s.cancel_dispatch(p, d.id).unwrap();
    assert_invalid(s.retry_dispatch(p, d.id));
}

#[test]
fn retry_refuses_what_has_moved_on() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let first = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, first.id, failure());

    // The task is done.
    set_task(&s, p, t, Status::Done);
    assert_invalid(s.retry_dispatch(p, first.id));
    set_task(&s, p, t, Status::Todo);

    // Another active one, then a newer one that has run and ended.
    let second = dispatch(&s, p, t, &[]).unwrap();
    assert_invalid(s.retry_dispatch(p, first.id));
    s.allow_dispatch(p, second.id).unwrap();
    claimed(&s);
    report(&s, second.id, failure());
    s.cancel_dispatch(p, second.id).unwrap();
    assert_invalid(s.retry_dispatch(p, first.id));

    // The project is full.
    let t = task(&s, p);
    let full = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, full.id, failure());
    for _ in 0..20 {
        dispatch(&s, p, task(&s, p), &[]).unwrap();
    }
    assert_invalid(s.retry_dispatch(p, full.id));
}

#[test]
fn retrying_a_review_leaves_the_task_done() {
    let (s, p) = store_with_project();
    let (work, _) = finished_work(&s, p);
    let review = claimed(&s);
    report(&s, review.id, failure());
    assert_eq!(s.retry_dispatch(p, review.id).unwrap().status, DispatchStatus::Queued);
    assert_eq!(task_state(&s, p, work.task_id).0, Status::Done);
    assert_eq!(claimed(&s).attempts, 2);
}

#[test]
fn a_review_with_a_result_cannot_end_badly() {
    let (s, p) = store_with_project();
    for end in [End::Failed, End::Stale, End::OwnRunner] {
        let (work, _) = finished_work(&s, p);
        let review = claimed(&s);
        s.review_dispatch(p, verdict(&review, false, "no")).unwrap();
        end_run(&s, review.id, end);
        let ended = latest(&s, p, work.task_id).unwrap();
        assert_eq!((ended.id, ended.status), (review.id, DispatchStatus::Finished), "{end:?}");
        assert_eq!(ended.reason.as_deref(), (end == End::Failed).then_some("stopped"));
        assert_invalid(s.retry_dispatch(p, review.id));
        // The returned work is not reviewed again.
        assert_eq!(claim(&s), None);
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum End {
    Failed,
    Stale,
    OwnRunner,
}

/// Ends the only running dispatch of runner "a" in one of the bad ways.
fn end_run(s: &Store, id: i64, end: End) {
    match end {
        End::Failed => {
            report(s, id, failure());
        }
        End::Stale => assert_eq!(s.interrupt_stale(-1).unwrap(), 1),
        End::OwnRunner => assert_eq!(s.interrupt_runner("a", &[]).unwrap(), 1),
    }
}

#[test]
fn work_that_is_done_is_finished_however_its_run_ends() {
    for end in [End::Failed, End::Stale, End::OwnRunner] {
        let (_dir, s, raw, p) = store_with_raw_access();
        let t = task(&s, p);
        let work = queued(&s, p, t, Agent::Codex, &[]);
        let after = queued(&s, p, task(&s, p), Agent::Antigravity, &[t]);
        assert_eq!(claimed(&s).id, work.id);
        set_task(&s, p, t, Status::Done);
        end_run(&s, work.id, end);
        assert_eq!(s.interrupt_stale(-1).unwrap(), 0);

        let (state, reason): (String, Option<String>) = raw
            .query_row("SELECT status, reason FROM dispatches WHERE id = ?1", [work.id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(state, "finished", "{end:?}");
        assert_eq!(reason.as_deref(), (end == End::Failed).then_some("stopped"));
        let reviews: i64 = raw
            .query_row("SELECT count(*) FROM dispatches WHERE kind = 'review'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(reviews, 1);
        let review = latest(&s, p, t).unwrap();
        assert_eq!((review.work_id, review.status), (Some(work.id), DispatchStatus::Queued));

        // The dependent one waits for the result of the review.
        assert_eq!(claimed(&s).id, review.id);
        assert_eq!(claim(&s), None);
        s.review_dispatch(p, verdict(&review, true, "")).unwrap();
        assert_eq!(claimed(&s).id, after.id);
    }
}

#[test]
fn interrupting_counts_every_run_that_it_ends() {
    let (s, p) = store_with_project();
    let (done, open) = (task(&s, p), task(&s, p));
    queued(&s, p, done, Agent::Codex, &[]);
    queued(&s, p, open, Agent::Antigravity, &[]);
    claimed(&s);
    claimed(&s);
    set_task(&s, p, done, Status::Done);
    assert_eq!(s.interrupt_runner("a", &[]).unwrap(), 2);
    assert_eq!(status(&s, p, done), DispatchStatus::Queued);
    assert_eq!(status(&s, p, open), DispatchStatus::Interrupted);
}

#[test]
fn dispatching_assigns_the_task() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "t", "", Some(Agent::Antigravity)).unwrap().id;
    let events = s.task_events(t).unwrap();
    let d = queued(&s, p, t, Agent::Codex, &[]);
    assert_eq!(task_state(&s, p, t), (Status::Todo, Some(Agent::Codex)));
    assert_eq!(s.task_events(t).unwrap(), events);
    assert_eq!(claimed(&s).id, d.id);

    // A retry assigns it again.
    report(&s, d.id, failure());
    let patch = TaskPatch { assignee: Some(Agent::ClaudeCode), ..Default::default() };
    s.update_task(p, t, patch).unwrap();
    s.retry_dispatch(p, d.id).unwrap();
    assert_eq!(task_state(&s, p, t), (Status::Todo, Some(Agent::Codex)));
    assert_eq!(s.task_events(t).unwrap(), events);
    assert_eq!(claimed(&s).id, d.id);
}

#[test]
fn a_later_handoff_to_another_agent_wins() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let handed_over = queued(&s, p, t, Agent::Codex, &[]);
    let next = queued(&s, p, task(&s, p), Agent::Codex, &[]);
    let handoff = NewHandoff {
        task_id: t,
        from: Agent::ClaudeCode,
        to: Some(Agent::Antigravity),
        done: "d".into(),
        next: "n".into(),
        request: None,
    };
    s.add_handoff(p, handoff).unwrap();

    assert_eq!(claimed(&s).id, next.id);
    let cancelled = latest(&s, p, t).unwrap();
    assert_eq!((cancelled.id, cancelled.status), (handed_over.id, DispatchStatus::Cancelled));
    assert_eq!(cancelled.reason.as_deref(), Some("handed_to:antigravity"));
}

#[test]
fn a_lost_runner_cannot_report() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    assert_eq!(s.interrupt_stale(-1).unwrap(), 1);
    set_task(&s, p, t, Status::Done);
    assert_eq!(s.report_dispatch(d.id, "a", 1, Progress::Rested).unwrap(), None);
    assert_eq!(status(&s, p, t), DispatchStatus::Interrupted);

    set_task(&s, p, t, Status::Todo);
    s.retry_dispatch(p, d.id).unwrap();
    s.claim_dispatch("b").unwrap().unwrap();
    for progress in [Progress::Asking, Progress::Rested, failure()] {
        assert_eq!(s.report_dispatch(d.id, "a", 2, progress).unwrap(), None);
    }
    assert_eq!(status(&s, p, t), DispatchStatus::Running);
}

#[test]
fn only_own_runs_are_interrupted() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let (a, b) = (task(&s, p), task(&s, p));
    queued(&s, p, a, Agent::Codex, &[]);
    queued(&s, p, b, Agent::ClaudeCode, &[]);
    s.claim_dispatch("a").unwrap().unwrap();
    s.claim_dispatch("b").unwrap().unwrap();

    // Only a beat keeps a run from going stale.
    raw.execute("UPDATE dispatches SET seen_at = '2026-01-01T00:00:00.000Z'", []).unwrap();
    s.beat("b").unwrap();
    s.beat("a").unwrap();
    assert_eq!(s.interrupt_stale(60).unwrap(), 0);
    raw.execute("UPDATE dispatches SET seen_at = '2026-01-01T00:00:00.000Z'", []).unwrap();
    s.beat("b").unwrap();
    assert_eq!(s.interrupt_stale(60).unwrap(), 1);
    assert_eq!(status(&s, p, a), DispatchStatus::Interrupted);
    assert_eq!(status(&s, p, b), DispatchStatus::Running);

    assert_eq!(s.interrupt_runner("a", &[]).unwrap(), 0);
    assert_eq!(s.interrupt_runner("b", &[]).unwrap(), 1);
}

#[test]
fn a_runner_keeps_the_runs_that_it_names() {
    let (s, p) = store_with_project();
    let (kept, lost, other) = (task(&s, p), task(&s, p), task(&s, p));
    let first = queued(&s, p, kept, Agent::Codex, &[]);
    queued(&s, p, lost, Agent::Antigravity, &[]);
    queued(&s, p, other, Agent::ClaudeCode, &[]);
    s.claim_dispatch("a").unwrap().unwrap();
    s.claim_dispatch("a").unwrap().unwrap();
    s.claim_dispatch("b").unwrap().unwrap();

    assert_eq!(s.interrupt_runner("a", &[first.id]).unwrap(), 1);
    assert_eq!(status(&s, p, kept), DispatchStatus::Running);
    assert_eq!(status(&s, p, lost), DispatchStatus::Interrupted);
    assert_eq!(status(&s, p, other), DispatchStatus::Running);
}

#[test]
fn progress_and_claims_as_json() {
    let failed: Progress = serde_json::from_str(r#"{"state":"failed","reason":"r"}"#).unwrap();
    assert_eq!(failed, Progress::Failed { reason: "r".into() });
    let rested: Progress = serde_json::from_str(r#"{"state":"rested"}"#).unwrap();
    assert_eq!(rested, Progress::Rested);

    let (s, p) = store_with_project();
    queued(&s, p, task(&s, p), Agent::Codex, &[]);
    let json = serde_json::to_value(claim(&s).unwrap()).unwrap();
    assert_eq!((&json["title"], &json["status"]), (&"t".into(), &"running".into()));
}

#[derive(Debug, Clone, Copy)]
enum Unaccepted {
    Failed,
    Interrupted,
    Cancelled,
    Returned,
}

#[test]
fn the_user_can_accept_any_run_of_a_done_task() {
    use Unaccepted::{Cancelled, Failed, Interrupted, Returned};
    for how in [Failed, Interrupted, Cancelled, Returned] {
        let (s, p) = store_with_project();
        let t = task(&s, p);
        let work = queued(&s, p, t, Agent::Codex, &[]);
        let after = queued(&s, p, task(&s, p), Agent::Antigravity, &[t]);
        assert_eq!(claimed(&s).id, work.id);
        match how {
            Failed => {
                report(&s, work.id, failure());
            }
            Interrupted => assert_eq!(s.interrupt_runner("a", &[]).unwrap(), 1),
            Cancelled => {
                report(&s, work.id, failure());
                s.cancel_dispatch(p, work.id).unwrap();
            }
            Returned => {
                set_task(&s, p, t, Status::Done);
                report(&s, work.id, Progress::Rested);
                let review = claimed(&s);
                s.review_dispatch(p, verdict(&review, false, "no")).unwrap();
                report(&s, review.id, Progress::Rested);
            }
        }
        assert_invalid(s.accept_dispatch(p, work.id));

        // Somebody finishes the task by hand.
        set_task(&s, p, t, Status::Done);
        assert_eq!(claim(&s), None, "{how:?}");
        let accepted = s.accept_dispatch(p, work.id).unwrap();
        assert_eq!(
            (accepted.status, accepted.accepted),
            (DispatchStatus::Finished, Some(true)),
            "{how:?}"
        );
        assert_eq!(latest(&s, p, t).unwrap().accepted, Some(true));
        assert_eq!(claimed(&s).id, after.id, "{how:?}");
        assert_eq!(claim(&s), None);
        assert_invalid(s.accept_dispatch(p, work.id));
    }
}

#[test]
fn only_the_latest_run_can_be_accepted() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    // A row that never ran has nothing to accept.
    let unused = dispatch(&s, p, t, &[]).unwrap();
    s.cancel_dispatch(p, unused.id).unwrap();
    set_task(&s, p, t, Status::Done);
    assert_invalid(s.accept_dispatch(p, unused.id));

    set_task(&s, p, t, Status::Todo);
    let first = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, first.id, failure());
    let second = dispatch(&s, p, t, &[]).unwrap();
    set_task(&s, p, t, Status::Done);
    assert_invalid(s.accept_dispatch(p, first.id));
    // Cancelled before it ran, so the first one counts again.
    s.cancel_dispatch(p, second.id).unwrap();
    s.accept_dispatch(p, first.id).unwrap();
}

#[test]
fn a_queued_retry_of_a_done_task_is_reviewed() {
    let (_dir, s, raw, p) = store_with_raw_access();
    let t = task(&s, p);
    let work = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, work.id, failure());
    s.retry_dispatch(p, work.id).unwrap();
    // The chat of the first attempt finishes the task after all.
    set_task(&s, p, t, Status::Done);
    assert_eq!(claim(&s), None);

    let state: String = raw
        .query_row("SELECT status FROM dispatches WHERE id = ?1", [work.id], |r| r.get(0))
        .unwrap();
    assert_eq!(state, "finished");
    let review = latest(&s, p, t).unwrap();
    assert_eq!((review.work_id, review.status), (Some(work.id), DispatchStatus::Queued));
    assert_eq!(claimed(&s).id, review.id);
    assert_eq!(claim(&s), None);
}

#[test]
fn a_late_report_of_an_earlier_attempt_is_refused() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, d.id, failure());
    s.retry_dispatch(p, d.id).unwrap();
    assert_eq!(claimed(&s).attempts, 2);

    let before = latest(&s, p, t);
    for progress in [Progress::Asking, Progress::Rested, failure()] {
        assert_eq!(s.report_dispatch(d.id, "a", 1, progress).unwrap(), None);
    }
    assert_eq!(latest(&s, p, t), before);
    assert!(s.report_dispatch(d.id, "a", 2, Progress::Asking).unwrap().is_some());
}

#[test]
fn a_handed_over_one_is_cancelled_while_its_agent_is_busy() {
    let (s, p) = store_with_project();
    queued(&s, p, task(&s, p), Agent::Codex, &[]);
    let t = task(&s, p);
    let waiting = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    let patch = TaskPatch { assignee: Some(Agent::Antigravity), ..Default::default() };
    s.update_task(p, t, patch).unwrap();
    assert_eq!(claim(&s), None);
    let cancelled = latest(&s, p, t).unwrap();
    assert_eq!((cancelled.id, cancelled.status), (waiting.id, DispatchStatus::Cancelled));
}

#[test]
fn one_cancelled_before_its_run_does_not_hide_an_older_run() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let first = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, first.id, failure());
    for _ in 0..2 {
        let later = dispatch(&s, p, t, &[]).unwrap();
        assert_eq!(latest(&s, p, t).unwrap().id, later.id);
        s.cancel_dispatch(p, later.id).unwrap();
    }

    assert_eq!(latest(&s, p, t).unwrap().id, first.id);
    assert_eq!(s.retry_dispatch(p, first.id).unwrap().status, DispatchStatus::Queued);
    assert_eq!(latest(&s, p, t).unwrap().id, first.id);
}

#[test]
fn the_newest_one_shows_when_none_has_run() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let first = dispatch(&s, p, t, &[]).unwrap();
    s.cancel_dispatch(p, first.id).unwrap();
    let second = dispatch(&s, p, t, &[]).unwrap();
    s.cancel_dispatch(p, second.id).unwrap();
    assert_eq!(latest(&s, p, t).unwrap().id, second.id);
}

#[test]
fn a_review_outlasts_a_later_dispatch_that_never_ran() {
    let (s, p) = store_with_project();
    let (work, _) = finished_work(&s, p);
    let review = claimed(&s);
    report(&s, review.id, failure());
    set_task(&s, p, work.task_id, Status::Todo);
    let later = dispatch(&s, p, work.task_id, &[]).unwrap();
    s.cancel_dispatch(p, later.id).unwrap();

    assert_eq!(latest(&s, p, work.task_id).unwrap().id, review.id);
    assert_eq!(s.retry_dispatch(p, review.id).unwrap().status, DispatchStatus::Queued);
}

#[test]
fn a_review_waits_until_its_task_is_done_again() {
    let (s, p) = store_with_project();
    let (work, review) = finished_work(&s, p);
    for retried in [false, true] {
        // The user goes on in the chat of the worker.
        for state in [Status::InProgress, Status::Waiting, Status::Todo] {
            set_task(&s, p, work.task_id, state);
            assert_eq!(claim(&s), None, "{state:?}, retried: {retried}");
            assert_eq!(status(&s, p, work.task_id), DispatchStatus::Queued);
        }
        // A later one for the same agent goes first.
        let later = queued(&s, p, task(&s, p), Agent::ClaudeCode, &[]);
        assert_eq!(claimed(&s).id, later.id);
        report(&s, later.id, failure());

        set_task(&s, p, work.task_id, Status::Done);
        assert_eq!(claimed(&s).id, review.id);
        if !retried {
            report(&s, review.id, failure());
            s.retry_dispatch(p, review.id).unwrap();
        }
    }
}

#[test]
fn a_review_accepts_only_a_done_task_but_can_always_return_it() {
    for state in [Status::Todo, Status::InProgress, Status::Waiting] {
        let (s, p) = store_with_project();
        let (work, _) = finished_work(&s, p);
        let after = queued(&s, p, task(&s, p), Agent::Antigravity, &[work.task_id]);
        let review = claimed(&s);
        set_task(&s, p, work.task_id, state);
        let Err(Error::Invalid(message)) = s.review_dispatch(p, verdict(&review, true, "")) else {
            panic!("a task that is {state:?} was accepted");
        };
        assert!(message.contains(state.as_str()), "{message}");
        assert!(message.contains("accept = false"), "{message}");
        assert_eq!(latest(&s, p, work.task_id).unwrap().accepted, None);

        // Done again, it can be accepted.
        set_task(&s, p, work.task_id, Status::Done);
        s.review_dispatch(p, verdict(&review, true, "")).unwrap();
        assert_eq!(claimed(&s).id, after.id);

        let (work, _) = finished_work(&s, p);
        report(&s, review.id, Progress::Rested);
        let review = claimed(&s);
        set_task(&s, p, work.task_id, state);
        s.review_dispatch(p, verdict(&review, false, "add a test")).unwrap();
        assert_eq!(task_state(&s, p, work.task_id), (Status::Todo, Some(Agent::Codex)));
    }
}

#[test]
fn retry_leaves_a_task_alone_that_another_agent_works_on() {
    let (s, p) = store_with_project();
    let t = task(&s, p);
    let d = queued(&s, p, t, Agent::Codex, &[]);
    claimed(&s);
    report(&s, d.id, failure());
    let set = |state, agent| {
        let patch = TaskPatch { status: Some(state), assignee: Some(agent), ..Default::default() };
        s.update_task(p, t, patch).unwrap();
    };
    for state in [Status::InProgress, Status::Waiting] {
        set(state, Agent::Antigravity);
        assert_invalid(s.retry_dispatch(p, d.id));
        assert_eq!(task_state(&s, p, t), (state, Some(Agent::Antigravity)));
        assert_eq!(status(&s, p, t), DispatchStatus::Failed);
    }
    // What its own agent has begun can be tried again.
    set(Status::InProgress, Agent::Codex);
    s.retry_dispatch(p, d.id).unwrap();
    s.cancel_dispatch(p, d.id).unwrap();

    // The work on the task does not concern its review.
    let (work, _) = finished_work(&s, p);
    let review = claimed(&s);
    report(&s, review.id, failure());
    let patch = TaskPatch {
        status: Some(Status::InProgress),
        assignee: Some(Agent::Antigravity),
        ..Default::default()
    };
    s.update_task(p, work.task_id, patch).unwrap();
    s.retry_dispatch(p, review.id).unwrap();
}

/// Fails the first run of a new task `a` that waited for a done task `b`.
fn failed_with_dependency(s: &Store, p: i64) -> (i64, i64, Dispatch) {
    let (a, b) = (task(s, p), task(s, p));
    set_task(s, p, b, Status::Done);
    let first = queued(s, p, a, Agent::Codex, &[b]);
    claimed(s);
    let first = report(s, first.id, failure());
    set_task(s, p, b, Status::Todo);
    (a, b, first)
}

#[test]
fn a_superseded_run_no_longer_forms_a_cycle() {
    let (s, p) = store_with_project();
    let (a, b, _) = failed_with_dependency(&s, p);
    // It can still be retried, and would wait for b again.
    assert_invalid(dispatch(&s, p, b, &[a]));
    let unused = dispatch(&s, p, a, &[]).unwrap();
    s.cancel_dispatch(p, unused.id).unwrap();
    assert_invalid(dispatch(&s, p, b, &[a]));

    dispatch(&s, p, a, &[]).unwrap();
    dispatch(&s, p, b, &[a]).unwrap();
}

#[test]
fn retrying_cannot_bring_back_a_cycle() {
    let (s, p) = store_with_project();
    let (a, b, first) = failed_with_dependency(&s, p);
    let second = dispatch(&s, p, a, &[]).unwrap();
    let other = dispatch(&s, p, b, &[a]).unwrap();
    // The first run of a counts again, but b waits for a now.
    s.cancel_dispatch(p, second.id).unwrap();
    assert_invalid(s.retry_dispatch(p, first.id));
    s.cancel_dispatch(p, other.id).unwrap();
    s.retry_dispatch(p, first.id).unwrap();
}

#[test]
fn a_task_is_deleted_with_its_records_but_not_while_somebody_needs_it() {
    let (s, p) = store_with_project();
    let (first, second) = (task(&s, p), task(&s, p));
    s.set_auto_dispatch(p, true).unwrap();
    dispatch(&s, p, first, &[]).unwrap();
    let waits = dispatch(&s, p, second, &[first]).unwrap();
    assert!(matches!(s.delete_task(p, first), Err(Error::InUse(_))));
    s.cancel_dispatch(p, waits.id).unwrap();
    let run = s.claim_dispatch("me").unwrap().unwrap();
    assert!(matches!(s.delete_task(p, first), Err(Error::InUse(_))));
    assert!(matches!(s.remove_project(p), Err(Error::InUse(_))));
    s.interrupt_runner("me", &[]).unwrap();
    assert_eq!(run.dispatch.task_id, first);
    s.delete_task(p, first).unwrap();
    let left: Vec<_> = s.list_tasks(p, true).unwrap().iter().map(|t| t.id).collect();
    assert_eq!(left, [second]);
    assert!(matches!(s.delete_task(p, first), Err(Error::NotFound(_))));
}

#[test]
fn a_removed_project_leaves_nothing_behind_and_can_be_added_again() {
    let (s, p) = store_with_project();
    let other = s.add_project("other", "/w/other").unwrap().id;
    let kept = task(&s, other);
    let id = task(&s, p);
    dispatch(&s, p, id, &[]).unwrap();
    let path = s.list_projects().unwrap()[0].path.clone();
    s.remove_project(p).unwrap();
    assert_eq!(s.list_projects().unwrap().len(), 1);
    assert_eq!(s.list_tasks(other, true).unwrap()[0].id, kept);
    assert!(matches!(s.remove_project(p), Err(Error::UnknownProject(_))));
    let again = s.add_project("again", &path).unwrap();
    assert!(s.list_tasks(again.id, true).unwrap().is_empty());
    s.rename_project(again.id, " new name ").unwrap();
    assert_eq!(s.list_projects().unwrap()[1].name, "new name");
    assert!(matches!(s.rename_project(again.id, " "), Err(Error::Invalid(_))));
}

/// A task that is finished with a handoff counts like one that is set to done.
#[test]
fn a_handoff_that_finishes_the_task_lets_later_work_start() {
    let (s, p) = store_with_project();
    let (first, second) = (task(&s, p), task(&s, p));
    let work = queued(&s, p, first, Agent::Codex, &[]).id;
    queued(&s, p, second, Agent::Codex, &[first]);
    let claimed = s.claim_dispatch("app").unwrap().unwrap().dispatch;
    assert_eq!(claimed.id, work);
    let handoff = NewHandoff {
        task_id: first,
        from: Agent::Codex,
        to: None,
        done: "d".into(),
        next: String::new(),
        request: None,
    };
    let saved = s.hand_over(p, handoff, Some(Status::Done)).unwrap();
    assert_eq!(saved.status, Some(Status::Done));
    assert_eq!(s.task_events(first).unwrap().last().unwrap().to, Status::Done);
    s.report_dispatch(work, "app", claimed.attempts, Progress::Rested).unwrap().unwrap();
    let review = s.claim_dispatch("app").unwrap().unwrap().dispatch;
    assert_eq!((review.kind, review.task_id), (DispatchKind::Review, first));
    let accepted = Review {
        dispatch_id: review.id,
        from: Agent::ClaudeCode,
        accept: true,
        note: String::new(),
    };
    s.review_dispatch(p, accepted).unwrap();
    s.report_dispatch(review.id, "app", review.attempts, Progress::Rested).unwrap();
    assert_eq!(s.claim_dispatch("app").unwrap().unwrap().dispatch.task_id, second);
}
