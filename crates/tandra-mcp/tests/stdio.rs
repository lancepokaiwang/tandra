use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::Duration;

use serde_json::{Value, json};
use tandra_core::{Progress, Status, Store, TaskPatch};

const PROJECT: &str = "/w/demo";

/// A real `tandra-mcp` process driven with raw JSON-RPC lines.
struct Server {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    next_id: i64,
    init: Value,
}

impl Server {
    fn start(data_dir: &Path) -> Server {
        let mut child = Command::new(env!("CARGO_BIN_EXE_tandra-mcp"))
            .env("TANDRA_DATA_DIR", data_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let (tx, lines) = channel();
        std::thread::spawn(move || {
            for line in stdout.lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let stdin = child.stdin.take();
        let mut server = Server { child, stdin, lines, next_id: 0, init: Value::Null };
        server.init = server.request(
            "initialize",
            json!({
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "test", "version": "0" }
            }),
        );
        server.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        server
    }

    fn send(&mut self, message: Value) {
        writeln!(self.stdin.as_mut().unwrap(), "{message}").unwrap();
    }

    /// Fails if stdout carries anything but JSON-RPC.
    fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        loop {
            let line = self.lines.recv_timeout(Duration::from_secs(20)).expect("no response");
            let message: Value = serde_json::from_str(&line).expect("stdout is not JSON");
            if message["id"] == id {
                return message;
            }
        }
    }

    fn call(&mut self, tool: &str, arguments: Value) -> Value {
        self.request("tools/call", json!({ "name": tool, "arguments": arguments }))
    }

    /// Calls a tool that must succeed and parses its JSON text.
    fn ok(&mut self, tool: &str, arguments: Value) -> Value {
        let r = self.call(tool, arguments);
        assert_ne!(r["result"]["isError"], true, "{r}");
        serde_json::from_str(r["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    /// Closes stdin, as a client does, and waits for a clean exit.
    fn stop(mut self) {
        drop(self.stdin.take());
        assert!(self.child.wait().unwrap().success());
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn data_dir_with_project() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    Store::open(dir.path()).unwrap().add_project("demo", PROJECT).unwrap();
    dir
}

#[test]
fn lists_its_tools() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let r = s.request("tools/list", json!({}));
    let tools = r["result"]["tools"].as_array().unwrap();
    let mut names: Vec<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    names.sort();
    assert_eq!(
        names,
        [
            "add_decision",
            "add_handoff",
            "check_items",
            "create_task",
            "dispatch_task",
            "get_project_context",
            "get_task",
            "list_tasks",
            "pause_task",
            "resume_task",
            "review_dispatch",
            "save_note",
            "save_progress",
            "schedule_message",
            "search_records",
            "stop_scheduled_message",
            "update_task"
        ]
    );
    // Only the user may do these.
    for word in ["allow", "retry", "cancel", "accept", "delete"] {
        assert!(names.iter().all(|name| !name.contains(word)), "{word}");
    }
    for tool in tools {
        let required = tool["inputSchema"]["required"].as_array().unwrap();
        assert!(required.contains(&json!("project_path")), "{tool}");
        assert!(!tool["description"].as_str().unwrap().is_empty());
    }
    let schema = tools.iter().find(|t| t["name"] == "add_handoff").unwrap().to_string();
    for agent in ["claude-code", "codex", "antigravity"] {
        assert!(schema.contains(agent));
    }
}

#[test]
fn introduces_itself_with_instructions() {
    let dir = data_dir_with_project();
    let s = Server::start(dir.path());
    let result = &s.init["result"];
    assert_eq!(result["serverInfo"]["name"], "tandra");
    // Codex may only look at the first 512 characters.
    let head: String = result["instructions"].as_str().unwrap().chars().take(512).collect();
    for word in [
        "get_project_context",
        "in_progress",
        "done",
        "add_handoff",
        "save_progress",
        "project_path",
        "dispatch_task",
        "schedule_message in Tandra's chat window, not sleep, cron or automations.",
    ] {
        assert!(head.contains(word), "{word}");
    }
}

#[test]
fn handoff_roundtrip_across_processes() {
    let dir = data_dir_with_project();
    let mut first = Server::start(dir.path());
    let task = first.ok("create_task", json!({ "project_path": PROJECT, "title": "解析器" }));
    first.ok(
        "add_handoff",
        json!({
            "project_path": PROJECT, "task_id": task["id"], "from": "claude-code",
            "to": "codex", "done": "寫完解析器", "next": "補測試"
        }),
    );
    first.stop();

    let mut second = Server::start(dir.path());
    let context =
        second.ok("get_project_context", json!({ "project_path": format!("{PROJECT}/src") }));
    assert_eq!(context["handoffs"][0]["done"], "寫完解析器");
    assert_eq!(context["handoffs"][0]["next"], "補測試");
    assert_eq!(context["tasks"][0]["assignee"], "codex");
}

#[test]
fn updates_lists_and_decides() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let p = PROJECT;
    let task = s.ok("create_task", json!({ "project_path": p, "title": "a", "assignee": "codex" }));
    let task = s.ok(
        "update_task",
        json!({ "project_path": p, "task_id": task["id"], "title": "b", "status": "done" }),
    );
    assert_eq!((&task["title"], &task["status"]), (&json!("b"), &json!("done")));
    assert_eq!(task["assignee"], "codex");
    assert_eq!(s.ok("list_tasks", json!({ "project_path": p })), json!([]));
    let all = s.ok("list_tasks", json!({ "project_path": p, "include_done": true }));
    assert_eq!(all.as_array().unwrap().len(), 1);
    s.ok("add_decision", json!({ "project_path": p, "content": "c", "reason": "r" }));
    let context = s.ok("get_project_context", json!({ "project_path": p }));
    assert_eq!(context["decisions"][0]["content"], "c");
}

#[test]
fn unknown_project_is_tool_error() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let r = s.call("get_project_context", json!({ "project_path": "/elsewhere" }));
    assert_eq!(r["result"]["isError"], true);
    assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("tandra project add"));
    assert!(s.request("tools/list", json!({}))["result"]["tools"].is_array());
}

#[test]
fn bad_arguments_do_not_stop_the_server() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let r = s.call("create_task", json!({ "title": "no project" }));
    assert!(r["error"].is_object() || r["result"]["isError"] == true, "{r}");
    assert!(s.request("tools/list", json!({}))["result"]["tools"].is_array());
}

