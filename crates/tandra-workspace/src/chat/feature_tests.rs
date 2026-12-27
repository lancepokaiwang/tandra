//! What the tools offer beside the conversation itself.

use serde_json::json;

use super::*;

fn hear(translator: &mut dyn Translator, lines: &[Value]) -> Out {
    let mut out = Out::default();
    lines.iter().for_each(|line| translator.line(line, &mut out));
    out
}

fn act(translator: &mut dyn Translator, act: Act) -> Out {
    let mut out = Out::default();
    translator.act(&act, &mut out);
    out
}

fn sent(translator: &mut dyn Translator, text: &str) -> Out {
    let mut out = Out::default();
    translator.send_typed(text, &mut out);
    out
}

fn asked<'a>(out: &'a Out, subtype: &str) -> &'a Value {
    let one = out.write.iter().find(|line| line["request"]["subtype"] == subtype);
    one.unwrap_or_else(|| panic!("{subtype}: {:?}", out.write))
}

fn answers(request: &Value, response: Value) -> Value {
    json!({"type": "control_response", "response": {"subtype": "success", "request_id": request["request_id"], "response": response}})
}

fn refuses(request: &Value, error: &str) -> Value {
    json!({"type": "control_response", "response": {"subtype": "error", "request_id": request["request_id"], "error": error}})
}

fn anchor(message: Option<&str>, before: Option<&str>, restore: Option<&str>) -> ChatEvent {
    let own = |text: Option<&str>| text.map(Into::into);
    ChatEvent::Anchor { message: own(message), before: own(before), restore: own(restore) }
}

fn claude() -> claude::Claude {
    claude::Claude::new(Vec::new())
}

fn result() -> Value {
    json!({"type": "result", "subtype": "success", "result": "ok"})
}

#[test]
fn claude_tells_how_full_the_conversation_is() {
    let mut claude = claude();
    let out = hear(&mut claude, &[result()]);
    let ask = asked(&out, "get_context_usage");
    assert_eq!(ask["request"]["detail"], "summary");
    let out = hear(&mut claude, &[answers(ask, json!({"totalTokens": 50, "maxTokens": 200}))]);
    assert_eq!(out.events, [ChatEvent::Usage { used: 50, size: 200 }]);
    // An older version does not know the request, which is no problem of the user.
    let out = hear(&mut claude, &[result()]);
    let ask = asked(&out, "get_context_usage").clone();
    assert!(hear(&mut claude, &[refuses(&ask, "Unsupported")]).events.is_empty());
}

#[test]
fn claude_marks_where_a_message_can_be_taken_back() {
    let mut claude = claude();
    let out = sent(&mut claude, "one");
    let first = out.write[0]["uuid"].as_str().unwrap().to_owned();
    assert_eq!(first.len(), 36);
    assert_eq!(out.events, [anchor(None, None, Some(&first))]);
    let says = json!({"type": "assistant", "uuid": "a1", "message": {"id": "m", "content": [{"type": "text", "text": "hi"}]}});
    let helper = json!({"type": "assistant", "uuid": "h1", "parent_tool_use_id": "x", "message": {"id": "n", "content": []}});
    hear(&mut claude, &[says, helper, result()]);
    let out = sent(&mut claude, "two");
    let second = out.write[0]["uuid"].as_str().unwrap();
    assert_ne!(second, first);
    assert_eq!(out.events, [anchor(None, Some("a1"), Some(second))]);
}

#[test]
fn earlier_messages_of_claude_have_their_marks() {
    let line = |kind: &str, uuid: &str, text: &str| json!({"type": kind, "uuid": uuid, "message": {"id": uuid, "content": text}});
    let lines = [
        line("user", "u1", "one"),
        line("assistant", "a1", "hi"),
        line("user", "u2", "<command-name>/x</command-name>"),
        line("user", "u3", "two"),
    ];
    let events = claude::history(&lines);
    let anchors: Vec<_> =
        events.iter().filter(|e| matches!(e, ChatEvent::Anchor { .. })).cloned().collect();
    assert_eq!(
        anchors,
        [anchor(Some("u1-0"), None, Some("u1")), anchor(Some("u3-0"), Some("a1"), Some("u3"))]
    );
    // The next one goes on from there.
    let mut claude = claude::Claude::new(Vec::new()).after(&lines);
    let out = sent(&mut claude, "three");
    assert!(matches!(&out.events[0], ChatEvent::Anchor { before: Some(b), .. } if b == "a1"));
}

