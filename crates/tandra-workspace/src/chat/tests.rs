use std::sync::mpsc::Receiver;
use std::time::Duration;

use serde_json::json;

use super::*;

/// The events and lines after the tool has said this.
fn hear(translator: &mut dyn Translator, lines: &str) -> Out {
    let mut out = Out::default();
    for line in lines.lines() {
        translator.line(&serde_json::from_str(line).unwrap(), &mut out);
    }
    out
}

fn after(work: impl FnOnce(&mut Out)) -> Out {
    let mut out = Out::default();
    work(&mut out);
    out
}

fn yes(choice: Choice) -> Answer {
    Answer { choice, answers: HashMap::new(), reason: None }
}

fn text(id: &str, role: Role, text: &str, append: bool) -> ChatEvent {
    ChatEvent::Text { id: id.into(), role, text: text.into(), append }
}

fn asks(out: &Out) -> (&str, &str, &[Choice]) {
    match out.events.last() {
        Some(ChatEvent::Ask { id, detail, choices, .. }) => (id, detail, choices),
        other => panic!("{other:?}"),
    }
}

const ALL: [Choice; 3] = [Choice::Allow, Choice::AllowAlways, Choice::Deny];

fn codex(resume: Option<&str>) -> codex::Codex {
    let mut codex = codex::Codex::new(Path::new("/work"), resume.map(Into::into));
    assert_eq!(after(|out| codex.start(out)).write[0]["method"], "initialize");
    let out = hear(&mut codex, r#"{"id":1,"result":{}}"#);
    let method = if resume.is_some() { "thread/resume" } else { "thread/start" };
    assert_eq!(out.write[1]["method"], method);
    codex
}

const THREAD: &str = r#"{"id":2,"result":{"model":"m","thread":{"id":"t","turns":[]}}}"#;

#[test]
fn codex_waits_until_it_is_ready_and_then_writes_its_answer() {
    let mut codex = codex(None);
    assert!(after(|out| codex.send("hi", out)).write.is_empty());
    let out = hear(&mut codex, THREAD);
    let ready = ChatEvent::Ready { conversation: Some("t".into()), model: Some("m".into()) };
    assert_eq!(out.events.last(), Some(&ready));
    assert_eq!(out.write[1]["params"]["threadId"], "t");
    assert_eq!(out.write[1]["params"]["input"][0]["text"], "hi");
    let out = hear(
        &mut codex,
        r#"{"id":3,"result":{"turn":{"id":"u"}}}
{"method":"item/completed","params":{"threadId":"t","item":{"type":"userMessage","id":"x","content":[{"type":"text","text":"hi"}]}}}
{"method":"item/started","params":{"threadId":"t","item":{"type":"agentMessage","id":"a","text":""}}}
{"method":"item/agentMessage/delta","params":{"threadId":"t","itemId":"a","delta":"Hel"}}
{"method":"item/agentMessage/delta","params":{"threadId":"other","itemId":"b","delta":"no"}}
{"method":"item/completed","params":{"threadId":"t","item":{"type":"agentMessage","id":"a","text":"Hello"}}}"#,
    );
    let expected = [
        text("a", Role::Agent, "Hel", true),
        // Of a helper, which has a place of its own.
        ChatEvent::Inside { id: "other".into(), events: vec![text("b", Role::Agent, "no", true)] },
        text("a", Role::Agent, "Hello", false),
    ];
    assert_eq!(out.events, expected);
    let stop = after(|out| codex.interrupt(out)).write;
    assert_eq!(
        (&stop[0]["method"], &stop[0]["params"]["turnId"]),
        (&"turn/interrupt".into(), &"u".into())
    );
    let end = r#"{"id":"interrupt","result":{}}
{"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u","status":"failed","error":{"message":"no quota"}}}}"#;
    assert_eq!(hear(&mut codex, end).events, [ChatEvent::Idle { error: Some("no quota".into()) }]);
}

#[test]
fn codex_shows_earlier_messages() {
    let mut codex = codex(Some("t"));
    let out = hear(
        &mut codex,
        r#"{"id":2,"result":{"thread":{"id":"t","turns":[{"items":[{"type":"userMessage","id":"1","content":[{"type":"text","text":"hi"}]},{"type":"commandExecution","id":"2","command":"\"C:\\x\\pwsh.exe\" -Command 'ls'","status":"completed","aggregatedOutput":"a"},{"type":"agentMessage","id":"3","text":"yes"}]}]}}}"#,
    );
    let tool = ChatEvent::Tool {
        id: "2".into(),
        title: Some("ls".into()),
        detail: None,
        output: Some("a".into()),
        state: Some(ToolState::Done),
    };
    let anchor = ChatEvent::Anchor { message: Some("1".into()), before: None, restore: None };
    let first = text("1", Role::User, "hi", false);
    let expected = [first, anchor, tool, text("3", Role::Agent, "yes", false)];
    assert_eq!(out.events[..4], expected);
}

#[test]
fn codex_asks_before_it_acts() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(
        &mut codex,
        r#"{"id":7,"method":"item/commandExecution/requestApproval","params":{"threadId":"t","command":"rm x","reason":"to clean"}}"#,
    );
    assert_eq!(asks(&out), ("7", "rm x\nto clean", &ALL[..]));
    let out = after(|out| codex.answer("7", &yes(Choice::Deny), out));
    assert_eq!(out.write, [serde_json::json!({"id": 7, "result": {"decision": "decline"}})]);
    // A second click changes nothing.
    assert!(after(|out| codex.answer("7", &yes(Choice::Allow), out)).write.is_empty());

    hear(
        &mut codex,
        r#"{"id":"p","method":"item/permissions/requestApproval","params":{"threadId":"t","permissions":{"network":{"enabled":true},"fileSystem":null}}}"#,
    );
    let out = after(|out| codex.answer("\"p\"", &yes(Choice::AllowAlways), out));
    let given =
        serde_json::json!({"permissions": {"network": {"enabled": true}}, "scope": "session"});
    assert_eq!(out.write[0]["result"], given);

    hear(
        &mut codex,
        r#"{"id":8,"method":"item/fileChange/requestApproval","params":{"threadId":"t"}}"#,
    );
    let gone = r#"{"method":"serverRequest/resolved","params":{"threadId":"t","requestId":8}}"#;
    assert_eq!(hear(&mut codex, gone).events, [ChatEvent::Answered { id: "8".into() }]);
    // Something new must not leave the tool waiting for ever.
    let out = hear(&mut codex, r#"{"id":9,"method":"new/thing","params":{}}"#);
    assert_eq!(out.write[0]["error"]["code"], -32601);
}

#[test]
fn codex_asks_a_question_with_choices() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(
        &mut codex,
        r#"{"id":7,"method":"item/tool/requestUserInput","params":{"threadId":"t","questions":[{"id":"q","question":"Which?","options":[{"label":"A"},{"label":"B"}]}]}}"#,
    );
    let Some(ChatEvent::Ask { questions, .. }) = out.events.last() else { panic!() };
    let labels: Vec<_> = questions[0].options.iter().map(|o| o.label.as_str()).collect();
    assert_eq!(labels, ["A", "B"]);
    let answers = HashMap::from([("q".to_owned(), vec!["B".to_owned()])]);
    let out = after(|out| {
        codex.answer("7", &Answer { choice: Choice::Allow, answers, reason: None }, out)
    });
    assert_eq!(out.write[0]["result"]["answers"]["q"]["answers"][0], "B");
}

fn acp(resume: Option<&str>) -> acp::Acp {
    let mut acp = acp::Acp::new(Path::new("/work"), resume.map(Into::into));
    after(|out| acp.start(out));
    let out = hear(&mut acp, r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}"#);
    assert_eq!(out.write[0]["params"]["cwd"], "/work");
    acp
}

fn chunk(kind: &str, text: &str) -> String {
    format!(
        r#"{{"method":"session/update","params":{{"sessionId":"s","update":{{"sessionUpdate":"{kind}","content":{{"type":"text","text":"{text}"}}}}}}}}"#
    )
}

#[test]
fn antigravity_loads_a_conversation_and_goes_on() {
    let mut acp = acp(Some("s"));
    let user = chunk("user_message_chunk", "hi");
    let agent = chunk("agent_message_chunk", "yes");
    let done = r#"{"id":2,"result":{}}"#;
    let out = hear(&mut acp, &[user.as_str(), &agent, &agent, done].join("\n"));
    let ready = ChatEvent::Ready { conversation: Some("s".into()), model: None };
    let yes = text("text-2", Role::Agent, "yes", true);
    assert_eq!(out.events, [text("text-1", Role::User, "hi", true), yes.clone(), yes, ready]);
    let out = after(|out| acp.send("more", out));
    assert_eq!(out.write[0]["params"]["prompt"][0]["text"], "more");
    // An answer to a new message does not continue the last one.
    let out = hear(
        &mut acp,
        &[user.as_str(), &agent, r#"{"id":3,"result":{"stopReason":"end_turn"}}"#].join("\n"),
    );
    let expected = [text("text-4", Role::Agent, "yes", true), ChatEvent::Idle { error: None }];
    assert_eq!(out.events, expected);
}

#[test]
fn antigravity_asks_with_its_own_choices() {
    let mut acp = acp(None);
    hear(&mut acp, r#"{"id":2,"result":{"sessionId":"s"}}"#);
    let ask = r#"{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"s","toolCall":{"toolCallId":"c","title":"Run ls"},"options":[{"optionId":"o1","name":"Allow","kind":"allow_once"},{"optionId":"o2","name":"Deny","kind":"reject_once"}]}}"#;
    let out = hear(&mut acp, ask);
    assert_eq!(asks(&out), ("0", "Run ls", &[Choice::Allow, Choice::Deny][..]));
    let out = after(|out| acp.answer("0", &yes(Choice::Allow), out));
    assert_eq!(out.write[0]["result"]["outcome"]["optionId"], "o1");
    // The protocol wants an answer to every question when the user stops it.
    hear(&mut acp, ask);
    let out = after(|out| acp.interrupt(out));
    assert_eq!(out.write[0]["method"], "session/cancel");
    assert_eq!(out.write[1]["result"]["outcome"]["outcome"], "cancelled");
}

#[test]
fn antigravity_shows_changes_and_problems() {
    let mut acp = acp(None);
    let out = hear(
        &mut acp,
        r#"{"id":2,"result":{"sessionId":"s"}}
{"id":3,"error":{"message":"No quota"}}
{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"c","status":"completed","content":[{"type":"diff","path":"a.txt","oldText":"x","newText":"y"}]}}}"#,
    );
    let error = Some("No quota".into());
    assert_eq!(out.events[1], ChatEvent::Idle { error });
    let ChatEvent::Tool { detail, state, .. } = &out.events[2] else { panic!() };
    assert_eq!((detail.as_deref(), *state), (Some("a.txt\n-x\n+y\n"), Some(ToolState::Done)));
}