#[test]
fn list_tasks_includes_the_latest_handoff() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let task = s.ok("create_task", json!({ "project_path": PROJECT, "title": "a" }));
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT }));
    assert_eq!((&list[0]["title"], &list[0]["latest_handoff"]), (&json!("a"), &Value::Null));
    s.ok(
        "add_handoff",
        json!({
            "project_path": PROJECT, "task_id": task["id"], "from": "codex",
            "done": "d", "next": "n"
        }),
    );
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT }));
    assert_eq!(list[0]["latest_handoff"]["next"], "n");
}

/// Every agent runs its own server process against the same database.
#[test]
fn concurrent_processes_do_not_lock() {
    let dir = data_dir_with_project();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                let mut s = Server::start(dir.path());
                for i in 0..25 {
                    s.ok("create_task", json!({ "project_path": PROJECT, "title": i.to_string() }));
                }
            });
        }
    });
    let mut s = Server::start(dir.path());
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT }));
    assert_eq!(list.as_array().unwrap().len(), 100);
}

/// Cowork may see the project under a path that only exists in its sandbox.
#[cfg(any(windows, target_os = "macos"))]
#[test]
fn sandbox_path_asks_for_the_real_one() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    for path in ["/sessions/abc/mnt/demo", "/mnt/demo", "/home/claude/mnt/demo"] {
        let r = s.call("get_project_context", json!({ "project_path": path }));
        assert_eq!(r["result"]["isError"], true);
        let text = r["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("sandbox") && text.contains(PROJECT), "{text}");
    }
    let r = s.call("get_project_context", json!({ "project_path": "/elsewhere" }));
    assert!(!r.to_string().contains("sandbox"));
}

/// Some clients ignore server instructions, so the tools must explain when to
/// use them.
#[test]
fn tool_descriptions_carry_the_workflow() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let r = s.request("tools/list", json!({}));
    let description = |name: &str| {
        let tools = r["result"]["tools"].as_array().unwrap();
        tools.iter().find(|t| t["name"] == name).unwrap()["description"].to_string()
    };
    assert!(description("get_project_context").contains("before you start"));
    let update = description("update_task");
    assert!(update.contains("in_progress") && update.contains("done"), "{update}");
    assert!(description("add_handoff").contains("before you stop"));
}

