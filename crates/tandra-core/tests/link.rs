mod common;

use common::store_with_project;
use rusqlite::Connection;
use tandra_core::{
    Agent, Dispatch, DispatchKind, DispatchLink, Error, LinkParent, NewDispatch, Progress, Status,
    Store, TaskPatch,
};

/// Dispatches a new task, which then runs.
fn running(s: &Store, p: i64) -> Dispatch {
    let task_id = s.create_task(p, "Login API", "", None).unwrap().id;
    let (from, to) = (Agent::ClaudeCode, Agent::Codex);
    let id = s.dispatch_task(p, NewDispatch { task_id, from, to, depends_on: vec![] }).unwrap().id;
    s.allow_dispatch(p, id).unwrap();
    s.claim_dispatch("w").unwrap().unwrap().dispatch
}

fn link(d: &Dispatch, conversation: &str, parent: Option<&str>) -> DispatchLink {
    let parent = parent.map(|conversation| LinkParent {
        agent: Agent::ClaudeCode,
        conversation: conversation.into(),
    });
    DispatchLink {
        dispatch_id: d.id,
        task_id: d.task_id,
        title: "Login API".into(),
        kind: d.kind,
        agent: d.to,
        conversation: conversation.into(),
        parent,
        // The review begins when the task is done.
        status: if d.kind == DispatchKind::Review { Status::Done } else { Status::Todo },
    }
}

#[test]
fn a_link_names_the_task_the_kind_and_the_parent() {
    let (s, p) = store_with_project();
    let d = running(&s, p);
    s.link_dispatch(p, d.id, 0, "boss").unwrap();
    // It has not begun, so there is nothing to show below the parent.
    assert_eq!(s.dispatch_links(p).unwrap(), []);
    s.link_dispatch(p, d.id, 1, "worker").unwrap();
    assert_eq!(s.dispatch_links(p).unwrap(), [link(&d, "worker", Some("boss"))]);
}

#[test]
fn a_link_tells_how_far_the_task_is() {
    let (s, p) = store_with_project();
    let d = running(&s, p);
    s.link_dispatch(p, d.id, 1, "worker").unwrap();
    for status in [Status::Waiting, Status::Done] {
        let patch = TaskPatch { status: Some(status), ..Default::default() };
        s.update_task(p, d.task_id, patch).unwrap();
        assert_eq!(s.dispatch_links(p).unwrap()[0].status, status);
    }
}

#[test]
fn without_a_known_dispatcher_there_is_no_parent() {
    let (s, p) = store_with_project();
    let d = running(&s, p);
    s.link_dispatch(p, d.id, 1, "worker").unwrap();
    assert_eq!(s.dispatch_links(p).unwrap(), [link(&d, "worker", None)]);
}

#[test]
fn each_attempt_keeps_its_conversation() {
    let (s, p) = store_with_project();
    let d = running(&s, p);
    s.link_dispatch(p, d.id, 1, "first").unwrap();
    s.report_dispatch(d.id, "w", 1, Progress::Failed { reason: "closed".into() }).unwrap();
    s.retry_dispatch(p, d.id).unwrap();
    assert_eq!(s.claim_dispatch("w").unwrap().unwrap().dispatch.attempts, 2);
    s.link_dispatch(p, d.id, 2, "second").unwrap();
    assert_eq!(s.dispatch_links(p).unwrap(), [link(&d, "first", None), link(&d, "second", None)]);
}

#[test]
fn a_review_has_the_parent_of_its_work() {
    let (s, p) = store_with_project();
    let d = running(&s, p);
    s.link_dispatch(p, d.id, 0, "boss").unwrap();
    let done = TaskPatch { status: Some(Status::Done), ..Default::default() };
    s.update_task(p, d.task_id, done).unwrap();
    s.report_dispatch(d.id, "w", 1, Progress::Rested).unwrap();
    let review = s.claim_dispatch("w").unwrap().unwrap().dispatch;
    assert_eq!((review.kind, review.to), (DispatchKind::Review, Agent::ClaudeCode));
    s.link_dispatch(p, review.id, 1, "reviewer").unwrap();
    assert_eq!(s.dispatch_links(p).unwrap(), [link(&review, "reviewer", Some("boss"))]);
}

#[test]
fn the_first_conversation_of_an_attempt_stays() {
    let (s, p) = store_with_project();
    let d = running(&s, p);
    s.link_dispatch(p, d.id, 1, "worker").unwrap();
    s.link_dispatch(p, d.id, 1, "another").unwrap();
    assert_eq!(s.dispatch_links(p).unwrap(), [link(&d, "worker", None)]);
}

#[test]
fn what_does_not_belong_together_is_not_linked() {
    let (s, p) = store_with_project();
    let other = s.add_project("q", "/w/q").unwrap().id;
    let d = running(&s, p);
    let wrong = [
        s.link_dispatch(other, d.id, 1, "worker"),
        s.link_dispatch(p, d.id + 1, 1, "worker"),
        s.link_dispatch(p, d.id, 2, "worker"),
        s.link_dispatch(p, d.id, -1, "worker"),
        s.link_dispatch(p, d.id, 1, " "),
    ];
    for result in wrong {
        assert!(matches!(result, Err(Error::Invalid(_))), "{result:?}");
    }
    assert_eq!(s.dispatch_links(p).unwrap(), []);
    s.link_dispatch(p, d.id, 1, "worker").unwrap();
    assert_eq!(s.dispatch_links(other).unwrap(), []);
}

#[test]
fn records_of_an_earlier_version_get_the_table() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let p = store.add_project("p", "/w/p").unwrap().id;
    let d = running(&store, p);
    drop(store);
    let raw = Connection::open(dir.path().join("tandra.db")).unwrap();
    raw.execute("DROP TABLE dispatch_conversations", []).unwrap();
    drop(raw);
    let store = Store::open(dir.path()).unwrap();
    store.link_dispatch(p, d.id, 1, "worker").unwrap();
    assert_eq!(store.dispatch_links(p).unwrap().len(), 1);
}
