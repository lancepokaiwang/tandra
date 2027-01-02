//! `claude -p` with `stream-json` in both directions. How it asks for
//! permission is not in its documentation, but in the official open source SDK:
//! <https://github.com/anthropics/claude-agent-sdk-python>

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::{
    Act, Answer, ChatEvent, Choice, Command, Grant, HelperKind, Kind, Named, OWN_SERVER, Out,
    OwnTimer, PastHelper, Question, Role, Server, ServerState, Setting, ToolState, Translator, ask,
    command, concerns_window, fields, for_window, join, new_id, news, output, plain, proposals,
    shorten, string, todo,
};

#[derive(Default)]
pub struct Claude {
    /// The message that is being written.
    message: String,
    /// Messages that came in pieces already.
    streamed: HashSet<String>,
    asked: HashMap<String, Value>,
    last_id: u64,
    /// Whether the user has stopped the agent, which is not an error then.
    stopped: bool,
    /// What it said last, which can come again at the end.
    last_text: Option<String>,
    models: Vec<Value>,
    model: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
    /// It has told its settings, or has refused to.
    told: bool,
    /// The last request for them.
    telling: Option<String>,
    /// What runs beside the conversation, as it was announced.
    tasks: HashMap<String, Value>,
    /// Those that Claude Code has listed as going on in the background.
    listed: HashSet<String>,
    /// Those of them that the window knows and that still run.
    live: HashSet<String>,
    /// Steps that the window has to know of, by their id: the tool, and what it was given.
    noted: HashMap<String, (String, Value)>,
    /// What each step does, by its id.
    titles: HashMap<String, String>,
    /// Where the output of a command in the background goes.
    outputs: HashMap<String, PathBuf>,
    /// What of it the window has.
    seen: HashMap<String, String>,
    /// Transcripts of helpers from before that the window does not have yet.
    past: HashMap<String, PathBuf>,
    /// What the agent has said last, where a fork can begin.
    last_said: Option<String>,
    /// What requests beside the conversation were for, by their id.
    waits: HashMap<String, Wait>,
    servers: Vec<Server>,
}

enum Wait {
    Usage,
    Title,
    Restore { message: String, dry: bool },
    Aside(String),
    Connect,
    Servers,
    Nothing,
}

fn kind_of(task: &Value) -> HelperKind {
    let agent = task["subagent_type"].is_string() || task["task_type"] == "local_agent";
    if agent { HelperKind::Agent } else { HelperKind::Task }
}

impl Claude {
    pub fn new(helpers: Vec<PastHelper>) -> Self {
        let past = helpers.into_iter().map(|helper| (helper.id, helper.file)).collect();
        Self { past, ..Self::default() }
    }

    /// Goes on after what was said before.
    pub fn after(mut self, history: &[Value]) -> Self {
        let mut main = history.iter().filter(|line| line["isSidechain"] != true);
        self.last_said = main.rfind(|line| line["type"] == "assistant").and_then(said_by);
        self
    }

    fn request(&mut self, request: Value, wait: Wait, out: &mut Out) {
        self.control(request, out);
        self.waits.insert(format!("tandra-{}", self.last_id), wait);
    }

    /// The answer to a request beside the conversation. An older version may not know it.
    fn settle(&mut self, wait: Wait, response: &Value, out: &mut Out) {
        let error = string(&response["error"]);
        let answer = &response["response"];
        match wait {
            Wait::Usage => {
                let usage = answer["totalTokens"].as_u64().zip(answer["maxTokens"].as_u64());
                out.events.extend(usage.map(|(used, size)| ChatEvent::Usage { used, size }));
            }
            Wait::Title => {
                out.events
                    .extend(string(&answer["title"]).map(|title| ChatEvent::Titled { title }));
            }
            Wait::Restore { message, dry } => {
                let can = answer["canRewind"] == true;
                let unknown = || "the files cannot be restored".to_owned();
                let error = error.or_else(|| string(&answer["error"]));
                let files = answer["filesChanged"].as_array().into_iter().flatten();
                out.events.push(ChatEvent::Restored {
                    message,
                    dry,
                    files: files.filter_map(string).collect(),
                    done: can && !dry,
                    error: (!can).then(|| error.unwrap_or_else(unknown)),
                });
            }
            Wait::Aside(id) => {
                let text = string(&answer["response"]);
                let unknown = || "there was no answer".to_owned();
                let error = text.is_none().then(|| error.unwrap_or_else(unknown));
                out.events.push(ChatEvent::Aside { id, text, error });
            }
            // It says there why it did not work.
            Wait::Connect => self.request(json!({"subtype": "mcp_status"}), Wait::Servers, out),
            // Also without a change, which is an answer, too.
            Wait::Servers => {
                self.servers.clear();
                self.keep_servers(&answer["mcpServers"], out);
                if self.servers.is_empty() {
                    out.events.push(ChatEvent::Servers { servers: Vec::new() });
                }
            }
            Wait::Nothing => {}
        }
    }