/// The window finds the handoff that it has asked for by this code.
#[test]
fn a_handoff_carries_the_code_of_its_request() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let task = s.ok("create_task", json!({ "project_path": PROJECT, "title": "a" }));
    s.ok(
        "add_handoff",
        json!({
            "project_path": PROJECT, "task_id": task["id"], "from": "codex",
            "done": "d", "next": "n", "request": "abc"
        }),
    );
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT }));
    assert_eq!(list[0]["latest_handoff"]["request"], "abc");
}

#[test]
fn dispatch_waits_for_the_user() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let task = s.ok("create_task", json!({ "project_path": PROJECT, "title": "a" }));
    let dispatch = s.ok(
        "dispatch_task",
        json!({
            "project_path": PROJECT, "task_id": task["id"],
            "from": "claude-code", "to": "codex"
        }),
    );
    assert_eq!(dispatch["status"], "pending");
    assert_eq!(dispatch["to"], "codex");
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT }));
    assert_eq!(list[0]["latest_dispatch"]["id"], dispatch["id"]);
    assert_eq!(list[0]["assignee"], "codex");
}

/// Does what the desktop app does until the review of a finished dispatch runs.
/// Returns the id of the review.
fn start_review(data_dir: &Path, work_id: i64) -> i64 {
    finish_work(data_dir, work_id);
    let store = Store::open(data_dir).unwrap();
    store.claim_dispatch("app").unwrap().unwrap().dispatch.id
}

/// Allows, runs and finishes a dispatch, which queues its review.
fn finish_work(data_dir: &Path, work_id: i64) {
    let store = Store::open(data_dir).unwrap();
    let project = store.list_projects().unwrap()[0].id;
    store.allow_dispatch(project, work_id).unwrap();
    let work = store.claim_dispatch("app").unwrap().unwrap().dispatch;
    let done = TaskPatch { status: Some(Status::Done), ..Default::default() };
    store.update_task(project, work.task_id, done).unwrap();
    store.report_dispatch(work.id, "app", work.attempts, Progress::Rested).unwrap().unwrap();
}

#[test]
fn a_returned_review_hands_the_task_back() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let task = s.ok("create_task", json!({ "project_path": PROJECT, "title": "a" }));
    let work = s.ok(
        "dispatch_task",
        json!({
            "project_path": PROJECT, "task_id": task["id"],
            "from": "claude-code", "to": "codex"
        }),
    );
    let review = start_review(dir.path(), work["id"].as_i64().unwrap());

    let result = s.ok(
        "review_dispatch",
        json!({
            "project_path": PROJECT, "dispatch_id": review, "from": "claude-code",
            "accept": false, "note": "補測試"
        }),
    );
    assert_eq!(result["accepted"], false);
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT }));
    assert_eq!(list[0]["status"], "todo");
    assert_eq!(list[0]["latest_handoff"]["next"], "補測試");
}

#[test]
fn an_accepted_review_lets_the_tasks_that_depend_on_the_work_start() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let task = s.ok("create_task", json!({ "project_path": PROJECT, "title": "a" }));
    let other = s.ok("create_task", json!({ "project_path": PROJECT, "title": "b" }));
    let work = s.ok(
        "dispatch_task",
        json!({
            "project_path": PROJECT, "task_id": task["id"],
            "from": "claude-code", "to": "codex"
        }),
    );
    let next = s.ok(
        "dispatch_task",
        json!({
            "project_path": PROJECT, "task_id": other["id"],
            "from": "claude-code", "to": "codex", "depends_on": [task["id"]]
        }),
    );
    let review = start_review(dir.path(), work["id"].as_i64().unwrap());
    let store = Store::open(dir.path()).unwrap();
    let project = store.list_projects().unwrap()[0].id;
    store.allow_dispatch(project, next["id"].as_i64().unwrap()).unwrap();
    // Done is not enough for work that was dispatched.
    assert!(store.claim_dispatch("app").unwrap().is_none());

    let result = s.ok(
        "review_dispatch",
        json!({
            "project_path": PROJECT, "dispatch_id": review, "from": "claude-code",
            "accept": true
        }),
    );
    assert_eq!(result["work_id"], work["id"]);
    assert_eq!(result["accepted"], true);
    let claimed = store.claim_dispatch("app").unwrap().unwrap().dispatch;
    assert_eq!(json!(claimed.id), next["id"]);
}