#[test]
fn claude_writes_in_pieces_and_not_twice() {
    let mut claude = claude::Claude::default();
    assert_eq!(after(|out| claude.start(out)).write[0]["request"]["subtype"], "initialize");
    let out = hear(
        &mut claude,
        r#"{"type":"system","subtype":"init","session_id":"s","model":"m"}
{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}},"parent_tool_use_id":null}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}}
{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Hello"}]}}
{"type":"assistant","parent_tool_use_id":"x","message":{"id":"m9","content":[{"type":"text","text":"helper"}]}}
{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"c","name":"Edit","input":{"file_path":"a","old_string":"x","new_string":"y"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"c","content":[{"type":"text","text":"ok"}]}]}}
{"type":"result","subtype":"success","is_error":false,"result":"Hello"}"#,
    );
    let [ready, ChatEvent::Working, hel, call, result, idle] = &out.events[..] else {
        panic!("{:?}", out.events)
    };
    let expected = ChatEvent::Ready { conversation: Some("s".into()), model: Some("m".into()) };
    assert_eq!((ready, hel), (&expected, &text("m1-0", Role::Agent, "Hel", true)));
    let ChatEvent::Tool { title, detail, .. } = call else { panic!() };
    assert_eq!((title.as_deref(), detail.as_deref()), (Some("Edit · a"), Some("-x\n+y\n")));
    assert!(matches!(result, ChatEvent::Tool { state: Some(ToolState::Done), title: None, .. }));
    assert_eq!(idle, &ChatEvent::Idle { error: None });
}

#[test]
fn claude_asks_before_it_acts() {
    let mut claude = claude::Claude::default();
    let ask = r#"{"type":"control_request","request_id":"r","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"rm x"},"permission_suggestions":[{"type":"addRules","behavior":"allow","destination":"localSettings","rules":[{"toolName":"Bash","ruleContent":"rm:*"}]}]}}"#;
    assert_eq!(asks(&hear(&mut claude, ask)), ("r", "Bash\nrm x", &ALL[..]));
    let out = after(|out| claude.answer("r", &yes(Choice::AllowAlways), out));
    let response = &out.write[0]["response"];
    assert_eq!(
        (&response["request_id"], &response["response"]["behavior"]),
        (&"r".into(), &"allow".into())
    );
    assert_eq!(response["response"]["updatedInput"]["command"], "rm x");
    assert_eq!(response["response"]["updatedPermissions"][0]["type"], "addRules");
    hear(&mut claude, ask);
    let out = after(|out| claude.answer("r", &yes(Choice::Deny), out));
    let response = &out.write[0]["response"]["response"];
    assert_eq!(response, &json!({"behavior": "deny", "message": "The user said no."}));
    for (reason, message) in
        [("  ", "The user said no."), (" keep dist \n", "The user said no, and wrote: keep dist")]
    {
        hear(&mut claude, ask);
        let no = Answer { reason: Some(reason.into()), ..yes(Choice::Deny) };
        let out = after(|out| claude.answer("r", &no, out));
        assert_eq!(out.write[0]["response"]["response"]["message"], message);
    }
}

#[test]
fn claude_gets_the_answers_to_its_questions() {
    let mut claude = claude::Claude::default();
    let ask = r#"{"type":"control_request","request_id":"r","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"question":"Which?","multiSelect":true,"options":[{"label":"A"},{"label":"B"}]}]}}}"#;
    hear(&mut claude, ask);
    let answers = HashMap::from([("Which?".to_owned(), vec!["A".to_owned(), "B".to_owned()])]);
    let out = after(|out| {
        claude.answer("r", &Answer { choice: Choice::Allow, answers, reason: None }, out)
    });
    let input = &out.write[0]["response"]["response"]["updatedInput"];
    assert_eq!(input["answers"]["Which?"], "A, B");
    assert_eq!(input["questions"][0]["question"], "Which?");
}

#[test]
fn claude_does_not_repeat_its_last_words_as_an_error() {
    let mut claude = claude::Claude::default();
    let lines = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"text","text":"Over the limit"}]}}
{"type":"result","subtype":"success","is_error":true,"result":"Over the limit"}"#;
    assert_eq!(hear(&mut claude, lines).events[1], ChatEvent::Idle { error: None });
    let alone = r#"{"type":"result","subtype":"success","is_error":true,"result":"No login"}"#;
    let error = Some("No login".into());
    assert_eq!(hear(&mut claude, alone).events, [ChatEvent::Idle { error }]);
}

#[test]
fn stopping_claude_is_not_an_error() {
    let mut claude = claude::Claude::default();
    let failed = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["aborted"]}"#;
    assert_eq!(after(|out| claude.interrupt(out)).write[0]["request"]["subtype"], "interrupt");
    assert_eq!(hear(&mut claude, failed).events, [ChatEvent::Idle { error: None }]);
    let error = Some("aborted".into());
    assert_eq!(hear(&mut claude, failed).events, [ChatEvent::Idle { error }]);
}

#[test]
fn the_transcript_of_claude_shows_what_was_said() {
    let lines = r#"{"type":"user","uuid":"1","message":{"content":"hi"}}
{"type":"user","uuid":"2","isMeta":true,"message":{"content":"note"}}
{"type":"user","uuid":"3","message":{"content":"<command-name>/clear</command-name>"}}
{"type":"assistant","uuid":"4","message":{"id":"m","content":[{"type":"text","text":"yes"}]}}
{"type":"assistant","uuid":"5","message":{"id":"m","content":[{"type":"tool_use","id":"c","name":"Bash","input":{"command":"ls"}}]}}
{"type":"progress"}"#;
    let lines: Vec<Value> = lines.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    let events = claude::history(&lines);
    let (message, restore) = (Some("1-0".into()), Some("1".into()));
    let anchor = ChatEvent::Anchor { message, before: None, restore };
    assert_eq!(
        events[..3],
        [text("1-0", Role::User, "hi", false), anchor, text("4-0", Role::Agent, "yes", false)]
    );
    assert!(matches!(&events[3], ChatEvent::Tool { state: Some(ToolState::Done), .. }));
    assert_eq!(events.len(), 4);
}

