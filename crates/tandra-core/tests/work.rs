use rusqlite::{Connection, params};
use tandra_core::{Agent, Status, Store};

#[test]
fn time_in_progress_adds_up() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let project = store.add_project("p", "/w/p").unwrap().id;
    let task = |title| store.create_task(project, title, "", Some(Agent::Codex)).unwrap().id;
    let (twice, going, untouched) = (task("twice"), task("going"), task("untouched"));
    // Known times in place of those from the clock.
    let db = Connection::open(dir.path().join("tandra.db")).unwrap();
    db.execute("DELETE FROM task_events", []).unwrap();
    let event = |task: i64, to: &str, time: &str| {
        db.execute(
            "INSERT INTO task_events (task_id, from_status, to_status, at) VALUES (?1, 'todo', ?2, ?3)",
            params![task, to, format!("2026-12-01T{time}.000Z")],
        )
        .unwrap();
        db.execute("UPDATE tasks SET status = ?2 WHERE id = ?1", params![task, to]).unwrap();
    };
    event(twice, "in_progress", "10:00:00");
    event(twice, "done", "10:30:00");
    event(twice, "in_progress", "11:00:00");
    event(twice, "waiting", "11:00:05");
    event(twice, "done", "12:00:00");
    event(going, "done", "09:00:00");
    event(going, "in_progress", "12:00:00");

    let work = store.work("2026-12-01T13:00:00.000Z").unwrap();
    let found: Vec<_> =
        work.iter().map(|w| (w.task_id, w.status, w.seconds, w.done_at.as_deref())).collect();
    assert_eq!(
        found,
        [
            (twice, Status::Done, 1805, Some("2026-12-01T12:00:00.000Z")),
            (going, Status::InProgress, 3600, None),
            (untouched, Status::Todo, 0, None),
        ]
    );
    assert_eq!(work[0].assignee, Some(Agent::Codex));
}