#[test]
fn a_part_of_a_conversation_with_claude_can_be_kept() {
    let line = |uuid: &str| json!({"type": "assistant", "uuid": uuid});
    let lines = [line("a1"), line("a2"), line("a3")];
    assert_eq!(claude::upto(&lines, Some("a2")).len(), 2);
    assert_eq!(claude::upto(&lines, None).len(), 3);
    let part = Fork { upto: Some("a2".into()) };
    let args = arguments(Program::Claude, Some("c"), Some(&part));
    assert!(args.ends_with(&["--resume", "c", "--fork-session", "--resume-session-at", "a2"]));
    let all = Fork { upto: None };
    assert!(arguments(Program::Claude, Some("c"), Some(&all)).ends_with(&["c", "--fork-session"]));
    assert!(arguments(Program::Claude, Some("c"), None).ends_with(&["--resume", "c"]));
}

#[test]
fn claude_brings_files_back() {
    let mut claude = claude();
    let out = act(&mut claude, Act::Restore { message: "u".into(), dry: true });
    let ask = asked(&out, "rewind_files");
    assert_eq!(ask["request"]["user_message_id"], "u");
    assert_eq!(ask["request"]["dry_run"], true);
    let files = json!({"canRewind": true, "filesChanged": ["/a"]});
    let restored = |files: &[&str], done, error: Option<&str>| ChatEvent::Restored {
        message: "u".into(),
        dry: !done && error.is_none(),
        files: files.iter().map(|f| f.to_string()).collect(),
        done,
        error: error.map(Into::into),
    };
    let out = hear(&mut claude, &[answers(ask, files)]);
    assert_eq!(out.events, [restored(&["/a"], false, None)]);
    let out = act(&mut claude, Act::Restore { message: "u".into(), dry: false });
    let ask = asked(&out, "rewind_files").clone();
    assert_eq!(
        hear(&mut claude, &[answers(&ask, json!({"canRewind": true}))]).events,
        [restored(&[], true, None)]
    );
    let out = act(&mut claude, Act::Restore { message: "u".into(), dry: false });
    let ask = asked(&out, "rewind_files").clone();
    let no = json!({"canRewind": false, "error": "No checkpoint"});
    assert_eq!(
        hear(&mut claude, &[answers(&ask, no)]).events,
        [restored(&[], false, Some("No checkpoint"))]
    );
}

#[test]
fn claude_answers_beside_the_conversation() {
    let mut claude = claude();
    let aside = || Act::Aside { id: "1".into(), question: "why?".into() };
    let out = act(&mut claude, aside());
    let ask = asked(&out, "side_question");
    assert_eq!(ask["request"]["question"], "why?");
    let out = hear(&mut claude, &[answers(ask, json!({"response": "because"}))]);
    let said = ChatEvent::Aside { id: "1".into(), text: Some("because".into()), error: None };
    assert_eq!(out.events, [said]);
    let ask = asked(&act(&mut claude, aside()), "side_question").clone();
    let out = hear(&mut claude, &[refuses(&ask, "no")]);
    let failed = ChatEvent::Aside { id: "1".into(), text: None, error: Some("no".into()) };
    assert_eq!(out.events, [failed]);
}

#[test]
fn claude_finds_a_name_and_keeps_the_one_of_the_user() {
    let mut claude = claude();
    let out = act(&mut claude, Act::Title { about: "fix it".into() });
    let ask = asked(&out, "generate_session_title");
    assert_eq!(ask["request"]["description"], "fix it");
    let out = hear(&mut claude, &[answers(ask, json!({"title": "The fix"}))]);
    assert_eq!(out.events, [ChatEvent::Titled { title: "The fix".into() }]);
    let out = act(&mut claude, Act::Name { name: "Mine".into() });
    let ask = asked(&out, "rename_session");
    assert_eq!(ask["request"]["title"], "Mine");
    assert!(hear(&mut claude, &[answers(ask, Value::Null)]).events.is_empty());
}