    fn keep_servers(&mut self, all: &Value, out: &mut Out) {
        let Some(all) = all.as_array() else { return };
        let server = |one: &Value| {
            let state = match one["status"].as_str()? {
                "failed" => ServerState::Failed,
                "needs-auth" => ServerState::NeedsLogin,
                _ => return None,
            };
            let error = string(&one["error"]);
            Some(Server { name: string(&one["name"])?, state, error, can_connect: true })
        };
        let servers: Vec<_> = all.iter().filter_map(server).collect();
        if servers != self.servers {
            self.servers.clone_from(&servers);
            out.events.push(ChatEvent::Servers { servers });
        }
    }

    fn show(&mut self, id: &str, out: &mut Out) {
        let Some(task) = self.tasks.get(id) else { return };
        if task["ambient"] == true || !self.live.insert(id.into()) {
            return;
        }
        let kind = kind_of(task);
        let tool = string(&task["tool_use_id"]);
        out.events.push(ChatEvent::Helper {
            id: id.into(),
            parent: string(&task["parent_task_id"]),
            kind,
            title: string(&task["description"]),
            tool: tool.clone(),
            state: Some(ToolState::Running),
            note: None,
            can_stop: true,
        });
        if kind == HelperKind::Task {
            let title = tool.and_then(|tool| self.titles.get(&tool).cloned());
            out.events.push(output(id, title, None, Some(ToolState::Running)));
        }
    }

    fn end(&mut self, id: &str, state: ToolState, note: Option<String>, out: &mut Out) {
        let Some(task) = self.tasks.get(id) else { return };
        // The summary comes after the state.
        if self.live.remove(id) || note.is_some() {
            out.events.push(news(id, kind_of(task), state, note));
        }
        // Those that it has waited for cannot go on without it.
        let child = |other: &&String| {
            let task = &self.tasks[*other];
            task["parent_task_id"] == id && task["is_backgrounded"] != true
        };
        for child in self.live.iter().filter(child).cloned().collect::<Vec<_>>() {
            self.end(&child, state, None, out);
        }
    }

    /// Whether it ends with the turn, because the agent waits for it.
    fn is_awaited(&self, id: &str) -> bool {
        let mut above = HashSet::new();
        let mut next = Some(id);
        while let Some(id) = next.filter(|id| above.insert(*id)) {
            let Some(task) = self.tasks.get(id) else { break };
            if task["is_backgrounded"] == true {
                return false;
            }
            next = task["parent_task_id"].as_str();
        }
        true
    }

    /// <https://code.claude.com/docs/en/agent-sdk/typescript#sdktaskstartedmessage>
    fn task(&mut self, message: &Value, out: &mut Out) {
        if message["subtype"] == "background_tasks_changed" {
            let listed = message["tasks"].as_array().into_iter().flatten();
            self.listed = listed.filter_map(|task| string(&task["task_id"])).collect();
            // Not every kind of task says so by itself.
            for id in self.listed.clone() {
                if let Some(task) = self.tasks.get_mut(&id) {
                    task["is_backgrounded"] = true.into();
                    self.show(&id, out);
                }
            }
            let gone = self.live.iter().filter(|id| !self.listed.contains(*id));
            // Helpers that the agent waits for are not in the list.
            let gone = gone.filter(|id| self.tasks[*id]["is_backgrounded"] == true);
            for id in gone.cloned().collect::<Vec<_>>() {
                self.end(&id, ToolState::Done, None, out);
            }
            return;
        }
        let Some(id) = string(&message["task_id"]) else { return };
        let state = |status: &Value| match status.as_str() {
            Some("completed") => Some(ToolState::Done),
            Some("killed" | "stopped") => Some(ToolState::Stopped),
            Some("failed") => Some(ToolState::Failed),
            _ => None,
        };
        match message["subtype"].as_str() {
            Some("task_started") => {
                let mut task = message.clone();
                if self.listed.contains(&id) {
                    task["is_backgrounded"] = true.into();
                }
                // Every command is a task, but most of them are awaited.
                let shown = kind_of(&task) == HelperKind::Agent || task["is_backgrounded"] == true;
                self.tasks.insert(id.clone(), task);
                if shown {
                    self.show(&id, out);
                }
            }
            Some("task_updated") => {
                let patch = &message["patch"];
                if patch["is_backgrounded"] == true
                    && let Some(task) = self.tasks.get_mut(&id)
                {
                    task["is_backgrounded"] = true.into();
                    self.show(&id, out);
                }
                if let Some(state) = state(&patch["status"]) {
                    self.end(&id, state, None, out);
                }
            }
            Some("task_notification") => {
                let shown = self.tasks.get(&id).is_some_and(|task| {
                    task["ambient"] != true
                        && (kind_of(task) == HelperKind::Agent || task["is_backgrounded"] == true)
                });
                if let (true, Some(state)) = (shown, state(&message["status"])) {
                    self.end(&id, state, string(&message["summary"]), out);
                }
            }
            _ => {}
        }
    }