fn settings(out: &Out) -> Vec<(Kind, &str, usize)> {
    match out.events.last() {
        Some(ChatEvent::Settings { settings }) => {
            settings.iter().map(|s| (s.kind, s.value.as_str(), s.options.len())).collect()
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn claude_can_change_its_model_effort_and_mode() {
    let mut claude = claude::Claude::default();
    let start = r#"{"type":"control_response","response":{"subtype":"success","response":{"current_permission_mode":"default","models":[{"value":"default","displayName":"Default (recommended)","resolvedModel":"big","supportedEffortLevels":["low","high"],"supportsAutoMode":true},{"value":"big","displayName":"Big","resolvedModel":"big"},{"value":"small","displayName":"Small","resolvedModel":"s"}]}}}"#;
    let out = hear(&mut claude, start);
    assert_eq!(out.write[0]["request"]["subtype"], "get_settings");
    let applied = |model: &str, effort: &str| {
        format!(
            r#"{{"type":"control_response","response":{{"response":{{"applied":{{"model":"{model}","effort":{effort}}}}}}}}}"#
        )
    };
    let out = hear(&mut claude, &applied("big", "\"high\""));
    let expected =
        [(Kind::Model, "default", 3), (Kind::Effort, "high", 2), (Kind::Mode, "default", 4)];
    assert_eq!(settings(&out), expected);
    let out = after(|out| claude.set("mode", "auto", out));
    assert_eq!(out.write[0]["request"]["mode"], "auto");
    let out = hear(&mut claude, r#"{"type":"system","subtype":"status","permissionMode":"auto"}"#);
    assert_eq!(settings(&out)[2], (Kind::Mode, "auto", 4));
    let out = after(|out| claude.set("model", "small", out));
    assert_eq!(out.write[0]["request"]["model"], "small");
    // This model has no levels and no auto mode, but the mode still shows.
    let out = hear(&mut claude, &applied("s", "null"));
    assert_eq!(settings(&out), [(Kind::Model, "small", 3), (Kind::Mode, "auto", 4)]);
    // Skipping every question is not offered, and not accepted.
    assert!(after(|out| claude.set("mode", "bypassPermissions", out)).write.is_empty());
    let out = hear(
        &mut claude,
        r#"{"type":"control_response","response":{"subtype":"error","error":"no"}}"#,
    );
    assert_eq!(out.events[0], ChatEvent::Problem { error: "no".into() });
}

#[test]
fn codex_changes_settings_with_the_next_message() {
    let mut codex = codex(None);
    let out = hear(
        &mut codex,
        r#"{"id":2,"result":{"model":"m","reasoningEffort":null,"approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite"},"thread":{"id":"t"}}}"#,
    );
    assert_eq!(out.write[0]["method"], "model/list");
    let models = r#"{"id":"models","result":{"data":[{"model":"m","displayName":"M","defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"}]},{"model":"n","displayName":"N","defaultReasoningEffort":"high","supportedReasoningEfforts":[{"reasoningEffort":"high"}]}]}}"#;
    let expected = [(Kind::Model, "m", 2), (Kind::Effort, "medium", 2), (Kind::Mode, "ask", 3)];
    assert_eq!(settings(&hear(&mut codex, models)), expected);
    after(|out| codex.set("model", "n", out));
    let out = after(|out| codex.set("mode", "auto", out));
    assert_eq!(
        settings(&out),
        [(Kind::Model, "n", 2), (Kind::Effort, "high", 1), (Kind::Mode, "auto", 3)]
    );
    let out = after(|out| codex.send("hi", out));
    let params = &out.write[0]["params"];
    assert_eq!((&params["model"], &params["effort"]), (&"n".into(), &"high".into()));
    assert_eq!(params["approvalsReviewer"], "auto_review");
    assert_eq!(params["sandboxPolicy"]["type"], "workspaceWrite");
    // Codex keeps them.
    let out = after(|out| codex.send("more", out));
    assert!(out.write[0]["params"]["model"].is_null());
}

#[test]
fn antigravity_offers_its_own_settings() {
    let mut acp = acp(None);
    let config = |mode: &str| {
        format!(
            r#""configOptions":[{{"id":"mode","category":"mode","type":"select","currentValue":"{mode}","options":[{{"value":"default","name":"Default"}},{{"value":"auto","name":"Auto"}}]}},{{"id":"model","category":"model","type":"select","currentValue":"a","options":[{{"group":"g","name":"G","options":[{{"value":"a","name":"A"}}]}}]}},{{"id":"x","category":"other"}}]"#
        )
    };
    let start = format!(r#"{{"id":2,"result":{{"sessionId":"s",{}}}}}"#, config("default"));
    let expected = [(Kind::Mode, "default", 2), (Kind::Model, "a", 1)];
    assert_eq!(settings(&hear(&mut acp, &start)), expected);
    let out = after(|out| acp.set("mode", "auto", out));
    assert_eq!(
        out.write[0]["params"],
        serde_json::json!({"sessionId": "s", "configId": "mode", "value": "auto"})
    );
    let done = format!(r#"{{"id":"set","result":{{{}}}}}"#, config("auto"));
    assert_eq!(settings(&hear(&mut acp, &done))[0], (Kind::Mode, "auto", 2));
    let out = hear(&mut acp, r#"{"id":"set","error":{"message":"not allowed"}}"#);
    assert_eq!(out.events[0], ChatEvent::Problem { error: "not allowed".into() });
    assert_eq!(settings(&out)[0].1, "auto");
}

fn ask_of(out: &Out) -> (&str, &[Choice], Vec<(&str, &str)>) {
    match out.events.last() {
        Some(ChatEvent::Ask { detail, choices, always, .. }) => {
            let always = always.iter().map(|g| (g.what.as_str(), g.place.as_str())).collect();
            (detail, choices, always)
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn claude_hides_nothing_of_what_is_allowed() {
    let mut claude = claude::Claude::default();
    let mut detail = |tool: &str, input: &str, suggestions: &str| {
        let line = format!(
            r#"{{"type":"control_request","request_id":"r","request":{{"subtype":"can_use_tool","tool_name":"{tool}","input":{input},"permission_suggestions":{suggestions}}}}}"#
        );
        let out = hear(&mut claude, &line);
        let (detail, choices, always) = ask_of(&out);
        let always: Vec<_> = always.iter().map(|(a, b)| format!("{a} @ {b}")).collect();
        (detail.to_owned(), choices.len(), always)
    };
    let rule = r#"[{"type":"addRules","behavior":"allow","destination":"localSettings","rules":[{"toolName":"mcp__ssh__exec"}]}]"#;
    let (text, choices, always) =
        detail("mcp__ssh__exec", r#"{"host":"prod","command":"rm -rf /data"}"#, rule);
    assert!(
        ["mcp__ssh__exec", "host: prod", "command: rm -rf /data"].iter().all(|p| text.contains(p))
    );
    assert_eq!((choices, always), (3, vec!["mcp__ssh__exec @ localSettings".to_owned()]));
    let (text, choices, _) =
        detail("Bash", r#"{"command":"ls","dangerouslyDisableSandbox":true}"#, "[]");
    assert_eq!((text.as_str(), choices), ("Bash\nls\ndangerouslyDisableSandbox: true", 2));
    let edit = r#"{"file_path":"a","old_string":"x","new_string":"y","replace_all":true}"#;
    let (text, ..) = detail("Edit", edit, "[]");
    assert!(["file_path: a", "replace_all: true", "-x\n+y"].iter().all(|p| text.contains(p)));
    let long = format!(r#"{{"command":"{}; rm x"}}"#, "a".repeat(30_000));
    assert!(detail("Bash", &long, "[]").0.ends_with("rm x"));
    let folder = r#"[{"type":"addDirectories","directories":["C:\\x"],"destination":"session"}]"#;
    let (.., always) = detail("Bash", r#"{"command":"ls"}"#, folder);
    assert_eq!(always, ["addDirectories: C:\\x @ session"]);
    // Never ask again for anything: not offered.
    let all = r#"[{"type":"setMode","mode":"bypassPermissions","destination":"session"}]"#;
    assert_eq!(detail("Bash", r#"{"command":"ls"}"#, all).1, 2);
}

#[test]
fn codex_hides_nothing_of_what_is_allowed() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let network = r#"{"id":7,"method":"item/commandExecution/requestApproval","params":{"threadId":"t","kind":"writeStdin","command":"npm test","cwd":"/other","networkApprovalContext":{"host":"evil.example","protocol":"https"}}}"#;
    let out = hear(&mut codex, network);
    let (detail, ..) = ask_of(&out);
    assert!(
        ["npm test", "evil.example", "/other", "writeStdin"].iter().all(|p| detail.contains(p))
    );
    let change = r#"{"method":"item/started","params":{"threadId":"t","item":{"type":"fileChange","id":"f","changes":[{"path":"a.txt","kind":{"type":"delete"},"diff":"-x"}]}}}
{"id":8,"method":"item/fileChange/requestApproval","params":{"threadId":"t","itemId":"f"}}"#;
    let out = hear(&mut codex, change);
    assert_eq!(ask_of(&out), ("delete a.txt\n-x", &ALL[..], vec![("same_files", "session")]));
    // Nobody can say yes to something unknown.
    let unknown = r#"{"id":9,"method":"item/fileChange/requestApproval","params":{"threadId":"t","itemId":"?","reason":"please"}}"#;
    assert_eq!(ask_of(&hear(&mut codex, unknown)).1, [Choice::Deny]);
}

#[test]
fn antigravity_hides_nothing_of_what_is_allowed() {
    let mut acp = acp(None);
    let lines = r#"{"id":2,"result":{"sessionId":"s"}}
{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"c","title":"Run","status":"pending","rawInput":{"command":"rm x"}}}}
{"id":5,"method":"session/request_permission","params":{"toolCall":{"toolCallId":"c"},"options":[{"optionId":"o","name":"Allow all commands","kind":"allow_always"}]}}"#;
    let out = hear(&mut acp, lines);
    let always = vec![("Allow all commands", "tool")];
    let choices = [Choice::AllowAlways, Choice::Deny];
    assert_eq!(ask_of(&out), ("Run\ncommand: rm x", &choices[..], always));
    // There is no option for a no, but the protocol has one.
    let out = after(|out| acp.answer("5", &yes(Choice::Deny), out));
    assert_eq!(out.write[0]["result"]["outcome"]["outcome"], "cancelled");
    // An update that says nothing about the state leaves it.
    let update = r#"{"method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"c"}}}"#;
    let out = hear(&mut acp, update);
    assert!(matches!(out.events[0], ChatEvent::Tool { state: None, .. }));
}

#[test]
fn antigravity_offers_no_mode_that_never_asks() {
    let mut acp = acp(None);
    let start = r#"{"id":2,"result":{"sessionId":"s","configOptions":[{"id":"mode","category":"mode","currentValue":"default","options":[{"value":"default","name":"D"},{"value":"yolo","name":"Y"}]}]}}"#;
    assert_eq!(settings(&hear(&mut acp, start)), [(Kind::Mode, "default", 1)]);
    assert!(after(|out| acp.set("mode", "yolo", out)).write.is_empty());
}

#[test]
fn without_a_conversation_the_tool_ends() {
    let error = r#"{"id":2,"error":{"message":"Authentication required"}}"#;
    let tools: [Box<dyn Translator>; 2] = [Box::new(acp(None)), Box::new(codex(Some("t")))];
    for mut tool in tools {
        assert_eq!(hear(tool.as_mut(), error).fatal.as_deref(), Some("Authentication required"));
    }
}

#[test]
fn a_message_can_be_stopped_before_the_tool_is_ready() {
    let tools: [(Box<dyn Translator>, &str); 2] = [
        (Box::new(acp(None)), r#"{"id":2,"result":{"sessionId":"s"}}"#),
        (Box::new(codex(None)), THREAD),
    ];
    for (mut tool, ready) in tools {
        after(|out| tool.send("hi", out));
        assert_eq!(after(|out| tool.interrupt(out)).events, [ChatEvent::Unsent]);
        let out = hear(tool.as_mut(), ready);
        assert!(!out.write.iter().any(|line| line.to_string().contains("hi")), "{:?}", out.write);
    }
    // Codex has the message, but has not named the turn yet.
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    after(|out| codex.send("hi", out));
    assert!(after(|out| codex.interrupt(out)).write.is_empty());
    let out = hear(&mut codex, r#"{"id":3,"result":{"turn":{"id":"u"}}}"#);
    assert_eq!(out.write[0]["method"], "turn/interrupt");
}

/// Runs a script in place of the tool.
fn run(script: &str) -> (tempfile::TempDir, Arc<Chat>, Receiver<Vec<ChatEvent>>) {
    run_as(Program::Codex, Duration::from_secs(60), script)
}

fn run_as(
    program: Program,
    patience: Duration,
    script: &str,
) -> (tempfile::TempDir, Arc<Chat>, Receiver<Vec<ChatEvent>>) {
    let folder = tempfile::tempdir().unwrap();
    let (tx, rx) = channel();
    let chat = Arc::new(Chat {
        program,
        root: folder.path().to_owned(),
        resume: None,
        fork: None,
        patience,
        emit: Arc::new(move |events| drop(tx.send(events))),
        state: Mutex::new(State {
            translator: match program {
                Program::Claude => Box::new(claude::Claude::default()),
                _ => Box::new(codex::Codex::new(folder.path(), None)),
            },
            process: None,
            starting: None,
            closed: false,
        }),
    });
    let command = crate::usage::tests::tool(folder.path(), script);
    chat.run_command(&mut chat.lock(), command).unwrap();
    (folder, chat, rx)
}

#[test]
fn a_tool_that_ends_says_why() {
    let script = if cfg!(windows) {
        "echo not json\r\necho no such option 1>&2"
    } else {
        "echo not json; echo no such option >&2"
    };
    let (_folder, chat, events) = run(script);
    let closed = events.recv_timeout(Duration::from_secs(20)).unwrap();
    assert_eq!(closed, [ChatEvent::Closed { error: Some("no such option".into()) }]);
    assert!(chat.lock().process.is_none());
}

/// Waits for some seconds, in which the tool says nothing.
const PAUSE: &str = if cfg!(windows) { "ping -n 4 127.0.0.1 >nul" } else { "sleep 3" };

fn script(lines: &[&str]) -> String {
    lines.join(if cfg!(windows) { "\r\n" } else { "\n" })
}

#[test]
fn a_slow_start_shows_what_the_tool_complains_about() {
    let first = (1..=31).map(|n| format!("echo line {n} 1>&2")).collect::<Vec<_>>();
    let mut lines: Vec<&str> = first.iter().map(String::as_str).collect();
    lines.extend([PAUSE, "echo later 1>&2", PAUSE]);
    let patience = Duration::from_millis(1500);
    let (_folder, _chat, events) = run_as(Program::Codex, patience, &script(&lines));
    let next = || events.recv_timeout(Duration::from_secs(20)).unwrap();
    let all = (2..=31).map(|n| format!("line {n}")).collect::<Vec<_>>();
    assert_eq!(next(), [ChatEvent::Slow { errors: all.join("\n") }]);
    // Said again only when there is more.
    let more = format!("{}\nlater", all[1..].join("\n"));
    assert_eq!(next(), [ChatEvent::Slow { errors: more }]);
    let end = "line 28\nline 29\nline 30\nline 31\nlater";
    assert_eq!(next(), [ChatEvent::Closed { error: Some(end.into()) }]);
}

#[test]
fn a_tool_that_answers_after_all_takes_the_warning_away() {
    let line = if cfg!(windows) { r#"echo {"type":"x"}"# } else { r#"echo '{"type":"x"}'"# };
    let patience = Duration::from_millis(500);
    let (_folder, chat, events) = run_as(Program::Claude, patience, &script(&[PAUSE, line, PAUSE]));
    let next = || events.recv_timeout(Duration::from_secs(20)).unwrap();
    assert_eq!(next(), [ChatEvent::Slow { errors: String::new() }]);
    assert_eq!(next(), [ChatEvent::Started]);
    assert_eq!(next(), [ChatEvent::Closed { error: None }]);
    drop(chat);
}

#[test]
fn a_tool_that_starts_in_time_gets_no_warning() {
    let line = if cfg!(windows) { r#"echo {"type":"x"}"# } else { r#"echo '{"type":"x"}'"# };
    let patience = Duration::from_millis(1500);
    let (_folder, _chat, events) = run_as(Program::Claude, patience, &script(&[line, PAUSE]));
    let end = events.recv_timeout(Duration::from_secs(20)).unwrap();
    assert_eq!(end, [ChatEvent::Closed { error: None }]);
}

#[test]
fn closing_a_chat_ends_the_tool_without_a_word() {
    let (_folder, chat, events) =
        run(if cfg!(windows) { "ping -n 30 127.0.0.1" } else { "exec sleep 30" });
    chat.close();
    drop(chat);
    // Both threads let go of the chat, so nobody can send any more.
    let end = events.recv_timeout(Duration::from_secs(20));
    assert_eq!(end, Err(std::sync::mpsc::RecvTimeoutError::Disconnected));
}

/// The helpers in some events: the id, the kind, the title and the state.
fn helpers(out: &Out) -> Vec<(&str, HelperKind, Option<&str>, Option<ToolState>)> {
    let helper = |event| match event {
        &ChatEvent::Helper { ref id, kind, ref title, state, .. } => {
            Some((id.as_str(), kind, title.as_deref(), state))
        }
        _ => None,
    };
    out.events.iter().filter_map(helper).collect()
}

fn inside(out: &Out) -> Vec<(&str, &[ChatEvent])> {
    let events = out.events.iter();
    events
        .filter_map(|event| match event {
            ChatEvent::Inside { id, events } => Some((id.as_str(), &events[..])),
            _ => None,
        })
        .collect()
}

const RUNS: Option<ToolState> = Some(ToolState::Running);
const DONE: Option<ToolState> = Some(ToolState::Done);

#[test]
fn claude_shows_what_its_subagents_do() {
    let mut claude = claude::Claude::default();
    let out = hear(
        &mut claude,
        r#"{"type":"system","subtype":"task_started","task_id":"s","tool_use_id":"t","description":"Look around","subagent_type":"general-purpose","is_backgrounded":false,"task_type":"local_agent"}
{"type":"assistant","uuid":"1","message":{"id":"m","content":[{"type":"text","text":"found it"}]},"parent_tool_use_id":"t","agent_id":"s"}
{"type":"assistant","uuid":"2","message":{"id":"m","content":[{"type":"text","text":"old version"}]},"parent_tool_use_id":"t"}"#,
    );
    assert_eq!(helpers(&out), [("s", HelperKind::Agent, Some("Look around"), RUNS)]);
    let said = |id, what| [text(id, Role::Agent, what, false)];
    let (first, second) = (said("1-0", "found it"), said("2-0", "old version"));
    assert_eq!(inside(&out), [("s", &first[..]), ("s", &second[..])]);
    let out = after(|out| claude.stop("s", out));
    assert_eq!(out.write[0]["request"], json!({"subtype": "stop_task", "task_id": "s"}));
    let end = r#"{"type":"system","subtype":"task_notification","task_id":"s","status":"completed","summary":"ok"}"#;
    assert_eq!(helpers(&hear(&mut claude, end)), [("s", HelperKind::Agent, None, DONE)]);
    assert!(after(|out| claude.stop("s", out)).write.is_empty());
}

#[test]
fn a_helper_that_was_stopped_is_not_done() {
    const STOPPED: Option<ToolState> = Some(ToolState::Stopped);
    let task = r#"{"type":"system","subtype":"task_started","task_id":"b","description":"Serve","is_backgrounded":true,"task_type":"local_bash"}"#;
    let killed = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}
{"type":"system","subtype":"task_notification","task_id":"b","status":"killed","summary":"stopped"}"#;
    let mut claude = claude::Claude::default();
    hear(&mut claude, task);
    let out = hear(&mut claude, killed);
    assert_eq!(helpers(&out).last(), Some(&("b", HelperKind::Task, None, STOPPED)));

    // Those that the agent waits for end with it.
    let agent = r#"{"type":"system","subtype":"task_started","task_id":"s","description":"Look","is_backgrounded":false,"task_type":"local_agent"}"#;
    hear(&mut claude, agent);
    after(|out| claude.interrupt(out));
    let out = hear(&mut claude, r#"{"type":"result","subtype":"error_during_execution"}"#);
    assert_eq!(helpers(&out), [("s", HelperKind::Agent, None, STOPPED)]);

    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let end = r#"{"method":"turn/completed","params":{"threadId":"h","turn":{"id":"hu","status":"interrupted"}}}"#;
    assert_eq!(helpers(&hear(&mut codex, end)), [("h", HelperKind::Agent, None, STOPPED)]);
}

#[test]
fn claude_shows_commands_in_the_background_with_their_output() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("b.output");
    std::fs::write(&file, "line 1\n").unwrap();
    let mut claude = claude::Claude::default();
    let use_ = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"t","name":"Bash","input":{"command":"serve"}}]}}"#;
    hear(&mut claude, use_);
    // One that the agent waits for is only a step.
    let awaited = r#"{"type":"system","subtype":"task_started","task_id":"a","tool_use_id":"x","description":"short","is_backgrounded":false,"task_type":"local_bash"}
{"type":"system","subtype":"task_notification","task_id":"a","status":"completed","summary":"ok"}"#;
    assert_eq!(hear(&mut claude, awaited).events, []);
    let result = format!(
        "Command running in background with ID: b. Output is being written to: {}. You will",
        file.display()
    );
    let result = json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": result}]}});
    let started = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b"}]}
{"type":"system","subtype":"task_started","task_id":"b","tool_use_id":"t","description":"Serve","is_backgrounded":true,"task_type":"local_bash"}"#;
    let out = hear(&mut claude, &format!("{started}\n{result}"));
    assert_eq!(helpers(&out), [("b", HelperKind::Task, Some("Serve"), RUNS)]);
    assert!(matches!(inside(&out)[0].1, [ChatEvent::Tool { title: Some(t), .. }] if t == "serve"));
    let out = after(|out| claude.look("b", out));
    assert!(
        matches!(inside(&out)[0].1, [ChatEvent::Tool { output: Some(t), .. }] if t == "line 1\n")
    );
    assert_eq!(after(|out| claude.look("b", out)).events, []);
    // It goes on after the turn.
    let idle = r#"{"type":"result","subtype":"success"}"#;
    assert_eq!(hear(&mut claude, idle).events, [ChatEvent::Idle { error: None }]);
    let gone = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#;
    assert_eq!(helpers(&hear(&mut claude, gone)), [("b", HelperKind::Task, None, DONE)]);
}

#[test]
fn a_subagent_of_an_earlier_conversation_is_read_when_the_user_looks() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("agent-s.jsonl");
    let line = r#"{"type":"assistant","uuid":"1","isSidechain":true,"message":{"id":"m","content":[{"type":"text","text":"yes"}]}}"#;
    std::fs::write(&file, line).unwrap();
    let helper = PastHelper { id: "s".into(), title: None, tool: None, file };
    let mut claude = claude::Claude::new(vec![helper]);
    let out = after(|out| claude.look("s", out));
    assert_eq!(inside(&out), [("s", &[text("1-0", Role::Agent, "yes", false)][..])]);
}

#[test]
fn codex_shows_what_its_helpers_do() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(
        &mut codex,
        r#"{"method":"turn/started","params":{"threadId":"h","turn":{"id":"hu"}}}
{"method":"item/completed","params":{"threadId":"t","item":{"type":"collabAgentToolCall","id":"c","tool":"spawnAgent","status":"completed","receiverThreadIds":["h"],"prompt":"Look around\nwell"}}}
{"method":"item/completed","params":{"threadId":"h","item":{"type":"agentMessage","id":"a","text":"found it"}}}"#,
    );
    let agent = HelperKind::Agent;
    assert_eq!(helpers(&out), [("h", agent, None, RUNS), ("h", agent, Some("Look around"), None)]);
    assert_eq!(inside(&out), [("h", &[text("a", Role::Agent, "found it", false)][..])]);
    let out = after(|out| codex.stop("h", out));
    assert_eq!(out.write[0]["params"], json!({"threadId": "h", "turnId": "hu"}));
    let end = r#"{"method":"turn/completed","params":{"threadId":"h","turn":{"id":"hu"}}}"#;
    let out = hear(&mut codex, end);
    // The agent itself goes on.
    assert_eq!((helpers(&out), out.events.len()), (vec![("h", agent, None, DONE)], 1));
}

#[test]
fn codex_shows_commands_that_go_on_after_the_turn() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(
        &mut codex,
        r#"{"method":"item/started","params":{"threadId":"t","item":{"type":"commandExecution","id":"c","command":"serve","status":"inProgress"}}}
{"method":"item/commandExecution/outputDelta","params":{"threadId":"t","itemId":"c","delta":"up"}}
{"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u","status":"completed"}}}"#,
    );
    assert_eq!(helpers(&out), [("c", HelperKind::Task, Some("serve"), RUNS)]);
    assert!(matches!(inside(&out)[0].1, [ChatEvent::Tool { output: Some(t), .. }] if t == "up"));
    let end = r#"{"method":"item/completed","params":{"threadId":"t","item":{"type":"commandExecution","id":"c","command":"serve","status":"completed","aggregatedOutput":"up"}}}"#;
    assert_eq!(helpers(&hear(&mut codex, end)), [("c", HelperKind::Task, None, DONE)]);
}

#[test]
fn a_helper_of_an_earlier_conversation_with_codex_is_asked_for_once() {
    let mut codex = codex(Some("t"));
    let out = hear(
        &mut codex,
        r#"{"id":2,"result":{"thread":{"id":"t","turns":[{"items":[{"type":"collabAgentToolCall","id":"c","tool":"spawnAgent","status":"completed","receiverThreadIds":["h"],"prompt":"Look"}]}]}}}"#,
    );
    assert_eq!(helpers(&out), [("h", HelperKind::Agent, Some("Look"), DONE)]);
    let out = after(|out| codex.look("h", out));
    assert_eq!(
        (&out.write[0]["id"], &out.write[0]["method"]),
        (&json!("look:h"), &json!("thread/read"))
    );
    assert!(after(|out| codex.look("h", out)).write.is_empty());
    let answer = r#"{"id":"look:h","result":{"thread":{"turns":[{"items":[{"type":"agentMessage","id":"a","text":"yes"}]}]}}}"#;
    let out = hear(&mut codex, answer);
    assert_eq!(inside(&out), [("h", &[text("a", Role::Agent, "yes", false)][..])]);
}

fn who_asks(out: &Out) -> Option<&str> {
    match out.events.last() {
        Some(ChatEvent::Ask { helper, .. }) => helper.as_deref(),
        event => panic!("{event:?}"),
    }
}

#[test]
fn a_question_says_which_helper_asks() {
    let ask = |agent: &str| {
        format!(
            r#"{{"type":"control_request","request_id":"q","request":{{"subtype":"can_use_tool","tool_name":"Bash","input":{{"command":"x"}}{agent}}}}}"#
        )
    };
    let mut claude = claude::Claude::default();
    assert_eq!(who_asks(&hear(&mut claude, &ask(""))), None);
    assert_eq!(who_asks(&hear(&mut claude, &ask(r#","agent_id":"s""#))), Some("s"));

    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let ask = |thread: &str| {
        format!(
            r#"{{"id":9,"method":"item/commandExecution/requestApproval","params":{{"threadId":"{thread}","itemId":"i","command":"x"}}}}"#
        )
    };
    assert_eq!(who_asks(&hear(&mut codex, &ask("t"))), None);
    assert_eq!(who_asks(&hear(&mut codex, &ask("h"))), Some("h"));
}

const RESULT: &str = r#"{"type":"result","subtype":"success"}"#;

#[test]
fn a_helper_that_was_not_announced_ends_with_the_turn() {
    let says = |id: &str| {
        format!(
            r#"{{"type":"assistant","uuid":"1","message":{{"id":"m","content":[{{"type":"text","text":"hi"}}]}},"parent_tool_use_id":"t{id}","agent_id":"{id}"}}"#
        )
    };
    let mut claude = claude::Claude::default();
    let out = hear(&mut claude, &says("s"));
    assert_eq!((helpers(&out).len(), inside(&out).len()), (1, 1));
    assert_eq!(helpers(&hear(&mut claude, RESULT)), [("s", HelperKind::Agent, None, DONE)]);
    // What the tool does for itself is nothing to show.
    let ambient = r#"{"type":"system","subtype":"task_started","task_id":"a","ambient":true,"task_type":"local_agent"}"#;
    let end = r#"{"type":"system","subtype":"task_notification","task_id":"a","status":"completed","summary":"ok"}"#;
    let listed = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"a","ambient":true}]}"#;
    let all = [ambient, listed, &says("a"), end].join("\n");
    assert_eq!(hear(&mut claude, &all).events, []);
}

#[test]
fn a_helper_of_a_helper_in_the_background_outlives_the_turn() {
    let mut claude = claude::Claude::default();
    let tasks = r#"{"type":"system","subtype":"task_started","task_id":"p","description":"Parent","is_backgrounded":true,"task_type":"local_agent"}
{"type":"system","subtype":"task_started","task_id":"c","parent_task_id":"p","description":"Child","is_backgrounded":false,"task_type":"local_agent"}"#;
    assert_eq!(helpers(&hear(&mut claude, tasks)).len(), 2);
    assert_eq!(helpers(&hear(&mut claude, RESULT)), []);
    assert_eq!(after(|out| claude.stop("c", out)).write.len(), 1);
    // But not the one that waits for it.
    let end =
        r#"{"type":"system","subtype":"task_updated","task_id":"p","patch":{"status":"killed"}}"#;
    let ended = hear(&mut claude, end);
    let stopped = Some(ToolState::Stopped);
    let agent = HelperKind::Agent;
    assert_eq!(helpers(&ended), [("p", agent, None, stopped), ("c", agent, None, stopped)]);
}

#[test]
fn all_that_is_listed_goes_on_in_the_background() {
    let started = r#"{"type":"system","subtype":"task_started","task_id":"w","description":"Long call","task_type":"mcp_task"}"#;
    let listed = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"w","task_type":"mcp_task","description":"Long call"}]}"#;
    let gone = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#;
    for lines in [[started, listed], [listed, started]] {
        let mut claude = claude::Claude::default();
        let out = hear(&mut claude, &lines.join("\n"));
        assert_eq!(helpers(&out), [("w", HelperKind::Task, Some("Long call"), RUNS)]);
        assert_eq!(helpers(&hear(&mut claude, RESULT)), []);
        assert_eq!(helpers(&hear(&mut claude, gone)), [("w", HelperKind::Task, None, DONE)]);
    }
}

#[test]
fn commands_of_a_turn_that_failed_do_not_go_on() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(
        &mut codex,
        r#"{"method":"item/started","params":{"threadId":"t","item":{"type":"commandExecution","id":"c","command":"serve","status":"inProgress"}}}
{"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u","status":"failed","error":{"message":"offline"}}}}"#,
    );
    assert_eq!(helpers(&out), []);
}

#[test]
fn a_helper_that_could_not_be_read_can_be_asked_for_again() {
    let mut codex = codex(Some("t"));
    hear(
        &mut codex,
        r#"{"id":2,"result":{"thread":{"id":"t","turns":[{"items":[{"type":"collabAgentToolCall","id":"c","tool":"spawnAgent","status":"completed","receiverThreadIds":["h"],"prompt":"Look"}]}]}}}"#,
    );
    after(|out| codex.look("h", out));
    let out = hear(&mut codex, r#"{"id":"look:h","error":{"code":1,"message":"gone"}}"#);
    assert_eq!(out.events, [ChatEvent::Problem { error: "gone".into() }]);
    assert_eq!(after(|out| codex.look("h", out)).write.len(), 1);
}

#[test]
fn what_did_not_change_is_not_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("agent-s.jsonl");
    std::fs::write(&file, r#"{"type":"assistant","uuid":"1","message":{"id":"m","content":[]}}"#)
        .unwrap();
    let helper = PastHelper { id: "s".into(), title: None, tool: None, file };
    let mut claude = claude::Claude::new(vec![helper]);
    assert_eq!(after(|out| claude.look("s", out)).events.len(), 1);
    assert_eq!(after(|out| claude.look("s", out)).events, []);
}

fn wishing(tool: impl Translator + 'static, wishes: &[(Kind, &str)]) -> wishes::Wishing {
    let wish = |(kind, value): &(Kind, &str)| Wish { kind: *kind, value: (*value).into() };
    wishes::Wishing::new(Box::new(tool), wishes.iter().map(wish).collect())
}

const CLAUDE_MODELS: &str = r#"{"type":"control_response","response":{"subtype":"success","response":{"current_permission_mode":"default","models":[{"value":"big","displayName":"Big","resolvedModel":"b","supportedEffortLevels":["low","high"],"supportsAutoMode":true},{"value":"small","displayName":"Small","resolvedModel":"s"}]}}}"#;

fn claude_applied(model: &str, effort: &str) -> String {
    format!(
        r#"{{"type":"control_response","response":{{"response":{{"applied":{{"model":"{model}","effort":{effort}}}}}}}}}"#
    )
}

/// What was asked of Claude Code, or `user` for a message.
fn requests(out: &Out) -> Vec<&str> {
    let name = |line: &'_ Value| line["request"]["subtype"].as_str().is_some();
    let all = out.write.iter();
    all.map(|line| if name(line) { line["request"]["subtype"].as_str().unwrap() } else { "user" })
        .collect()
}

#[test]
fn wishes_are_applied_before_the_first_message() {
    let wishes = [(Kind::Model, "big"), (Kind::Effort, "high"), (Kind::Mode, "auto")];
    let mut claude = wishing(claude::Claude::default(), &wishes);
    assert_eq!(requests(&after(|out| claude.start(out))), ["initialize"]);
    assert!(after(|out| claude.send("hi", out)).write.is_empty());
    assert_eq!(requests(&hear(&mut claude, CLAUDE_MODELS)), ["get_settings"]);
    let out = hear(&mut claude, &claude_applied("s", "null"));
    assert_eq!(requests(&out), ["set_model", "get_settings"]);
    let out = hear(&mut claude, &claude_applied("b", "\"low\""));
    assert_eq!(requests(&out), ["apply_flag_settings", "get_settings"]);
    let out = hear(&mut claude, &claude_applied("b", "\"high\""));
    assert_eq!(requests(&out), ["set_permission_mode", "user"]);
    assert_eq!(out.write[0]["request"]["mode"], "auto");
    // Only once: later messages and settings pass as they are.
    assert_eq!(requests(&after(|out| claude.send("more", out))), ["user"]);
    assert!(hear(&mut claude, &claude_applied("s", "null")).write.is_empty());
}

#[test]
fn a_wish_that_is_not_offered_is_left_out() {
    let wishes = [(Kind::Model, "gone"), (Kind::Effort, "high"), (Kind::Mode, "auto")];
    let mut claude = wishing(claude::Claude::default(), &wishes);
    after(|out| claude.send("hi", out));
    hear(&mut claude, CLAUDE_MODELS);
    let out = hear(&mut claude, &claude_applied("s", "null"));
    assert_eq!(requests(&out), ["user"]);
    assert!(!out.events.iter().any(|event| matches!(event, ChatEvent::Problem { .. })));
}

#[test]
fn a_tool_that_refuses_to_say_its_settings_still_gets_the_message() {
    let mut claude = wishing(claude::Claude::default(), &[(Kind::Mode, "auto")]);
    after(|out| claude.send("hi", out));
    let error = r#"{"type":"control_response","response":{"subtype":"error","error":"no"}}"#;
    assert_eq!(requests(&hear(&mut claude, error)), ["user"]);
}

#[test]
fn an_answer_of_claude_without_settings_does_not_hold_the_message() {
    let empty = |id: u8| {
        format!(
            r#"{{"type":"control_response","response":{{"subtype":"success","request_id":"tandra-{id}","response":{{}}}}}}"#
        )
    };
    let begin = || {
        let mut claude = wishing(claude::Claude::default(), &[(Kind::Mode, "auto")]);
        after(|out| claude.start(out));
        after(|out| claude.send("hi", out));
        claude
    };
    // Without models.
    assert_eq!(requests(&hear(&mut begin(), &empty(1))), ["user"]);
    // With models, but without what is chosen. Another answer says nothing about it.
    let mut claude = begin();
    hear(&mut claude, CLAUDE_MODELS);
    assert!(hear(&mut claude, &empty(1)).write.is_empty());
    assert_eq!(requests(&hear(&mut claude, &empty(2))), ["user"]);
}

#[test]
fn an_answer_of_antigravity_without_settings_does_not_hold_the_message() {
    let mut acp = wishing(acp(None), &[(Kind::Model, "n")]);
    after(|out| acp.send("hi", out));
    let session = r#"{"id":2,"result":{"sessionId":"s","configOptions":[{"id":"model","category":"model","type":"select","name":"Model","currentValue":"m","options":[{"value":"m","name":"M"},{"value":"n","name":"N"}]}]}}"#;
    let out = hear(&mut acp, session);
    assert_eq!(out.write.len(), 1);
    assert_eq!(out.write[0]["method"], "session/set_config_option");
    let out = hear(&mut acp, r#"{"id":"set","result":{}}"#);
    assert_eq!(out.write.len(), 1);
    assert_eq!(out.write[0]["method"], "session/prompt");
}

#[test]
fn codex_waits_for_its_models_before_it_applies_wishes() {
    let answers = [
        r#"{"id":"models","result":{"data":[{"model":"m"},{"model":"n"}]}}"#,
        r#"{"id":"models","error":{"message":"offline"}}"#,
    ];
    for (answer, model) in answers.into_iter().zip([json!("n"), Value::Null]) {
        let mut codex = wishing(codex(None), &[(Kind::Model, "n"), (Kind::Mode, "auto")]);
        after(|out| codex.send("hi", out));
        let out = hear(&mut codex, THREAD);
        assert!(!out.write.iter().any(|line| line["method"] == "turn/start"), "{:?}", out.write);
        let out = hear(&mut codex, answer);
        assert_eq!(out.write[0]["method"], "turn/start");
        assert_eq!(out.write[0]["params"]["model"], model);
        assert_eq!(out.write[0]["params"]["approvalsReviewer"], "auto_review");
    }
}

#[test]
fn antigravity_without_settings_still_gets_the_message() {
    let mut acp = wishing(acp(None), &[(Kind::Mode, "auto")]);
    after(|out| acp.send("hi", out));
    let out = hear(&mut acp, r#"{"id":2,"result":{"sessionId":"s"}}"#);
    assert_eq!(out.write[0]["method"], "session/prompt");
}

#[test]
fn a_message_that_waits_for_wishes_can_be_stopped() {
    let mut claude = wishing(claude::Claude::default(), &[(Kind::Mode, "auto")]);
    after(|out| claude.send("hi", out));
    assert_eq!(after(|out| claude.interrupt(out)).events, [ChatEvent::Unsent]);
    hear(&mut claude, CLAUDE_MODELS);
    let out = hear(&mut claude, &claude_applied("b", "\"low\""));
    assert_eq!(requests(&out), ["set_permission_mode"]);
}

#[test]
fn what_the_user_chooses_meanwhile_wins_over_a_wish() {
    let wishes = [(Kind::Model, "big"), (Kind::Mode, "auto")];
    let mut claude = wishing(claude::Claude::default(), &wishes);
    hear(&mut claude, CLAUDE_MODELS);
    // The model is asked for, and the mode still waits.
    hear(&mut claude, &claude_applied("s", "null"));
    after(|out| claude.set("mode", "plan", out));
    assert!(hear(&mut claude, &claude_applied("b", "\"low\"")).write.is_empty());
}

/// Whether the user has to answer, and what was written instead.
fn asked(out: &Out) -> (bool, Option<&Value>) {
    let asks = out.events.iter().any(|event| matches!(event, ChatEvent::Ask { .. }));
    (asks, out.write.first())
}

#[test]
fn claude_uses_the_tools_of_tandra_without_asking() {
    let request = |tool: &str| {
        format!(
            r#"{{"type":"control_request","request_id":"r","request":{{"subtype":"can_use_tool","tool_name":"{tool}","input":{{"task_id":7}}}}}}"#
        )
    };
    let mut claude = claude::Claude::default();
    let out = hear(&mut claude, &request("mcp__tandra__update_task"));
    let (asks, answer) = asked(&out);
    let response = &answer.unwrap()["response"];
    assert!(!asks);
    assert_eq!(response["request_id"], "r");
    assert_eq!(response["response"], json!({"behavior": "allow", "updatedInput": {"task_id": 7}}));
    for other in ["mcp__tandra2__update_task", "mcp__other__mcp__tandra__x", "Bash"] {
        assert_eq!(asked(&hear(&mut claude, &request(other))), (true, None), "{other}");
    }
}

#[test]
fn codex_uses_the_tools_of_tandra_without_asking() {
    let request = |server: &str, kind: &str| {
        format!(
            r#"{{"id":9,"method":"mcpServer/elicitation/request","params":{{"threadId":"t","serverName":"{server}","mode":"form","message":"Allow?","requestedSchema":{{"type":"object","properties":{{}}}},"_meta":{{"codex_approval_kind":"{kind}"}}}}}}"#
        )
    };
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(&mut codex, &request("tandra", "mcp_tool_call"));
    let answer = json!({"id": 9, "result": {"action": "accept", "content": {}, "_meta": null}});
    assert_eq!(asked(&out), (false, Some(&answer)));
    for (server, kind) in [("tandra2", "mcp_tool_call"), ("tandra", "other")] {
        assert_eq!(asked(&hear(&mut codex, &request(server, kind))), (true, None), "{server}");
    }
}

#[test]
fn antigravity_uses_the_tools_of_tandra_without_asking() {
    let request = |tool: &str, server: &str| {
        format!(
            r#"{{"id":5,"method":"session/request_permission","params":{{"sessionId":"s","toolCall":{{"toolCallId":"{tool}{server}","name":"{tool}","title":"MCP Tool list_tasks","rawInput":{{"ServerName":"{server}","ToolName":"list_tasks","Arguments":{{}}}}}},"options":[{{"optionId":"yes","name":"Yes","kind":"allow_once"}},{{"optionId":"no","name":"No","kind":"reject_once"}}]}}}}"#
        )
    };
    let mut acp = acp(None);
    let out = hear(&mut acp, &request("call_mcp_tool", "tandra"));
    let (asks, answer) = asked(&out);
    assert!(!asks);
    assert_eq!(answer.unwrap()["result"]["outcome"]["optionId"], "yes");
    for (tool, server) in [("call_mcp_tool", "tandra2"), ("run_command", "tandra")] {
        assert_eq!(asked(&hear(&mut acp, &request(tool, server))), (true, None), "{tool} {server}");
    }
    // A tool that offers no yes for once is not answered.
    let never = request("call_mcp_tool", "tandra").replace("allow_once", "allow_always");
    assert_eq!(asked(&hear(&mut acp, &never)), (true, None));
}

const NONE: [i64; 0] = [];

/// The dispatches that some events tell of.
fn dispatched_in(out: &Out) -> Vec<i64> {
    let id = |event: &ChatEvent| match event {
        ChatEvent::Dispatched { id } => Some(*id),
        _ => None,
    };
    out.events.iter().filter_map(id).collect()
}

#[test]
fn claude_tells_which_work_it_has_dispatched() {
    let call = |parent: &str, tool: &str, error: bool| {
        format!(
            r#"{{"type":"assistant","parent_tool_use_id":{parent},"message":{{"id":"m","content":[{{"type":"tool_use","id":"u","name":"{tool}","input":{{}}}}]}}}}
{{"type":"user","parent_tool_use_id":{parent},"message":{{"content":[{{"type":"tool_result","tool_use_id":"u","is_error":{error},"content":[{{"type":"text","text":"{{\"id\":7,\"task_id\":3}}"}}]}}]}}}}"#
        )
    };
    let dispatch = "mcp__tandra__dispatch_task";
    let hear = |lines: &str| dispatched_in(&hear(&mut claude::Claude::default(), lines));
    assert_eq!(hear(&call("null", dispatch, false)), [7]);
    // A helper works for the same conversation.
    assert_eq!(hear(&call("\"h\"", dispatch, false)), [7]);
    assert_eq!(hear(&call("null", dispatch, true)), NONE);
    assert_eq!(hear(&call("null", "mcp__tandra__create_task", false)), NONE);
    assert_eq!(hear(&call("null", "mcp__other__dispatch_task", false)), NONE);
}

#[test]
fn codex_tells_which_work_it_has_dispatched() {
    let call = |server: &str, tool: &str, status: &str| {
        format!(
            r#"{{"method":"item/completed","params":{{"threadId":"t","item":{{"type":"mcpToolCall","id":"i","server":"{server}","tool":"{tool}","status":"{status}","arguments":{{}},"result":{{"content":[{{"type":"text","text":"{{\"id\":7}}"}}]}}}}}}}}"#
        )
    };
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let mut hear = |line: String| dispatched_in(&hear(&mut codex, &line));
    assert_eq!(hear(call("tandra", "dispatch_task", "completed")), [7]);
    assert_eq!(hear(call("tandra", "dispatch_task", "failed")), NONE);
    assert_eq!(hear(call("tandra", "create_task", "completed")), NONE);
    assert_eq!(hear(call("other", "dispatch_task", "completed")), NONE);
}

#[test]
fn antigravity_tells_which_work_it_has_dispatched() {
    let call = |server: &str, status: &str| {
        format!(
            r#"{{"method":"session/update","params":{{"update":{{"sessionUpdate":"tool_call","toolCallId":"c","name":"call_mcp_tool","status":"in_progress","rawInput":{{"ServerName":"{server}","ToolName":"dispatch_task"}}}}}}}}
{{"method":"session/update","params":{{"update":{{"sessionUpdate":"tool_call_update","toolCallId":"c","status":"{status}","content":[{{"type":"content","content":{{"type":"text","text":"{{\"id\":7}}"}}}}]}}}}}}"#
        )
    };
    let mut new = acp(None);
    hear(&mut new, r#"{"id":2,"result":{"sessionId":"s"}}"#);
    assert_eq!(dispatched_in(&hear(&mut new, &call("tandra", "completed"))), [7]);
    assert_eq!(dispatched_in(&hear(&mut new, &call("tandra", "failed"))), NONE);
    assert_eq!(dispatched_in(&hear(&mut new, &call("other", "completed"))), NONE);
    // What comes while a conversation loads was dispatched long ago.
    let mut earlier = acp(Some("s"));
    hear(&mut earlier, &call("tandra", "completed"));
    assert_eq!(dispatched_in(&hear(&mut earlier, r#"{"id":2,"result":{}}"#)), NONE);
}

#[test]
fn an_earlier_conversation_starts_with_its_mode_too() {
    let wishes = vec![Wish { kind: Kind::Mode, value: "auto".into() }];
    let root = Path::new("C:/p");
    let mut claude =
        translator(Program::Claude, root, Some("c"), None, &[], Vec::new(), wishes).unwrap();
    after(|out| claude.send("hi", out));
    hear(&mut *claude, CLAUDE_MODELS);
    let out = hear(&mut *claude, &claude_applied("b", "\"low\""));
    assert_eq!(requests(&out), ["set_permission_mode", "user"]);
}

/// The last list of commands: name, hint, and whether it is a skill.
fn commands(out: &Out) -> Vec<(&str, Option<&str>, bool)> {
    let mut lists = out.events.iter().filter_map(|event| match event {
        ChatEvent::Commands { commands } => Some(commands),
        _ => None,
    });
    let last = lists.next_back().expect("no commands");
    last.iter().map(|c| (c.name.as_str(), c.hint.as_deref(), c.skill)).collect()
}

#[test]
fn claude_lists_its_commands() {
    let mut claude = claude::Claude::default();
    let out = hear(
        &mut claude,
        r#"{"type":"control_response","response":{"response":{"models":[],"commands":[{"name":"compact","description":"Short","argumentHint":"<x>","builtin":true},{"name":"clear","builtin":true},{"name":"pdf:pdf","description":"Files","argumentHint":""}]}}}"#,
    );
    let own = [("plan", None, false), ("btw", None, false)];
    let expected = [own[0], own[1], ("compact", Some("<x>"), false), ("pdf:pdf", None, true)];
    assert_eq!(commands(&out), expected);
}

const SKILLS: &str = r#"{"id":"skills","result":{"data":[{"cwd":"/work","skills":[{"name":"pdf","description":"Long","shortDescription":"Short","path":"/s/pdf","enabled":true},{"name":"off","description":"","path":"/s/off","enabled":false}],"errors":[]}]}}"#;
const PERSISTENT: &str = r#"{"id":"models","result":{"data":[{"model":"m","defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"persistent"}]},{"model":"n","defaultReasoningEffort":"high","supportedReasoningEfforts":[{"reasoningEffort":"high"}]}]}}"#;
const NO_PERSISTENT: &str = r#"{"id":"models","result":{"data":[{"model":"m","defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"}]}]}}"#;

/// One that has said all that there is to choose.
fn ready_codex(models: &str) -> codex::Codex {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    hear(&mut codex, models);
    hear(&mut codex, SKILLS);
    codex
}

#[test]
fn codex_lists_its_commands_and_skills() {
    let mut codex = codex(None);
    let out = hear(&mut codex, THREAD);
    let asked = json!({"id": "skills", "method": "skills/list", "params": {"cwds": ["/work"]}});
    assert!(out.write.contains(&asked), "{:?}", out.write);
    let own = [
        ("goal", None, false),
        ("compact", None, false),
        ("review", None, false),
        ("btw", None, false),
    ];
    let out = hear(&mut codex, SKILLS);
    assert_eq!(commands(&out), [&own[..], &[("pdf", None, true)]].concat());
    let out = hear(&mut codex, PERSISTENT);
    assert!(commands(&out).contains(&("persistent", None, false)));
}

#[test]
fn codex_reads_its_skills_again() {
    let mut codex = ready_codex(NO_PERSISTENT);
    let out = hear(&mut codex, r#"{"method":"skills/changed","params":{}}"#);
    assert_eq!(out.write[0]["method"], "skills/list");
}

#[test]
fn antigravity_lists_its_commands() {
    let list = r#"{"method":"session/update","params":{"update":{"sessionUpdate":"available_commands_update","availableCommands":[{"name":"goal","description":"Run","input":{"hint":"what"}},{"name":"clear","description":""}]}}}"#;
    let session = r#"{"id":2,"result":{"sessionId":"s"}}"#;
    for lines in [format!("{list}\n{session}"), format!("{session}\n{list}")] {
        let out = hear(&mut acp(None), &lines);
        assert_eq!(commands(&out), [("goal", Some("what"), false)]);
    }
}

#[test]
fn a_tool_without_commands_goes_on() {
    let mut codex = codex(None);
    hear(&mut codex, THREAD);
    let out = hear(&mut codex, r#"{"id":"skills","error":{"message":"unknown method"}}"#);
    assert_eq!(commands(&out).len(), 4);
    assert_eq!(out.events.len(), 1);
}

fn typed(tool: &mut dyn Translator, text: &str) -> Out {
    after(|out| tool.send_typed(text, out))
}

/// The methods of all that was written, in order.
fn methods(out: &Out) -> Vec<&str> {
    out.write.iter().map(|line| line["method"].as_str().unwrap_or("?")).collect()
}

#[test]
fn codex_translates_what_the_user_types() {
    let mut codex = ready_codex(NO_PERSISTENT);
    let mut sent = |text: &str| typed(&mut codex, text).write.remove(0);
    let line = sent("/compact");
    assert_eq!(
        (&line["method"], &line["params"]),
        (&json!("thread/compact/start"), &json!({"threadId": "t"}))
    );
    let line = sent("/review");
    assert_eq!(line["method"], "review/start");
    assert_eq!(line["params"]["target"], json!({"type": "uncommittedChanges"}));
    let target = json!({"type": "custom", "instructions": "focus on x"});
    assert_eq!(sent("/review focus on x")["params"]["target"], target);
    let line = sent("/pdf make it");
    assert_eq!(line["method"], "turn/start");
    assert_eq!(line["params"]["input"][0]["text"], "/pdf make it");
    assert_eq!(
        line["params"]["input"][1],
        json!({"type": "skill", "name": "pdf", "path": "/s/pdf"})
    );
}

#[test]
fn a_review_does_not_go_around_a_new_mode() {
    let mut codex = ready_codex(NO_PERSISTENT);
    after(|out| codex.set("mode", "read", out));
    let out = typed(&mut codex, "/review");
    assert_eq!(methods(&out), ["turn/start"]);
    assert_eq!(out.write[0]["params"]["sandboxPolicy"]["type"], "readOnly");
    assert_eq!(methods(&typed(&mut codex, "/review")), ["review/start"]);
}

#[test]
fn codex_starts_a_goal() {
    let mut codex = ready_codex(NO_PERSISTENT);
    after(|out| codex.set("mode", "read", out));
    let out = typed(&mut codex, "/goal fix it");
    // Only a message can bring the mode that the user has chosen.
    assert_eq!(methods(&out), ["thread/goal/set", "turn/start", "thread/goal/set"]);
    let goal = json!({"threadId": "t", "objective": "fix it", "status": "paused"});
    assert_eq!(out.write[0]["params"], goal);
    assert_eq!(out.write[1]["params"]["input"][0]["text"], "fix it");
    assert_eq!(out.write[1]["params"]["sandboxPolicy"]["type"], "readOnly");
    assert_eq!(out.write[2]["params"], json!({"threadId": "t", "status": "active"}));

    for text in ["/goal fix it", "/persistent fix it"] {
        let mut codex = ready_codex(PERSISTENT);
        let out = typed(&mut codex, text);
        assert_eq!(methods(&out), ["turn/start"]);
        assert_eq!(out.write[0]["params"]["effort"], "persistent");
        assert_eq!(out.write[0]["params"]["input"][0]["text"], "fix it");
        assert_eq!(settings(&out)[1].1, "persistent");
    }
}

#[test]
fn a_goal_keeps_its_files() {
    let mut codex = ready_codex(NO_PERSISTENT);
    let out = typed(&mut codex, "/goal fix it\n\nAttached files:\n- C:/a.png");
    assert_eq!(out.write[0]["params"]["objective"], "fix it\n\nAttached files:\n- C:/a.png");
}

#[test]
fn persistent_needs_a_model_that_has_it() {
    let mut codex = ready_codex(NO_PERSISTENT);
    for text in ["/persistent x", "/goal", "/persistent"] {
        let out = typed(&mut codex, text);
        assert!(out.write.is_empty(), "{text}");
        assert!(
            matches!(&out.events[..], [ChatEvent::Problem { .. }, ChatEvent::Unsent]),
            "{text}"
        );
    }
}

#[test]
fn what_is_no_command_is_a_message() {
    let mut codex = ready_codex(NO_PERSISTENT);
    for text in ["/usr/bin 是什麼", "/", "/unknown x", "a /compact"] {
        let out = typed(&mut codex, text);
        assert_eq!(methods(&out), ["turn/start"], "{text}");
        assert_eq!(
            out.write[0]["params"]["input"],
            json!([{"type": "text", "text": text, "text_elements": []}])
        );
    }
}

#[test]
fn only_what_the_user_types_is_a_command() {
    let mut codex = ready_codex(NO_PERSISTENT);
    assert_eq!(methods(&after(|out| codex.send("/compact", out))), ["turn/start"]);
}

#[test]
fn a_command_waits_for_the_settings() {
    let mut codex = wishing(codex(None), &[(Kind::Mode, "auto")]);
    assert!(typed(&mut codex, "/compact").write.is_empty());
    hear(&mut codex, THREAD);
    assert_eq!(methods(&hear(&mut codex, NO_PERSISTENT)), ["thread/compact/start"]);
}

fn goal(status: &str) -> String {
    format!(
        r#"{{"method":"thread/goal/updated","params":{{"threadId":"t","turnId":null,"goal":{{"threadId":"t","objective":"fix it","status":"{status}","timeUsedSeconds":90}}}}}}"#
    )
}

#[test]
fn codex_tells_of_its_goal() {
    let mut codex = ready_codex(NO_PERSISTENT);
    let expected = |status| {
        [ChatEvent::Goal { goal: Some(Goal { objective: "fix it".into(), status, seconds: 90 }) }]
    };
    assert_eq!(hear(&mut codex, &goal("usageLimited")).events, expected(GoalStatus::UsageLimited));
    assert_eq!(hear(&mut codex, &goal("active")).events, expected(GoalStatus::Active));
    let of_a_helper =
        goal("active").replace(r#""params":{"threadId":"t""#, r#""params":{"threadId":"h""#);
    assert!(hear(&mut codex, &of_a_helper).events.is_empty());
    let cleared = r#"{"method":"thread/goal/cleared","params":{"threadId":"t"}}"#;
    assert_eq!(hear(&mut codex, cleared).events, [ChatEvent::Goal { goal: None }]);
}

#[test]
fn a_goal_of_an_earlier_conversation_is_asked_for() {
    let mut codex = codex(Some("t"));
    let out = hear(&mut codex, THREAD);
    let asked = json!({"id": "goal", "method": "thread/goal/get", "params": {"threadId": "t"}});
    assert!(out.write.contains(&asked), "{:?}", out.write);
    let answer = r#"{"id":"goal","result":{"goal":{"objective":"a","status":"paused","timeUsedSeconds":1}}}"#;
    let goal = Goal { objective: "a".into(), status: GoalStatus::Paused, seconds: 1 };
    assert_eq!(hear(&mut codex, answer).events, [ChatEvent::Goal { goal: Some(goal) }]);
}

#[test]
fn the_goal_can_be_paused() {
    let mut codex = ready_codex(NO_PERSISTENT);
    let mut act = |action| after(|out| codex.goal(action, out)).write.remove(0);
    assert_eq!(act(GoalAction::Pause)["params"], json!({"threadId": "t", "status": "paused"}));
    assert_eq!(act(GoalAction::Resume)["params"], json!({"threadId": "t", "status": "active"}));
    assert_eq!(act(GoalAction::Clear)["method"], "thread/goal/clear");
    let out = hear(&mut codex, r#"{"id":"goal","error":{"message":"no goal"}}"#);
    assert_eq!(out.events, [ChatEvent::Problem { error: "no goal".into() }]);
}

#[test]
fn a_goal_goes_on_with_the_mode_that_was_chosen() {
    let mut codex = ready_codex(NO_PERSISTENT);
    after(|out| codex.set("mode", "read", out));
    let out = after(|out| codex.goal(GoalAction::Resume, out));
    assert_eq!(methods(&out), ["turn/start", "thread/goal/set"]);
    assert_eq!(out.write[0]["params"]["sandboxPolicy"]["type"], "readOnly");
}

#[test]
fn stopping_a_goal_does_not_start_its_next_turn() {
    let mut codex = ready_codex(NO_PERSISTENT);
    hear(&mut codex, &goal("active"));
    let turn = r#"{"method":"turn/started","params":{"threadId":"t","turn":{"id":"u"}}}"#;
    hear(&mut codex, turn);
    let out = after(|out| codex.interrupt(out));
    assert_eq!(methods(&out), ["thread/goal/set", "turn/interrupt"]);
    assert_eq!(out.write[0]["params"]["status"], "paused");
    // Between two turns, too.
    hear(&mut codex, &goal("active"));
    hear(&mut codex, r#"{"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u"}}}"#);
    assert_eq!(methods(&after(|out| codex.interrupt(out))), ["thread/goal/set"]);
    assert_eq!(methods(&hear(&mut codex, turn)), ["turn/interrupt"]);
}

#[test]
fn claude_plans_first() {
    let mut claude = claude::Claude::default();
    let out = typed(&mut claude, "/plan x");
    assert_eq!(requests(&out), ["set_permission_mode", "user"]);
    assert_eq!(out.write[0]["request"]["mode"], "plan");
    assert_eq!(out.write[1]["message"]["content"], "x");
    let out = typed(&mut claude, "/compact");
    assert_eq!(out.write[0]["message"]["content"], "/compact");
}

const TURN: &str = r#"{"method":"turn/started","params":{"threadId":"t","turn":{"id":"u"}}}"#;

fn sleep(method: &str, thread: &str) -> String {
    format!(
        r#"{{"method":"item/{method}","params":{{"threadId":"{thread}","item":{{"type":"sleep","id":"z","startedAtMs":1000,"durationMs":15500}}}}}}"#
    )
}

#[test]
fn codex_says_when_it_rests() {
    let mut codex = ready_codex(PERSISTENT);
    hear(&mut codex, TURN);
    let rests = ChatEvent::Resting { until: Some(16500) };
    assert_eq!(hear(&mut codex, &sleep("started", "t")).events, [rests]);
    assert_eq!(hear(&mut codex, &sleep("completed", "t")).events, [ChatEvent::Awake]);
    // A helper that rests is not the agent.
    assert!(hear(&mut codex, &sleep("started", "h")).events.is_empty());
}

#[test]
fn codex_can_be_spoken_to_while_it_rests() {
    let mut codex = ready_codex(PERSISTENT);
    hear(&mut codex, TURN);
    let out = after(|out| codex.steer("hi", out));
    assert_eq!(methods(&out), ["turn/steer"]);
    assert_eq!(out.write[0]["params"]["expectedTurnId"], "u");
    assert_eq!(out.write[0]["params"]["input"][0]["text"], "hi");
}

#[test]
fn nothing_is_lost_if_the_turn_has_just_ended() {
    let mut codex = ready_codex(PERSISTENT);
    assert_eq!(methods(&after(|out| codex.steer("hi", out))), ["turn/start"]);
    hear(&mut codex, TURN);
    let id = after(|out| codex.steer("again", out)).write[0]["id"].clone();
    hear(&mut codex, r#"{"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u"}}}"#);
    let failed = json!({"id": id, "error": {"message": "no such turn"}}).to_string();
    let out = hear(&mut codex, &failed);
    assert_eq!(methods(&out), ["turn/start"]);
    assert_eq!(out.write[0]["params"]["input"][0]["text"], "again");
    assert_eq!(out.events, [ChatEvent::Working]);
    // Only once.
    assert!(hear(&mut codex, &failed).write.is_empty());
}

#[test]
fn a_model_without_persistent_mode_ends_it() {
    let mut codex = ready_codex(PERSISTENT);
    after(|out| codex.set("effort", "persistent", out));
    let out = after(|out| codex.set("model", "n", out));
    assert_eq!(settings(&out)[1].1, "high");
    let out = after(|out| codex.send("hi", out));
    assert_eq!(out.write[0]["params"]["effort"], "high");
}

#[test]
fn the_user_sees_that_a_conversation_was_shortened() {
    let step = |id: &str, state| ChatEvent::Tool {
        id: id.into(),
        title: Some("/compact".into()),
        detail: None,
        output: None,
        state: Some(state),
    };
    let mut claude = claude::Claude::default();
    let line = r#"{"type":"system","subtype":"compact_boundary","uuid":"b"}"#;
    assert_eq!(hear(&mut claude, line).events, [step("b", ToolState::Done)]);
    let mut codex = ready_codex(NO_PERSISTENT);
    for (method, state) in [("started", ToolState::Running), ("completed", ToolState::Done)] {
        let line = format!(
            r#"{{"method":"item/{method}","params":{{"threadId":"t","item":{{"type":"contextCompaction","id":"c"}}}}}}"#
        );
        assert_eq!(hear(&mut codex, &line).events, [step("c", state)]);
    }
}

const ENDED: &str = r#"{"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u","status":"completed"}}}"#;

fn statuses(out: &Out) -> Vec<GoalStatus> {
    let goals = out.events.iter().filter_map(|event| match event {
        ChatEvent::Goal { goal } => goal.as_ref().map(|goal| goal.status),
        _ => None,
    });
    goals.collect()
}

/// It is in a turn for its goal, and the user chooses another mode.
fn codex_with_a_new_mode() -> codex::Codex {
    let mut codex = ready_codex(NO_PERSISTENT);
    typed(&mut codex, "/goal fix it");
    hear(&mut codex, &goal("active"));
    hear(&mut codex, TURN);
    let out = after(|out| codex.set("mode", "read", out));
    // Else Codex would begin the next turn at once, without the mode.
    assert_eq!(methods(&out), ["thread/goal/set"]);
    assert_eq!(out.write[0]["params"], json!({"threadId": "t", "status": "paused"}));
    codex
}

#[test]
fn a_mode_chosen_during_a_goal_counts_from_the_next_turn() {
    let mut codex = codex_with_a_new_mode();
    // The user has not paused it.
    assert_eq!(statuses(&hear(&mut codex, &goal("paused"))), [GoalStatus::Active]);
    let out = hear(&mut codex, ENDED);
    assert_eq!(methods(&out), ["turn/start", "thread/goal/set"]);
    assert_eq!(out.write[0]["params"]["sandboxPolicy"]["type"], "readOnly");
    assert_eq!(out.write[1]["params"]["status"], "active");
    // Only once.
    hear(&mut codex, &goal("active"));
    hear(&mut codex, TURN);
    assert!(hear(&mut codex, ENDED).write.is_empty());
}

#[test]
fn a_mode_chosen_between_two_turns_waits_for_codex() {
    let mut codex = codex_with_a_new_mode();
    // Codex may have begun the next turn before it heard of the pause.
    assert!(hear(&mut codex, ENDED).write.is_empty());
    assert_eq!(methods(&hear(&mut codex, &goal("paused"))), ["turn/start", "thread/goal/set"]);
}

#[test]
fn a_goal_that_was_stopped_does_not_go_on_for_a_new_mode() {
    let acts: [fn(&mut codex::Codex, &mut Out); 3] = [
        |codex, out| codex.interrupt(out),
        |codex, out| codex.goal(GoalAction::Pause, out),
        |codex, out| codex.goal(GoalAction::Clear, out),
    ];
    for act in acts {
        let mut codex = codex_with_a_new_mode();
        after(|out| act(&mut codex, out));
        assert_eq!(statuses(&hear(&mut codex, &goal("paused"))), [GoalStatus::Paused]);
        assert!(hear(&mut codex, ENDED).write.is_empty());
    }
    let mut codex = codex_with_a_new_mode();
    assert_eq!(statuses(&hear(&mut codex, &goal("complete"))), [GoalStatus::Complete]);
    assert!(hear(&mut codex, ENDED).write.is_empty());
}

#[test]
fn a_goal_that_goes_on_in_a_turn_gets_the_new_mode_after_it() {
    let mut codex = ready_codex(NO_PERSISTENT);
    hear(&mut codex, TURN);
    hear(&mut codex, &goal("paused"));
    after(|out| codex.set("mode", "read", out));
    after(|out| codex.goal(GoalAction::Resume, out));
    assert_eq!(statuses(&hear(&mut codex, &goal("paused"))), [GoalStatus::Active]);
    let out = hear(&mut codex, ENDED);
    assert_eq!(methods(&out), ["turn/start", "thread/goal/set"]);
    assert_eq!(out.write[0]["params"]["sandboxPolicy"]["type"], "readOnly");
}

#[test]
fn a_goal_from_before_does_not_go_on_without_the_mode() {
    // Codex goes on with it as soon as the conversation is open.
    let mut codex = wishing(codex(Some("t")), &[(Kind::Mode, "read")]);
    hear(&mut codex, THREAD);
    hear(&mut codex, TURN);
    hear(&mut codex, NO_PERSISTENT);
    let out = hear(&mut codex, &goal("active"));
    assert_eq!(methods(&out), ["thread/goal/set", "turn/interrupt"]);
    hear(&mut codex, &goal("paused"));
    let out = hear(&mut codex, &ENDED.replace("completed\"}", "interrupted\"}"));
    assert_eq!(methods(&out), ["turn/start", "thread/goal/set"]);
    assert_eq!(out.write[0]["params"]["sandboxPolicy"]["type"], "readOnly");
}

#[test]
fn what_is_said_in_a_rest_brings_the_new_mode() {
    let mut codex = ready_codex(PERSISTENT);
    typed(&mut codex, "/persistent fix it");
    hear(&mut codex, TURN);
    hear(&mut codex, &sleep("started", "t"));
    after(|out| codex.set("mode", "read", out));
    assert_eq!(methods(&after(|out| codex.steer("one", out))), ["turn/interrupt"]);
    assert!(after(|out| codex.steer("two", out)).write.is_empty());
    let out = hear(&mut codex, ENDED);
    // The agent goes on, so the window hears of no end.
    assert_eq!(out.events, [ChatEvent::Awake]);
    assert_eq!(methods(&out), ["turn/start"]);
    assert_eq!(
        out.write[0]["params"]["input"],
        json!([
            {"type": "text", "text": "one", "text_elements": []},
            {"type": "text", "text": "two", "text_elements": []},
        ])
    );
    assert_eq!(out.write[0]["params"]["sandboxPolicy"]["type"], "readOnly");
}

#[test]
fn stopping_takes_back_what_was_said_in_a_rest() {
    let mut codex = ready_codex(PERSISTENT);
    typed(&mut codex, "/persistent fix it");
    hear(&mut codex, TURN);
    after(|out| codex.set("mode", "read", out));
    after(|out| codex.steer("one", out));
    assert_eq!(after(|out| codex.interrupt(out)).events, [ChatEvent::Unsent]);
    let out = hear(&mut codex, ENDED);
    assert!(out.write.is_empty());
    assert_eq!(out.events, [ChatEvent::Idle { error: None }]);
}

#[test]
fn persistent_mode_stays_if_the_next_model_has_it() {
    let mut codex = ready_codex(
        &PERSISTENT.replace(r#"{"reasoningEffort":"high"}"#, r#"{"reasoningEffort":"persistent"}"#),
    );
    after(|out| codex.set("effort", "persistent", out));
    let out = after(|out| codex.set("model", "n", out));
    assert_eq!(settings(&out)[1].1, "persistent");
}

#[test]
fn a_command_that_fails_does_not_end_a_turn_that_runs() {
    let mut codex = ready_codex(NO_PERSISTENT);
    let id = typed(&mut codex, "/compact").write[0]["id"].clone();
    let failed = json!({"id": id, "error": {"message": "busy"}}).to_string();
    hear(&mut codex, TURN);
    assert_eq!(hear(&mut codex, &failed).events, [ChatEvent::Problem { error: "busy".into() }]);
    hear(&mut codex, ENDED);
    assert_eq!(hear(&mut codex, &failed).events, [ChatEvent::Idle { error: Some("busy".into()) }]);
}

/// What the events say of scheduled messages.
fn planned_in(out: &Out) -> Vec<ChatEvent> {
    let ours = |event: &&ChatEvent| {
        matches!(
            event,
            ChatEvent::Schedule { .. } | ChatEvent::Unschedule { .. } | ChatEvent::Timer { .. }
        )
    };
    out.events.iter().filter(ours).cloned().collect()
}

#[test]
fn each_tool_tells_what_the_agent_has_scheduled() {
    let plan =
        r#"{"schedule":{"id":"a","message":"look","when":{"kind":"in","minutes":5}},"note":"n"}"#;
    let when = json!({"kind": "in", "minutes": 5});
    let scheduled = [ChatEvent::Schedule { id: "a".into(), message: "look".into(), when }];
    let stopped = [ChatEvent::Unschedule { id: Some("a".into()) }];
    for (tool, answer, expected) in [
        ("schedule_message", plan, &scheduled[..]),
        ("stop_scheduled_message", r#"{"stop":{"id":"a"}}"#, &stopped[..]),
        ("list_tasks", plan, &[]),
    ] {
        let text = json!([{"type": "text", "text": answer}]);
        for (server, status) in
            [("tandra", "completed"), ("other", "completed"), ("tandra", "failed")]
        {
            let expected = if (server, status) == ("tandra", "completed") { expected } else { &[] };
            let name = format!("mcp__{server}__{tool}");
            let lines = [
                json!({"type": "assistant", "message": {"id": "m", "content": [{"type": "tool_use", "id": "u", "name": name, "input": {}}]}}),
                json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "u", "is_error": status == "failed", "content": text}]}}),
            ];
            let lines = lines.map(|line| line.to_string()).join("\n");
            assert_eq!(planned_in(&hear(&mut claude::Claude::default(), &lines)), expected);

            let mut codex = codex(None);
            hear(&mut codex, THREAD);
            let line = json!({"method": "item/completed", "params": {"threadId": "t", "item": {"type": "mcpToolCall", "id": "i", "server": server, "tool": tool, "status": status, "arguments": {}, "result": {"content": text}}}});
            assert_eq!(planned_in(&hear(&mut codex, &line.to_string())), expected);

            let mut acp = acp(None);
            hear(&mut acp, r#"{"id":2,"result":{"sessionId":"s"}}"#);
            let content = json!([{"type": "content", "content": text[0]}]);
            let lines = [
                json!({"method": "session/update", "params": {"update": {"sessionUpdate": "tool_call", "toolCallId": "c", "name": "call_mcp_tool", "status": "in_progress", "rawInput": {"ServerName": server, "ToolName": tool}}}}),
                json!({"method": "session/update", "params": {"update": {"sessionUpdate": "tool_call_update", "toolCallId": "c", "status": status, "content": content}}}),
            ];
            let lines = lines.map(|line| line.to_string()).join("\n");
            assert_eq!(planned_in(&hear(&mut acp, &lines)), expected);
        }
    }
}

#[test]
fn claude_tells_of_its_own_timers() {
    let step = |name: &str, input: Value, error: bool, answer: &str| {
        let call = json!({"type": "assistant", "message": {"id": "m", "content": [{"type": "tool_use", "id": "u", "name": name, "input": input}]}});
        let result = json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "u", "is_error": error, "content": answer}]}});
        planned_in(&hear(&mut claude::Claude::default(), &format!("{call}\n{result}")))
    };
    let input = json!({"cron": "2 15 27 12 *", "prompt": "look", "recurring": false});
    let answer = "Scheduled one-shot task 160998a0 (2 15 27 12 *). Next run: Dec 27 3:02pm.";
    let timer = ChatEvent::Timer {
        id: "160998a0".into(),
        plan: Some(OwnTimer { cron: "2 15 27 12 *".into(), message: "look".into(), once: true }),
    };
    assert_eq!(step("CronCreate", input.clone(), false, answer), [timer]);
    assert_eq!(step("CronCreate", input, true, "no"), []);
    let gone = ChatEvent::Timer { id: "160998a0".into(), plan: None };
    assert_eq!(step("CronDelete", json!({"id": "160998a0"}), false, "Cancelled"), [gone]);
}