#[test]
fn claude_tells_which_servers_do_not_work() {
    let mut claude = claude();
    let init = |status: &str| json!({"type": "system", "subtype": "init", "session_id": "s", "mcp_servers": [{"name": "a", "status": "connected"}, {"name": "b", "status": status}, {"name": "c", "status": "needs-auth"}]});
    let server = |name: &str, state, error: Option<&str>| Server {
        name: name.into(),
        state,
        error: error.map(Into::into),
        can_connect: true,
    };
    let login = server("c", ServerState::NeedsLogin, None);
    let out = hear(&mut claude, &[init("failed")]);
    let servers = vec![server("b", ServerState::Failed, None), login.clone()];
    assert!(out.events.contains(&ChatEvent::Servers { servers }));
    // Nothing new is not told again.
    assert_eq!(hear(&mut claude, &[init("failed")]).events.len(), 1);
    let out = act(&mut claude, Act::Connect { server: "b".into() });
    let ask = asked(&out, "mcp_reconnect");
    assert_eq!(ask["request"]["serverName"], "b");
    let out = hear(&mut claude, &[refuses(ask, "down")]);
    let ask = asked(&out, "mcp_status");
    let status = json!({"mcpServers": [{"name": "b", "status": "failed", "error": "down"}, {"name": "c", "status": "needs-auth"}]});
    let out = hear(&mut claude, &[answers(ask, status)]);
    let servers = vec![server("b", ServerState::Failed, Some("down")), login];
    assert_eq!(out.events, [ChatEvent::Servers { servers }]);
}

fn steps(all: &[(&str, StepState)]) -> ChatEvent {
    let step = |(text, state): &(&str, StepState)| Step { text: text.to_string(), state: *state };
    ChatEvent::Todo { steps: all.iter().map(step).collect() }
}

const STEPS: [(&str, StepState); 3] =
    [("a", StepState::Done), ("b", StepState::Active), ("c", StepState::Pending)];

#[test]
fn claude_shows_its_list() {
    let todos = json!([{"content": "a", "status": "completed"}, {"content": "b", "status": "in_progress"}, {"content": "c", "status": "pending"}]);
    let line = json!({"type": "assistant", "message": {"id": "m", "content": [{"type": "tool_use", "id": "t", "name": "TodoWrite", "input": {"todos": todos}}]}});
    assert!(hear(&mut claude(), &[line]).events.contains(&steps(&STEPS)));
}

fn codex(fork: Option<Fork>, turns: Value) -> (codex::Codex, Out) {
    let resume = Some("t0".to_owned());
    let mut codex = codex::Codex::new(Path::new("/work"), resume).fork(fork);
    let mut out = hear(&mut codex, &[json!({"id": 1, "result": {}})]);
    let ready = json!({"id": 2, "result": {"model": "m", "thread": {"id": "t", "turns": turns}}});
    out.events = hear(&mut codex, &[ready]).events;
    (codex, out)
}

fn told(method: &str, params: Value) -> Value {
    json!({"method": method, "params": params})
}

#[test]
fn codex_begins_with_a_part_of_a_conversation() {
    let (_, out) = codex(Some(Fork { upto: Some("turn-1".into()) }), json!([]));
    assert_eq!(out.write[1]["method"], "thread/fork");
    assert_eq!(out.write[1]["params"], json!({"threadId": "t0", "lastTurnId": "turn-1"}));
    let (_, out) = codex(Some(Fork { upto: None }), json!([]));
    assert_eq!(out.write[1]["params"], json!({"threadId": "t0"}));
    let (_, out) = codex(None, json!([]));
    assert_eq!(out.write[1]["method"], "thread/resume");
}

#[test]
fn codex_marks_where_a_message_can_be_taken_back() {
    let said = |id: &str| json!({"type": "userMessage", "id": id, "content": [{"type": "text", "text": "x"}]});
    let turns = json!([
        {"id": "1", "items": [said("a"), said("steered")]},
        {"id": "2", "items": [said("b")]},
    ]);
    let (mut codex, out) = codex(None, turns);
    let anchors: Vec<_> =
        out.events.into_iter().filter(|e| matches!(e, ChatEvent::Anchor { .. })).collect();
    assert_eq!(anchors, [anchor(Some("a"), None, None), anchor(Some("b"), Some("1"), None)]);
    let begins = |id: &str| told("turn/started", json!({"threadId": "t", "turn": {"id": id}}));
    let ends = |id: &str| told("turn/completed", json!({"threadId": "t", "turn": {"id": id}}));
    sent(&mut codex, "next");
    assert!(hear(&mut codex, &[begins("3")]).events.contains(&anchor(None, Some("2"), None)));
    // Nobody has written for this one.
    let out = hear(&mut codex, &[ends("3"), begins("4"), ends("4")]);
    assert!(!out.events.iter().any(|e| matches!(e, ChatEvent::Anchor { .. })));
    sent(&mut codex, "last");
    assert!(hear(&mut codex, &[begins("5")]).events.contains(&anchor(None, Some("4"), None)));
}