    /// Remembers what the steps do, and where those in the background write.
    fn note(&mut self, events: &[ChatEvent]) {
        for event in events {
            let ChatEvent::Tool { id, title, output, .. } = event else { continue };
            if let Some(title) = title {
                self.titles.insert(id.clone(), title.clone());
            }
            let Some(output) = output else { continue };
            let started = self.tasks.iter().find(|(_, task)| task["tool_use_id"] == id.as_str());
            let Some((task, _)) = started else { continue };
            let end = format!("{task}.output");
            if let Some((_, path)) = output.split_once("Output is being written to: ")
                && let Some(at) = path.find(&end)
            {
                self.outputs.insert(task.clone(), path[..at + end.len()].into());
            }
        }
    }

    /// Tells what the window has to do or to show. A helper does that for the agent.
    fn tell(&mut self, message: &Value, out: &mut Out) {
        for block in message["message"]["content"].as_array().into_iter().flatten() {
            let name = block["name"].as_str().unwrap_or_default();
            let ours = own_tool(name).filter(|tool| concerns_window(tool));
            let timer = matches!(name, "CronCreate" | "CronDelete").then_some(name);
            if let (Some(tool), Some(id)) = (ours.or(timer), string(&block["id"])) {
                self.noted.insert(id, (tool.into(), block["input"].clone()));
            }
            let answered = block["tool_use_id"].as_str().and_then(|id| self.noted.remove(id));
            let Some((tool, input)) = answered.filter(|_| block["is_error"] != true) else {
                continue;
            };
            let texts = block["content"].as_array().into_iter().flatten();
            let texts = texts.filter_map(|part| part["text"].as_str());
            let mut answers = block["content"].as_str().into_iter().chain(texts);
            out.events.extend(match tool.as_str() {
                "CronCreate" => answers.find_map(|answer| timer_of(&input, answer)),
                "CronDelete" => string(&input["id"]).map(|id| ChatEvent::Timer { id, plan: None }),
                ours => answers.find_map(|answer| for_window(ours, answer)),
            });
        }
    }

    /// What helpers of the agent do.
    fn inside(&mut self, message: &Value, out: &mut Out) {
        let starter = &message["parent_tool_use_id"];
        let by_step = || {
            let task = self.tasks.iter().find(|(_, task)| task["tool_use_id"] == *starter);
            task.map(|(id, _)| id.clone())
        };
        let Some(id) = string(&message["agent_id"]).or_else(by_step) else { return };
        if message["type"] != "user" && message["type"] != "assistant" {
            return;
        }
        // Some are not announced, and then their end is not either.
        if !self.tasks.contains_key(&id) {
            let task = json!({"task_type": "local_agent", "tool_use_id": starter});
            self.tasks.insert(id.clone(), task);
            self.show(&id, out);
        }
        if self.tasks[&id]["ambient"] == true {
            return;
        }
        let events = events(message);
        self.note(&events);
        if !events.is_empty() {
            out.events.push(ChatEvent::Inside { id, events });
        }
    }

    fn control(&mut self, request: Value, out: &mut Out) {
        self.last_id += 1;
        let id = format!("tandra-{}", self.last_id);
        if request["subtype"] == "initialize" || request["subtype"] == "get_settings" {
            self.telling = Some(id.clone());
        }
        out.write.push(json!({"type": "control_request", "request_id": id, "request": request}));
    }

    /// Answers to `control`: only those with something to know matter.
    fn control_response(&mut self, response: &Value, out: &mut Out) {
        let wait = response["request_id"].as_str().and_then(|id| self.waits.remove(id));
        if let Some(wait) = wait {
            return self.settle(wait, response, out);
        }
        if let Some(error) = string(&response["error"]) {
            self.told = true;
            out.events.push(ChatEvent::Problem { error });
            out.events.push(self.settings());
            return;
        }
        let answer = &response["response"];
        if let Some(models) = answer["models"].as_array() {
            self.models.clone_from(models);
            self.mode = string(&answer["current_permission_mode"]);
            out.events.push(commands(&answer["commands"]));
            self.control(json!({"subtype": "get_settings"}), out);
        } else if answer["applied"].is_object() {
            let model = answer["applied"]["model"].as_str();
            let is = |m: &&Value| m["resolvedModel"].as_str() == model;
            // Several names can mean the same model.
            let same = self.chosen().filter(is).or_else(|| self.models.iter().find(is));
            self.model = same.and_then(|m| string(&m["value"])).or(model.map(Into::into));
            self.effort = string(&answer["applied"]["effort"]);
            self.told = true;
            out.events.push(self.settings());
        } else if self.telling.is_some() && self.telling == string(&response["request_id"]) {
            // Nothing more will come, and the first message may wait for it.
            self.told = true;
            out.events.push(self.settings());
        }
    }