#[test]
fn dispatch_errors_are_tool_errors() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let task = s.ok("create_task", json!({ "project_path": PROJECT, "title": "a" }));
    let other = s.ok("create_task", json!({ "project_path": PROJECT, "title": "b" }));
    let arguments = json!({
        "project_path": PROJECT, "task_id": task["id"], "from": "claude-code", "to": "codex"
    });
    let work = s.ok("dispatch_task", arguments.clone());
    let fails = |s: &mut Server, tool: &str, arguments: Value, expected: &str| {
        let r = s.call(tool, arguments);
        assert_eq!(r["result"]["isError"], true, "{r}");
        let text = r["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains(expected), "{text}");
    };

    fails(&mut s, "dispatch_task", arguments, "already dispatched");
    let unknown = json!({
        "project_path": PROJECT, "task_id": other["id"], "from": "claude-code", "to": "codex",
        "depends_on": [999]
    });
    fails(&mut s, "dispatch_task", unknown, "999");

    // Finished work whose review has not started yet.
    finish_work(dir.path(), work["id"].as_i64().unwrap());
    let list = s.ok("list_tasks", json!({ "project_path": PROJECT, "include_done": true }));
    let tasks = list.as_array().unwrap();
    let done = tasks.iter().find(|t| t["id"] == task["id"]).unwrap();
    let early = json!({
        "project_path": PROJECT, "dispatch_id": done["latest_dispatch"]["id"], "from": "claude-code",
        "accept": true
    });
    fails(&mut s, "review_dispatch", early, "only a running review");

    assert!(s.request("tools/list", json!({}))["result"]["tools"].is_array());
}

#[test]
fn plans_messages_for_the_window() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let plan = |when: Value| {
        let mut all = json!({ "project_path": PROJECT, "message": " look again " });
        all.as_object_mut().unwrap().extend(when.as_object().unwrap().clone());
        all
    };
    let mut ids = std::collections::HashSet::new();
    for (given, when) in [
        (json!({ "in_minutes": 10 }), json!({ "kind": "in", "minutes": 10 })),
        (
            json!({ "at": "2099-01-02 15:00:30" }),
            json!({ "kind": "at", "time": "2099-01-02T15:00" }),
        ),
        (json!({ "every_minutes": 5 }), json!({ "kind": "every", "minutes": 5 })),
        (
            json!({ "days": [3, 1, 3], "time": "9:05" }),
            json!({ "kind": "weekly", "days": [1, 3], "time": "09:05" }),
        ),
    ] {
        let answer = s.ok("schedule_message", plan(given));
        let id = answer["schedule"]["id"].as_str().unwrap();
        assert!(id.len() == 8 && ids.insert(id.to_string()), "{id}");
        let plan = json!({ "id": id, "message": "look again", "when": when });
        assert_eq!(answer["schedule"], plan);
        assert!(answer["note"].as_str().unwrap().contains("chat window"));
    }
    for (wrong, expected) in [
        (json!({}), "exactly one"),
        (json!({ "in_minutes": 1, "every_minutes": 5 }), "exactly one"),
        (json!({ "in_minutes": 0 }), "in_minutes"),
        (json!({ "every_minutes": 4 }), "at least 5"),
        (json!({ "at": "2099-01-02T15:00Z" }), "local time"),
        (json!({ "at": "2099-13-02T15:00" }), "local time"),
        (json!({ "at": "2020-01-02T15:00" }), "already passed"),
        (json!({ "days": [1] }), "days and time"),
        (json!({ "days": [7], "time": "09:00" }), "0 to 6"),
        (json!({ "days": [], "time": "09:00" }), "0 to 6"),
        (json!({ "days": [1], "time": "24:00" }), "HH:MM"),
        (json!({ "in_minutes": 1, "message": " " }), "message"),
    ] {
        let r = s.call("schedule_message", plan(wrong));
        assert_eq!(r["result"]["isError"], true, "{r}");
        let text = r["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains(expected), "{expected}: {text}");
    }
    let one = s.ok("stop_scheduled_message", json!({ "project_path": PROJECT, "id": "a" }));
    assert_eq!(one["stop"], json!({ "id": "a" }));
    let all = s.ok("stop_scheduled_message", json!({ "project_path": PROJECT }));
    assert_eq!(all["stop"], json!({ "id": null }));
}