#[test]
fn codex_tells_how_full_it_is_and_what_it_plans() {
    let (mut codex, _) = codex(None, json!([]));
    let usage = |thread: &str, window: Value| {
        told(
            "thread/tokenUsage/updated",
            json!({"threadId": thread, "turnId": "1", "tokenUsage": {"total": {"totalTokens": 900}, "last": {"totalTokens": 50}, "modelContextWindow": window}}),
        )
    };
    let out =
        hear(&mut codex, &[usage("t", json!(200)), usage("t", Value::Null), usage("h", json!(9))]);
    assert_eq!(out.events, [ChatEvent::Usage { used: 50, size: 200 }]);
    let plan = json!([{"step": "a", "status": "completed"}, {"step": "b", "status": "inProgress"}, {"step": "c", "status": "pending"}]);
    let out = hear(
        &mut codex,
        &[told("turn/plan/updated", json!({"threadId": "t", "turnId": "1", "plan": plan}))],
    );
    assert_eq!(out.events, [steps(&STEPS)]);
}

#[test]
fn codex_answers_beside_the_conversation() {
    let (mut codex, _) = codex(None, json!([]));
    let out = act(&mut codex, Act::Aside { id: "1".into(), question: "why?".into() });
    let params = json!({"threadId": "t", "ephemeral": true, "excludeTurns": true, "sandbox": "read-only", "approvalPolicy": "never"});
    assert_eq!(
        (&out.write[0]["method"], &out.write[0]["params"]),
        (&json!("thread/fork"), &params)
    );
    let id = out.write[0]["id"].clone();
    let out = hear(&mut codex, &[json!({"id": id, "result": {"thread": {"id": "side"}}})]);
    assert_eq!(out.write[0]["method"], "turn/start");
    assert_eq!(out.write[0]["params"]["threadId"], "side");
    assert!(out.write[0]["params"]["input"][0]["text"].as_str().unwrap().contains("why?"));
    let says = json!({"type": "agentMessage", "id": "x", "text": "because"});
    let asks = json!({"id": 7, "method": "item/commandExecution/requestApproval", "params": {"threadId": "side", "command": "rm"}});
    let out = hear(
        &mut codex,
        &[
            told("turn/started", json!({"threadId": "side", "turn": {"id": "s"}})),
            asks,
            told("item/completed", json!({"threadId": "side", "item": says})),
            told(
                "turn/completed",
                json!({"threadId": "side", "turn": {"id": "s", "status": "completed"}}),
            ),
        ],
    );
    assert_eq!(out.write[0]["result"]["decision"], "decline");
    let said = ChatEvent::Aside { id: "1".into(), text: Some("because".into()), error: None };
    assert_eq!(out.events, [said]);
}

#[test]
fn an_answer_of_codex_beside_the_conversation_can_fail() {
    let (mut codex, _) = codex(None, json!([]));
    let failed =
        |error: &str| ChatEvent::Aside { id: "1".into(), text: None, error: Some(error.into()) };
    let ask = |codex: &mut codex::Codex| {
        act(codex, Act::Aside { id: "1".into(), question: "why?".into() }).write[0]["id"].clone()
    };
    let id = ask(&mut codex);
    let out = hear(&mut codex, &[json!({"id": id, "error": {"message": "no"}})]);
    assert_eq!(out.events, [failed("no")]);
    // The fork is there, but the question does not get in.
    let id = ask(&mut codex);
    let out = hear(&mut codex, &[json!({"id": id, "result": {"thread": {"id": "side"}}})]);
    let start = out.write[0]["id"].clone();
    let out = hear(&mut codex, &[json!({"id": start, "error": {"message": "too busy"}})]);
    assert_eq!(out.events, [failed("too busy")]);
    let id = ask(&mut codex);
    hear(&mut codex, &[json!({"id": id, "result": {"thread": {"id": "side"}}})]);
    let ends = json!({"threadId": "side", "turn": {"id": "s", "error": {"message": "no quota"}}});
    assert_eq!(hear(&mut codex, &[told("turn/completed", ends)]).events, [failed("no quota")]);
}