    fn chosen(&self) -> Option<&Value> {
        self.models.iter().find(|m| m["value"].as_str() == self.model.as_deref())
    }

    fn settings(&self) -> ChatEvent {
        let models = self.models.iter().filter_map(|model| {
            let value = string(&model["value"])?;
            let name = string(&model["displayName"]).unwrap_or(value.clone());
            let name = match string(&model["resolvedModel"]) {
                Some(full) => format!("{} ({full})", name.trim_end_matches(" (recommended)")),
                None => name,
            };
            Some(Named { value, name })
        });
        let efforts = self.chosen().and_then(|m| m["supportedEffortLevels"].as_array());
        let efforts = efforts.into_iter().flatten().filter_map(Value::as_str);
        let efforts = plain(&efforts.collect::<Vec<_>>());
        let mut modes = plain(&["default", "acceptEdits", "plan"]);
        if self.chosen().is_some_and(|m| m["supportsAutoMode"] == true) {
            modes.extend(plain(&["auto"]));
        }
        let settings = [
            Setting::new("model", Kind::Model, self.model.clone(), models.collect()),
            Setting::new("effort", Kind::Effort, self.effort.clone(), efforts),
            Setting::new("mode", Kind::Mode, self.mode.clone(), modes),
        ];
        ChatEvent::Settings { settings: settings.into_iter().flatten().collect() }
    }

    fn piece(&mut self, event: &Value, out: &mut Out) {
        match event["type"].as_str() {
            Some("message_start") => {
                self.message = string(&event["message"]["id"]).unwrap_or_default();
                self.streamed.insert(self.message.clone());
                out.events.push(ChatEvent::Working);
            }
            Some("content_block_delta") => {
                let delta = &event["delta"];
                let (role, text) = match delta["type"].as_str() {
                    Some("text_delta") => (Role::Agent, &delta["text"]),
                    Some("thinking_delta") => (Role::Thought, &delta["thinking"]),
                    _ => return,
                };
                let Some(text) = string(text) else { return };
                let id = format!("{}-{}", self.message, event["index"]);
                out.events.push(ChatEvent::Text { id, role, text, append: true });
            }
            _ => {}
        }
    }

    fn control_request(&mut self, message: &Value, out: &mut Out) {
        let Some(id) = string(&message["request_id"]) else { return };
        let request = &message["request"];
        if request["subtype"] != "can_use_tool" {
            let error = "not supported by Tandra";
            let response = json!({"subtype": "error", "request_id": id, "error": error});
            out.write.push(json!({"type": "control_response", "response": response}));
            return;
        }
        let name = string(&request["tool_name"]).unwrap_or_default();
        if own_tool(&name).is_some() {
            out.write.push(answered(
                &id,
                json!({"behavior": "allow", "updatedInput": request["input"]}),
            ));
            return;
        }
        let questions = if name == "AskUserQuestion" { questions(request) } else { Vec::new() };
        let choices = vec![Choice::Allow, Choice::AllowAlways, Choice::Deny];
        let mut event = if questions.is_empty() {
            let detail = whole(&name, &request["input"]);
            ask(id.clone(), "tool", detail, choices, grants(request))
        } else {
            ChatEvent::Ask {
                id: id.clone(),
                title: "question".into(),
                detail: String::new(),
                choices: vec![Choice::Allow, Choice::Deny],
                always: Vec::new(),
                questions,
                helper: None,
            }
        };
        if let ChatEvent::Ask { helper, .. } = &mut event {
            *helper = string(&request["agent_id"]);
        }
        out.events.push(event);
        self.asked.insert(id, request.clone());
    }
}

impl Translator for Claude {
    fn settings_known(&self) -> bool {
        self.told
    }

    fn start(&mut self, out: &mut Out) {
        self.control(
            json!({"subtype": "initialize", "hooks": null, "promptSuggestions": true}),
            out,
        );
    }