/// Tools ask the user before each call that could do harm.
#[test]
fn says_which_tools_do_no_harm() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let r = s.request("tools/list", json!({}));
    let tools = r["result"]["tools"].as_array().unwrap();
    let hints =
        |name: &str| tools.iter().find(|t| t["name"] == name).unwrap()["annotations"].clone();
    for name in ["get_project_context", "get_task", "list_tasks", "search_records"] {
        assert_eq!(hints(name)["readOnlyHint"], true, "{name}");
    }
    let plan = hints("schedule_message");
    assert_eq!(plan["readOnlyHint"], Value::Null);
    assert_eq!((&plan["destructiveHint"], &plan["openWorldHint"]), (&json!(false), &json!(false)));
}

#[test]
fn work_can_be_saved_paused_and_found_again() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let p = PROJECT;
    let task = s.ok(
        "create_task",
        json!({ "project_path": p, "title": "登入頁", "checklist": ["表單", "測試"] }),
    );
    let id = &task["id"];
    let task = s.ok(
        "check_items",
        json!({ "project_path": p, "task_id": id, "items": [task["checklist"][0]["id"]] }),
    );
    assert_eq!(
        (&task["checklist"][0]["done"], &task["checklist"][1]["done"]),
        (&json!(true), &json!(false))
    );
    s.ok(
        "save_progress",
        json!({ "project_path": p, "task_id": id, "from": "codex", "done": "表單好了", "next": "測試", "files": ["a.rs"] }),
    );
    s.ok("pause_task", json!({ "project_path": p, "task_id": id, "reason": "等設計" }));
    let start = json!({ "project_path": p, "task_id": id, "status": "in_progress" });
    let refused = s.call("update_task", start.clone());
    assert_eq!(refused["result"]["isError"], true);
    assert!(refused.to_string().contains("等設計"));
    let note = s.ok(
        "save_note",
        json!({ "project_path": p, "from": "codex", "title": "測試", "content": "用 nextest" }),
    );
    s.stop();

    let mut s = Server::start(dir.path());
    let context = s.ok("get_project_context", json!({ "project_path": p }));
    assert_eq!(context["tasks"][0]["paused"], "等設計");
    assert_eq!(context["progress"][0]["files"], json!(["a.rs"]));
    assert_eq!(context["notes"][0]["content"], "用 nextest");
    let found = s.ok("search_records", json!({ "project_path": p, "query": "測試" }));
    assert_eq!(found.as_array().unwrap().len(), 3);
    let changed = s.ok(
        "save_note",
        json!({ "project_path": p, "from": "codex", "note_id": note["id"], "updated_at": note["updated_at"], "title": "測試", "content": "用 cargo test" }),
    );
    assert_eq!(changed["id"], note["id"]);
    s.ok("resume_task", json!({ "project_path": p, "task_id": id }));
    assert_eq!(s.ok("update_task", start)["status"], "in_progress");
}

#[test]
fn one_task_can_be_read_and_changed_safely() {
    let dir = data_dir_with_project();
    let mut s = Server::start(dir.path());
    let p = PROJECT;
    let task = s.ok(
        "create_task",
        json!({ "project_path": p, "title": "a", "description": "old", "assignee": "codex" }),
    );
    let id = &task["id"];
    s.ok(
        "add_handoff",
        json!({ "project_path": p, "task_id": id, "from": "codex", "done": "d", "next": "n" }),
    );
    let start = json!({ "project_path": p, "task_id": id, "status": "in_progress" });
    assert_eq!(s.ok("update_task", start.clone())["warning"], Value::Null);
    let again = s.ok("update_task", start);
    assert!(again["warning"].as_str().unwrap().contains("codex"), "{again}");

    let mut words = json!({ "project_path": p, "task_id": id, "description": "new" });
    let refused = s.call("update_task", words.clone());
    assert_eq!(refused["result"]["isError"], true);
    let read = s.ok("get_task", json!({ "project_path": p, "task_id": id }));
    assert_eq!((&read["description"], &read["handoffs"][0]["next"]), (&json!("old"), &json!("n")));
    words["updated_at"] = read["updated_at"].clone();
    assert_eq!(s.ok("update_task", words)["description"], "new");
}
