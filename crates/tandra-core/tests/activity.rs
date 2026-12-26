use tandra_core::{ActivityKind, Agent, NewHandoff, Status, Store, TaskPatch};

#[test]
fn activity_joins_all_projects_newest_first() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let one = store.add_project("one", "/w/one").unwrap().id;
    let two = store.add_project("two", "/w/two").unwrap().id;
    // Times have milliseconds, and equal ones would have no order.
    let pause = || std::thread::sleep(std::time::Duration::from_millis(5));

    let task = store.create_task(one, "login", "", None).unwrap().id;
    pause();
    let patch = TaskPatch { status: Some(Status::InProgress), ..Default::default() };
    store.update_task(one, task, patch).unwrap();
    pause();
    let (from, to) = (Agent::ClaudeCode, Some(Agent::Codex));
    let handoff = NewHandoff {
        task_id: task,
        from,
        to,
        done: "api".into(),
        next: "page".into(),
        request: None,
    };
    store.add_handoff(one, handoff).unwrap();
    pause();
    store.add_decision(two, "use sqlite", "one file").unwrap();

    let all = store.activity(10).unwrap();
    let seen: Vec<_> = all.iter().map(|a| (a.project_id, a.title.as_str(), &a.what)).collect();
    let next = "page".to_owned();
    // The handoff also puts the task back to `todo`, which is not news.
    assert_eq!(
        seen,
        [
            (two, "use sqlite", &ActivityKind::Decision { reason: "one file".into() }),
            (one, "login", &ActivityKind::Handoff { from, to, next }),
            (
                one,
                "login",
                &ActivityKind::Status { from: Some(Status::Todo), to: Status::InProgress }
            ),
            (one, "login", &ActivityKind::Status { from: None, to: Status::Todo }),
        ]
    );
    assert_eq!((all[0].task_id, all[1].task_id), (None, Some(task)));
    assert_eq!(store.activity(2).unwrap(), all[..2]);
}

#[test]
fn activity_is_tagged_for_the_window() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let id = store.add_project("one", "/w/one").unwrap().id;
    store.create_task(id, "login", "", None).unwrap();
    let json = serde_json::to_value(&store.activity(1).unwrap()[0]).unwrap();
    assert_eq!(json["kind"], "status");
    assert_eq!((&json["to"], &json["title"]), (&"todo".into(), &"login".into()));
}