    fn line(&mut self, message: &Value, out: &mut Out) {
        self.tell(message, out);
        if message["parent_tool_use_id"].is_string() {
            self.inside(message, out);
            return;
        }
        match message["type"].as_str().unwrap_or("") {
            "system" if message["subtype"] == "init" => {
                out.events.push(ChatEvent::Ready {
                    conversation: string(&message["session_id"]),
                    model: string(&message["model"]),
                });
                self.keep_servers(&message["mcp_servers"], out);
            }
            // The conversation was shortened, which it does not say in words.
            "system" if message["subtype"] == "compact_boundary" => {
                out.events.extend(string(&message["uuid"]).map(|id| ChatEvent::Tool {
                    id,
                    title: Some("/compact".into()),
                    detail: None,
                    output: None,
                    state: Some(ToolState::Done),
                }));
            }
            "system" if message["subtype"].as_str().is_some_and(|s| s.contains("task")) => {
                self.task(message, out);
            }
            // Also when the agent has changed it, for example after a plan.
            "system" if message["permissionMode"].is_string() => {
                self.mode = string(&message["permissionMode"]);
                out.events.push(self.settings());
            }
            "control_response" => self.control_response(&message["response"], out),
            "prompt_suggestion" => {
                if let Some(text) = string(&message["suggestion"]) {
                    out.events.push(ChatEvent::Suggested { text });
                }
            }
            "stream_event" => self.piece(&message["event"], out),
            "assistant" => {
                self.last_said = said_by(message).or(self.last_said.take());
                let blocks = message["message"]["content"].as_array().into_iter().flatten();
                let lists = blocks.filter(|block| block["name"] == "TodoWrite");
                out.events.extend(lists.map(|list| todo(&list["input"]["todos"], "content")));
                let id = message["message"]["id"].as_str().unwrap_or("");
                let streamed = self.streamed.contains(id);
                let blocks = message["message"]["content"].as_array().into_iter().flatten();
                if let Some(text) = blocks.filter_map(|block| string(&block["text"])).next_back() {
                    self.last_text = Some(text);
                }
                let events = events(message);
                self.note(&events);
                out.events.extend(
                    events
                        .into_iter()
                        .filter(|event| !(streamed && matches!(event, ChatEvent::Text { .. }))),
                );
            }
            // The window shows what the user sends by itself.
            "user" => {
                let events = events(message);
                self.note(&events);
                let steps = events.into_iter().filter(|e| !matches!(e, ChatEvent::Text { .. }));
                out.events.extend(steps);
            }
            "control_request" => self.control_request(message, out),
            "control_cancel_request" => {
                let id = string(&message["request_id"]).unwrap_or_default();
                if self.asked.remove(&id).is_some() {
                    out.events.push(ChatEvent::Answered { id });
                }
            }
            "result" => {
                let failed = message["is_error"] == true || message["subtype"] != "success";
                let stopped = std::mem::take(&mut self.stopped);
                let errors = message["errors"].as_array().into_iter().flatten();
                let errors: Vec<_> = errors.filter_map(Value::as_str).collect();
                let error = string(&message["result"])
                    .or_else(|| string(&json!(errors.join("\n"))))
                    .or_else(|| string(&message["subtype"]));
                let repeated = error == self.last_text.take();
                let error = error.filter(|_| failed && !stopped && !repeated);
                out.events.push(ChatEvent::Idle { error });
                let usage = json!({"subtype": "get_context_usage", "detail": "summary"});
                self.request(usage, Wait::Usage, out);
                // Those that the agent was waiting for have ended with it.
                let state = if stopped { ToolState::Stopped } else { ToolState::Done };
                let awaited = |id: &&String| self.is_awaited(id);
                for id in self.live.iter().filter(awaited).cloned().collect::<Vec<_>>() {
                    self.end(&id, state, None, out);
                }
            }
            _ => {}
        }
    }

    fn send(&mut self, text: &str, out: &mut Out) {
        self.stopped = false;
        let id = new_id();
        out.events.push(ChatEvent::Anchor {
            message: None,
            before: self.last_said.clone(),
            restore: Some(id.clone()),
        });
        out.write.push(json!({
            "type": "user",
            "uuid": id,
            "message": {"role": "user", "content": text},
            "parent_tool_use_id": null,
            "session_id": "default",
        }));
    }

    fn send_typed(&mut self, text: &str, out: &mut Out) {
        match command(text) {
            Some(("plan", rest)) => {
                self.set("mode", "plan", out);
                if rest.is_empty() {
                    out.events.push(ChatEvent::Idle { error: None });
                } else {
                    self.send(rest, out);
                }
            }
            _ => self.send(text, out),
        }
    }

    fn act(&mut self, act: &Act, out: &mut Out) {
        let (request, wait) = match act.clone() {
            Act::Restore { message, dry } => (
                json!({"subtype": "rewind_files", "user_message_id": message, "dry_run": dry}),
                Wait::Restore { message, dry },
            ),
            Act::Aside { id, question } => {
                (json!({"subtype": "side_question", "question": question}), Wait::Aside(id))
            }
            Act::Name { name } => {
                (json!({"subtype": "rename_session", "title": name}), Wait::Nothing)
            }
            Act::Title { about } => (
                json!({"subtype": "generate_session_title", "description": about, "persist": false}),
                Wait::Title,
            ),
            Act::Connect { server } => {
                (json!({"subtype": "mcp_reconnect", "serverName": server}), Wait::Connect)
            }
        };
        self.request(request, wait, out);
    }