#[test]
fn codex_shows_pictures_names_and_servers() {
    let (mut codex, _) = codex(None, json!([]));
    let item = json!({"type": "imageGeneration", "id": "i", "status": "completed", "result": "", "savedPath": "/a.png"});
    let done = told("item/completed", json!({"threadId": "t", "item": item}));
    assert_eq!(
        hear(&mut codex, &[done]).events,
        [ChatEvent::Picture { id: "i".into(), path: "/a.png".into() }]
    );
    let out = act(&mut codex, Act::Name { name: "Mine".into() });
    assert_eq!(out.write[0]["method"], "thread/name/set");
    assert_eq!(out.write[0]["params"], json!({"threadId": "t", "name": "Mine"}));
    let status = |status: &str, error: Value| {
        told(
            "mcpServer/startupStatus/updated",
            json!({"threadId": null, "name": "a", "status": status, "error": error}),
        )
    };
    let out = hear(&mut codex, &[status("starting", Value::Null), status("failed", json!("down"))]);
    let server = Server {
        name: "a".into(),
        state: ServerState::Failed,
        error: Some("down".into()),
        can_connect: false,
    };
    assert_eq!(out.events, [ChatEvent::Servers { servers: vec![server] }]);
    let out = hear(&mut codex, &[status("ready", Value::Null)]);
    assert_eq!(out.events, [ChatEvent::Servers { servers: Vec::new() }]);
}

#[test]
fn antigravity_forks_and_tells_about_itself() {
    let mut acp =
        acp::Acp::new(Path::new("/work"), Some("s0".into())).fork(Some(Fork { upto: None }));
    let out = hear(&mut acp, &[json!({"id": 1, "result": {}})]);
    assert_eq!(out.write[0]["method"], "session/fork");
    assert_eq!(out.write[0]["params"]["sessionId"], "s0");
    let id = out.write[0]["id"].clone();
    let out = hear(&mut acp, &[json!({"id": id, "result": {"sessionId": "s1"}})]);
    assert_eq!(out.write[0]["method"], "session/load");
    assert_eq!(out.write[0]["params"]["sessionId"], "s1");
    let out = hear(&mut acp, &[json!({"id": 2, "result": {}})]);
    assert!(
        out.events.contains(&ChatEvent::Ready { conversation: Some("s1".into()), model: None })
    );
    let update = |update: Value| json!({"method": "session/update", "params": {"sessionId": "s1", "update": update}});
    let entries = json!([{"content": "a", "status": "completed"}, {"content": "b", "status": "in_progress"}, {"content": "c", "status": "pending"}]);
    let out = hear(
        &mut acp,
        &[
            update(json!({"sessionUpdate": "usage_update", "used": 5, "size": 10})),
            update(json!({"sessionUpdate": "session_info_update", "title": "The fix"})),
            update(json!({"sessionUpdate": "plan", "entries": entries})),
        ],
    );
    let expected = [
        ChatEvent::Usage { used: 5, size: 10 },
        ChatEvent::Titled { title: "The fix".into() },
        steps(&STEPS),
    ];
    assert_eq!(out.events, expected);
}

#[test]
fn a_fork_has_only_the_helpers_that_it_kept() {
    let helper = |id: &str, tool: Option<&str>| PastHelper {
        id: id.into(),
        title: None,
        tool: tool.map(Into::into),
        file: "x".into(),
    };
    let call = |id: &str| json!({"type": "assistant", "uuid": id, "message": {"id": id, "content": [{"type": "tool_use", "id": id, "name": "Agent", "input": {}}]}});
    let all = vec![helper("a", Some("one")), helper("b", Some("two")), helper("c", None)];
    let kept = claude::kept(all, &[call("one")]);
    assert_eq!(kept.iter().map(|one| one.id.as_str()).collect::<Vec<_>>(), ["a"]);
}