    fn answer(&mut self, id: &str, answer: &Answer, out: &mut Out) {
        let Some(request) = self.asked.remove(id) else { return };
        let mut input = request["input"].clone();
        let response = match answer.choice {
            Choice::Deny => {
                let reason = answer.reason.as_deref().map_or("", str::trim);
                let message = if reason.is_empty() {
                    "The user said no.".to_owned()
                } else {
                    format!("The user said no, and wrote: {reason}")
                };
                json!({"behavior": "deny", "message": message})
            }
            choice => {
                if !answer.answers.is_empty() {
                    let answers =
                        answer.answers.iter().map(|(q, a)| (q.clone(), json!(a.join(", "))));
                    input["answers"] = Value::Object(answers.collect());
                }
                let mut response = json!({"behavior": "allow", "updatedInput": input});
                if let (Choice::AllowAlways, Some(rules)) = (choice, suggestions(&request)) {
                    response["updatedPermissions"] = rules.clone();
                }
                response
            }
        };
        out.write.push(answered(id, response));
        out.events.push(ChatEvent::Answered { id: id.into() });
    }

    fn interrupt(&mut self, out: &mut Out) {
        self.stopped = true;
        self.control(json!({"subtype": "interrupt"}), out);
    }

    fn look(&mut self, helper: &str, out: &mut Out) {
        if let Some(file) = self.past.get(helper) {
            match fs::read(file) {
                Ok(bytes) => {
                    let events = said(&lines(&bytes));
                    out.events.push(ChatEvent::Inside { id: helper.into(), events });
                    self.past.remove(helper);
                }
                Err(e) => out.events.push(ChatEvent::Problem { error: e.to_string() }),
            }
        } else if let Some(file) = self.outputs.get(helper)
            && let Ok(text) = end_of(file)
            && self.seen.get(helper) != Some(&text)
        {
            self.seen.insert(helper.into(), text.clone());
            out.events.push(output(helper, None, Some(text), None));
        }
    }

    fn stop(&mut self, helper: &str, out: &mut Out) {
        if self.live.contains(helper) {
            self.control(json!({"subtype": "stop_task", "task_id": helper}), out);
        }
    }

    fn set(&mut self, id: &str, value: &str, out: &mut Out) {
        match id {
            "model" => {
                self.control(json!({"subtype": "set_model", "model": value}), out);
                self.model = Some(value.into());
            }
            "effort" => {
                let settings = json!({"effortLevel": value});
                let request = json!({"subtype": "apply_flag_settings", "settings": settings});
                self.control(request, out);
            }
            "mode" if value != "bypassPermissions" => {
                self.control(json!({"subtype": "set_permission_mode", "mode": value}), out);
                return;
            }
            _ => return,
        }
        // Says what it has really become.
        self.control(json!({"subtype": "get_settings"}), out);
    }
}

fn commands(all: &Value) -> ChatEvent {
    let all = all.as_array().into_iter().flatten().filter_map(|c| {
        Command::new(&c["name"], &c["description"], &c["argumentHint"], c["builtin"] != true)
    });
    // Claude Code has it, but does not list it for other programs.
    let own = ["plan", "btw"];
    let mut commands: Vec<_> = own.map(Command::own).into();
    commands.extend(all.filter(|command| !own.contains(&command.name.as_str())));
    ChatEvent::Commands { commands }
}

/// What `suggestions` would allow from then on. Empty if that is not to be
/// offered.
fn grants(request: &Value) -> Vec<Grant> {
    let Some(suggestions) = suggestions(request) else { return Vec::new() };
    let mut grants = Vec::new();
    for update in suggestions.as_array().into_iter().flatten() {
        if update["mode"] == "bypassPermissions" {
            return Vec::new();
        }
        let place = string(&update["destination"]).unwrap_or("session".into());
        let mut add = |what: String| grants.push(Grant { what, place: place.clone() });
        match update["type"].as_str() {
            Some("addRules") if update["behavior"] == "allow" => {
                for rule in update["rules"].as_array().into_iter().flatten() {
                    let tool = string(&rule["toolName"]).unwrap_or("?".into());
                    add(match string(&rule["ruleContent"]) {
                        Some(content) => format!("{tool}({content})"),
                        None => tool,
                    });
                }
            }
            Some("addDirectories") => {
                let folders = update["directories"].as_array().into_iter().flatten();
                folders.filter_map(string).for_each(|path| add(format!("addDirectories: {path}")));
            }
            _ => add(fields(update, &["destination"])),
        }
    }
    grants
}

fn answered(id: &str, response: Value) -> Value {
    let response = json!({"subtype": "success", "request_id": id, "response": response});
    json!({"type": "control_response", "response": response})
}

/// The answer names the timer: "Scheduled one-shot task 160998a0 (…".
fn timer_of(input: &Value, answer: &str) -> Option<ChatEvent> {
    let is_id = |word: &&str| word.len() == 8 && word.bytes().all(|b| b.is_ascii_hexdigit());
    let id = answer.split(|c: char| !c.is_ascii_alphanumeric()).find(is_id)?;
    let plan = OwnTimer {
        cron: string(&input["cron"])?,
        message: string(&input["prompt"])?,
        once: input["recurring"] == false,
    };
    Some(ChatEvent::Timer { id: id.into(), plan: Some(plan) })
}

/// The name that a tool of Tandra has there.
fn own_tool(name: &str) -> Option<&str> {
    name.strip_prefix("mcp__")?.strip_prefix(OWN_SERVER)?.strip_prefix("__")
}

fn suggestions(request: &Value) -> Option<&Value> {
    let rules = &request["permission_suggestions"];
    rules.as_array().is_some_and(|rules| !rules.is_empty()).then_some(rules)
}

/// Answers go by the text of the question.
fn questions(request: &Value) -> Vec<Question> {
    let questions = request["input"]["questions"].as_array().into_iter().flatten();
    let question = |q: &Value| {
        let text = string(&q["question"])?;
        Some(Question {
            id: text.clone(),
            text,
            options: proposals(&q["options"]),
            several: q["multiSelect"] == true,
            secret: false,
        })
    };
    questions.filter_map(question).collect()
}

/// Tools whose `command` says what they do.
const SHELLS: [&str; 2] = ["Bash", "PowerShell"];

/// The change in a file, as lines with `-` and `+`.
fn change(input: &Value) -> String {
    let lines = |text: &str, sign: &str| {
        text.lines().map(|line| format!("{sign}{line}\n")).collect::<String>()
    };
    let one = |edit: &Value| {
        let old = edit["old_string"].as_str().unwrap_or("");
        let new = edit["new_string"].as_str().or(edit["content"].as_str()).unwrap_or("");
        lines(old, "-") + &lines(new, "+")
    };
    match input["edits"].as_array() {
        Some(edits) => edits.iter().map(one).collect(),
        None => one(input),
    }
}

/// A line that says what a tool does, and the rest of it.
fn describe(name: &str, input: &Value) -> (String, Option<String>) {
    let some = |text: String| (!text.is_empty()).then(|| shorten(text));
    if SHELLS.contains(&name)
        && let Some(command) = string(&input["command"])
    {
        return (command, None);
    }
    if let Some(plan) = string(&input["plan"]) {
        return (name.into(), Some(shorten(plan)));
    }
    if let Some(path) = string(&input["file_path"]) {
        return (format!("{name} · {path}"), some(change(input)));
    }
    let what = ["pattern", "url", "query", "description"];
    let what = what.iter().find_map(|field| string(&input[field]));
    let title = what.map_or(name.into(), |what| format!("{name} · {what}"));
    (title, some(fields(input, &[])))
}

/// All that a yes would allow. Nothing is shortened here.
fn whole(name: &str, input: &Value) -> String {
    let command = string(&input["command"]).filter(|_| SHELLS.contains(&name));
    let shown: &[&str] = if command.is_some() {
        &["command"]
    } else if matches!(name, "Edit" | "Write" | "MultiEdit") {
        // `change` has the texts. Fields of an edit in a list are kept.
        &["old_string", "new_string", "content"]
    } else {
        &[]
    };
    let change = if shown.len() == 3 { change(input) } else { String::new() };
    join(&[name.into(), command.unwrap_or_default(), fields(input, shown), change])
}

/// Of a whole message, as it is sent and as it is kept in the transcript.
fn events(message: &Value) -> Vec<ChatEvent> {
    let role = if message["type"] == "user" { Role::User } else { Role::Agent };
    let message_id = string(&message["message"]["id"]);
    let unique = string(&message["uuid"]).or(message_id).unwrap_or_default();
    let content = &message["message"]["content"];
    let whole = [json!({"type": "text", "text": content})];
    let blocks = content.as_array().map_or(&whole[..], Vec::as_slice);
    let event = |(i, block): (usize, &Value)| {
        let text = |role, text: &Value| {
            let id = format!("{unique}-{i}");
            Some(ChatEvent::Text { id, role, text: string(text)?, append: false })
        };
        match block["type"].as_str()? {
            "text" => text(role, &block["text"]),
            "thinking" => text(Role::Thought, &block["thinking"]),
            "tool_use" => {
                let (title, detail) = describe(block["name"].as_str()?, &block["input"]);
                Some(ChatEvent::Tool {
                    id: string(&block["id"])?,
                    title: Some(title),
                    detail,
                    output: None,
                    state: Some(ToolState::Running),
                })
            }
            "tool_result" => {
                let parts = block["content"].as_array().into_iter().flatten();
                let parts: Vec<_> = parts.filter_map(|part| part["text"].as_str()).collect();
                let output = string(&block["content"]).or_else(|| string(&json!(parts.join("\n"))));
                Some(ChatEvent::Tool {
                    id: string(&block["tool_use_id"])?,
                    title: None,
                    detail: None,
                    output: output.map(shorten),
                    state: Some(if block["is_error"] == true {
                        ToolState::Failed
                    } else {
                        ToolState::Done
                    }),
                })
            }
            _ => None,
        }
    };
    blocks.iter().enumerate().filter_map(event).collect()
}

/// What was said before, from the lines of the transcript.
pub fn history(lines: &[Value]) -> Vec<ChatEvent> {
    let ours: Vec<_> = lines.iter().filter(|line| line["isSidechain"] != true).cloned().collect();
    // Where each message of the user can be taken back.
    let mut last = None;
    let mut anchors = HashMap::new();
    for line in &ours {
        match line["type"].as_str() {
            Some("assistant") => last = said_by(line).or(last),
            Some("user") => {
                anchors.extend(string(&line["uuid"]).map(|id| (id, last.clone())));
            }
            _ => {}
        }
    }
    let marked = |event: ChatEvent| {
        let anchor = match &event {
            ChatEvent::Text { id, role: Role::User, .. } => {
                id.rsplit_once('-').and_then(|(line, _)| {
                    let before = anchors.get(line)?.clone();
                    let (message, restore) = (Some(id.clone()), Some(line.to_owned()));
                    Some(ChatEvent::Anchor { message, before, restore })
                })
            }
            _ => None,
        };
        [Some(event), anchor].into_iter().flatten()
    };
    said(&ours).into_iter().flat_map(marked).collect()
}

fn said_by(line: &Value) -> Option<String> {
    string(&line["uuid"])
}

/// Those that a fork keeps: the steps that have started them are still there.
pub fn kept(helpers: Vec<PastHelper>, lines: &[Value]) -> Vec<PastHelper> {
    let blocks = |line: &Value| line["message"]["content"].as_array().cloned().unwrap_or_default();
    let steps: Vec<_> =
        lines.iter().flat_map(blocks).filter_map(|block| string(&block["id"])).collect();
    let is_kept = |one: &PastHelper| one.tool.as_ref().is_some_and(|tool| steps.contains(tool));
    helpers.into_iter().filter(is_kept).collect()
}

/// The lines that a fork keeps.
pub fn upto<'a>(lines: &'a [Value], last: Option<&str>) -> &'a [Value] {
    let at = last.and_then(|last| lines.iter().position(|line| line["uuid"] == last));
    at.map_or(lines, |at| &lines[..=at])
}

pub fn past(helper: &PastHelper) -> ChatEvent {
    ChatEvent::Helper {
        id: helper.id.clone(),
        parent: None,
        kind: HelperKind::Agent,
        title: helper.title.clone(),
        tool: helper.tool.clone(),
        state: Some(ToolState::Done),
        note: None,
        can_stop: false,
    }
}

fn lines(bytes: &[u8]) -> Vec<Value> {
    bytes.split(|b| *b == b'\n').filter_map(|line| serde_json::from_slice(line).ok()).collect()
}

/// The end of an output, which can be long and may still grow.
fn end_of(file: &Path) -> io::Result<String> {
    const LIMIT: u64 = 20_000;
    let mut file = File::open(file)?;
    let start = file.metadata()?.len().saturating_sub(LIMIT);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(LIMIT).read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn said(lines: &[Value]) -> Vec<ChatEvent> {
    let shown = lines.iter();
    let shown = shown.filter(|line| line["isMeta"] != true && line["isCompactSummary"] != true);
    let mut all: Vec<_> = shown
        .filter(|line| line["type"] == "user" || line["type"] == "assistant")
        .flat_map(events)
        // Commands and notes that Claude Code puts into messages of the user.
        .filter(|event| {
            !matches!(event, ChatEvent::Text { role: Role::User, text, .. } if is_note(text))
        })
        .collect();
    // Nothing runs any more, even if there is no result.
    for event in &mut all {
        if let ChatEvent::Tool { state: Some(state @ ToolState::Running), .. } = event {
            *state = ToolState::Done;
        }
    }
    all
}

fn is_note(text: &str) -> bool {
    let tags = ["<command-", "<local-command", "<system-reminder", "<task-notification", "<ide_"];
    tags.iter().any(|tag| text.trim_start().starts_with(tag))
}
