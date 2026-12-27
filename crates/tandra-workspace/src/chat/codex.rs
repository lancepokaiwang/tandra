//! `codex app-server`: JSON-RPC without the version field, one message a line.
//! <https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde_json::{Value, json};

use super::{
    Act, Answer, ChatEvent, Choice, Command, Fork, Goal, GoalAction, GoalStatus, Grant, HelperKind,
    Kind, Named, OWN_SERVER, Out, Question, Role, Server, ServerState, Setting, ToolState,
    Translator, ask, command, fields, for_window, join, news, output, plain, proposals, shorten,
    string, todo,
};

const INITIALIZE: u64 = 1;
const THREAD: u64 = 2;
/// Begins the id of a question for what a helper has done.
const LOOK: &str = "look:";

/// Begins the id of a message in the middle of a turn.
const STEER: &str = "steer:";

/// Begins the id of the fork for a question beside the conversation.
const ASIDE: &str = "aside:";
/// Begins the id of the question itself, before the thread that it goes to.
const QUESTION: &str = "question:";

/// What the agent may do without asking, like the choices in Codex itself.
const READ: &str = "read";
const ASK: &str = "ask";
const AUTO: &str = "auto";

/// The effort with which Codex works on by itself, and rests in between.
const PERSISTENT: &str = "persistent";

/// Begins a turn for a goal that Codex knows already.
const GO_ON: &str = "Go on with the goal.";

pub struct Codex {
    root: String,
    resume: Option<String>,
    thread: Option<String>,
    turn: Option<String>,
    /// Messages from before the tool was ready, and whether the user has typed them.
    waiting: Vec<(String, bool)>,
    last_id: u64,
    /// Questions to the user, by the id that the window gets.
    asked: HashMap<String, Value>,
    /// Changes of files that may still be asked about, by the id of the item.
    changed: HashMap<String, String>,
    /// The user has stopped a turn that has no id yet.
    stop: bool,
    models: Vec<Value>,
    /// It has named its models, or has failed to.
    told: bool,
    model: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
    /// Goes with the next message, and counts from then on.
    changes: serde_json::Map<String, Value>,
    /// Threads of helpers, with the turn that runs.
    helpers: HashMap<String, Option<String>>,
    /// Helpers from before, whose items did not come yet.
    unread: HashSet<String>,
    /// Commands that run, with what they do and have printed.
    commands: HashMap<String, (String, String)>,
    /// Those of them that go on after the turn.
    behind: HashSet<String>,
    skills: Vec<Command>,
    /// The files of the skills, by their names.
    paths: HashMap<String, String>,
    /// Codex begins the next turn for its goal by itself.
    pursues: bool,
    /// The goal is paused only until a turn has brought what the user has chosen.
    renews: bool,
    /// Codex has heard of that pause, so it begins no turn by itself.
    paused: bool,
    /// Has begun a turn here. Until then, one can only be from before.
    begun: bool,
    /// Said in a turn that ends for it, so that the next one has the new settings.
    held: Vec<String>,
    /// Messages in the middle of a turn that Codex has not taken yet.
    steered: HashMap<String, String>,
    /// The conversation is a new one with what was said in `resume`.
    fork: Option<Fork>,
    /// The turn that has ended last, where a fork can begin.
    last_turn: Option<String>,
    /// The window has sent something that has no turn yet.
    fresh: bool,
    /// Questions beside the conversation by their threads, with the answer so far.
    asides: HashMap<String, (String, Option<String>)>,
    servers: Vec<Server>,
}

impl Codex {
    pub fn new(root: &Path, resume: Option<String>) -> Self {
        Self {
            root: root.to_string_lossy().into_owned(),
            resume,
            thread: None,
            turn: None,
            waiting: Vec::new(),
            last_id: THREAD,
            asked: HashMap::new(),
            changed: HashMap::new(),
            stop: false,
            models: Vec::new(),
            told: false,
            model: None,
            effort: None,
            mode: None,
            changes: serde_json::Map::new(),
            helpers: HashMap::new(),
            unread: HashSet::new(),
            commands: HashMap::new(),
            behind: HashSet::new(),
            skills: Vec::new(),
            paths: HashMap::new(),
            pursues: false,
            renews: false,
            paused: false,
            begun: false,
            held: Vec::new(),
            steered: HashMap::new(),
            fork: None,
            last_turn: None,
            fresh: false,
            asides: HashMap::new(),
            servers: Vec::new(),
        }
    }

    pub fn fork(mut self, fork: Option<Fork>) -> Self {
        self.fork = fork;
        self
    }

    /// The fork for a question is there, or it is not.
    fn begin_aside(&mut self, id: &str, message: &Value, out: &mut Out) {
        let Some(question) = self.steered.remove(&format!("{ASIDE}{id}")) else { return };
        let Some(thread) = string(&message["result"]["thread"]["id"]) else {
            let error = string(&message["error"]["message"]);
            out.events.push(ChatEvent::Aside { id: id.into(), text: None, error });
            return;
        };
        let text = format!(
            "This is a question beside the work. Answer only this, change nothing, and do not go on with the work: {question}"
        );
        let params = json!({"threadId": thread, "input": [said(&text)]});
        out.write.push(
            json!({"id": format!("{QUESTION}{thread}"), "method": "turn/start", "params": params}),
        );
        self.asides.insert(thread, (id.into(), None));
    }

    fn aside(&mut self, thread: &str, method: &str, params: &Value, out: &mut Out) {
        let item = &params["item"];
        if method == "item/completed" && item["type"] == "agentMessage" {
            if let Some((_, answer)) = self.asides.get_mut(thread) {
                *answer = string(&item["text"]);
            }
        } else if method == "turn/completed"
            && let Some((id, text)) = self.asides.remove(thread)
        {
            let error = string(&params["turn"]["error"]["message"]);
            let unknown = || "there was no answer".to_owned();
            let error = error.or_else(|| text.is_none().then(unknown));
            let text = text.filter(|_| error.is_none());
            out.events.push(ChatEvent::Aside { id, text, error });
            let params = json!({"threadId": thread});
            out.write
                .push(json!({"id": "aside", "method": "thread/unsubscribe", "params": params}));
        }
    }

    fn keep_server(&mut self, params: &Value, out: &mut Out) {
        let Some(name) = string(&params["name"]) else { return };
        let before = self.servers.clone();
        self.servers.retain(|server| server.name != name);
        if params["status"] == "failed" {
            let login = params["failureReason"] == "reauthenticationRequired";
            let state = if login { ServerState::NeedsLogin } else { ServerState::Failed };
            let error = string(&params["error"]);
            self.servers.push(Server { name, state, error, can_connect: false });
        }
        if self.servers != before {
            out.events.push(ChatEvent::Servers { servers: self.servers.clone() });
        }
    }

    /// Something that begins a turn. If it fails, there is none.
    fn begin_with(&mut self, method: &str, params: Value, out: &mut Out) {
        self.last_id += 1;
        self.stop = false;
        self.begun = true;
        out.write.push(json!({"id": self.last_id, "method": method, "params": params}));
    }

    fn start_turn(&mut self, thread: &str, text: &str, out: &mut Out) {
        self.start_with(thread, json!([said(text)]), out);
    }

    /// Only this brings what the user has chosen since the last turn.
    fn start_with(&mut self, thread: &str, input: Value, out: &mut Out) {
        let mut params = std::mem::take(&mut self.changes);
        params.insert("threadId".into(), json!(thread));
        params.insert("input".into(), input);
        self.begin_with("turn/start", Value::Object(params), out);
    }

    fn set_goal(&self, mut params: Value, out: &mut Out) {
        params["threadId"] = json!(self.thread);
        out.write.push(json!({"id": "goal", "method": "thread/goal/set", "params": params}));
    }

    /// Only a turn that Tandra begins brings the new settings, so Codex must not begin the next.
    fn renew(&mut self, out: &mut Out) {
        self.renews = true;
        self.paused = false;
        self.set_goal(json!({"status": "paused"}), out);
    }

    /// Lets the goal go on with what the user has chosen meanwhile.
    fn keep_up(&mut self, out: &mut Out) {
        if !self.pursues || self.renews || self.changes.is_empty() {
            return;
        }
        self.renew(out);
        // Codex goes on with a goal from before at once, but has forgotten the mode.
        if !self.begun {
            self.end_turn(out);
        }
    }

    /// Begins the turn that had to wait for the end of another. Whether there was one.
    fn go_on(&mut self, out: &mut Out) -> bool {
        let Some(thread) = self.thread.clone().filter(|_| self.turn.is_none()) else {
            return false;
        };
        let held = std::mem::take(&mut self.held);
        if held.is_empty() && !(self.renews && self.paused) {
            return false;
        }
        if held.is_empty() {
            self.start_turn(&thread, GO_ON, out);
        } else {
            let input = held.iter().map(|text| said(text)).collect();
            self.start_with(&thread, input, out);
        }
        if std::mem::take(&mut self.renews) {
            self.set_goal(json!({"status": "active"}), out);
        }
        true
    }

    /// The answer to this says nothing: the turn ends as always.
    fn end_turn(&self, out: &mut Out) {
        if let (Some(thread), Some(turn)) = (&self.thread, &self.turn) {
            out.write.push(json!({
                "id": "interrupt",
                "method": "turn/interrupt",
                "params": {"threadId": thread, "turnId": turn},
            }));
        }
    }

    /// Whether it was a command, which Codex does not look for in a message.
    fn run(&mut self, text: &str, out: &mut Out) -> bool {
        let (Some(thread), Some((name, rest))) = (self.thread.clone(), command(text)) else {
            return false;
        };
        match name {
            "compact" => {
                self.begin_with("thread/compact/start", json!({"threadId": thread}), out);
            }
            "review" if self.changes.is_empty() => {
                let target = if rest.is_empty() {
                    json!({"type": "uncommittedChanges"})
                } else {
                    json!({"type": "custom", "instructions": rest})
                };
                let params = json!({"threadId": thread, "target": target});
                self.begin_with("review/start", params, out);
            }
            // A review of its own would not have the mode that was just chosen.
            "review" => {
                let what = if rest.is_empty() { "Look at the uncommitted changes." } else { rest };
                let text = format!("Review this, and do not change any files. {what}");
                self.start_turn(&thread, &text, out);
            }
            "goal" | PERSISTENT if rest.is_empty() => refuse("the goal is missing", out),
            "goal" | PERSISTENT if self.model().is_some_and(can_persist) => {
                self.set("effort", PERSISTENT, out);
                self.start_turn(&thread, rest, out);
            }
            PERSISTENT => refuse("this model has no persistent mode", out),
            "goal" => {
                // On its own, the goal would begin without what was chosen.
                self.set_goal(json!({"objective": rest, "status": "paused"}), out);
                self.start_turn(&thread, rest, out);
                self.set_goal(json!({"status": "active"}), out);
            }
            name => {
                let Some(path) = self.paths.get(name) else { return false };
                let skill = json!({"type": "skill", "name": name, "path": path});
                self.start_with(&thread, json!([said(text), skill]), out);
            }
        }
        true
    }

    fn model(&self) -> Option<&Value> {
        self.models.iter().find(|m| m["model"].as_str() == self.model.as_deref())
    }

    fn keep_goal(&mut self, goal: &Value, out: &mut Out) {
        let mut goal = goal_of(goal);
        if self.renews {
            match goal.as_mut().map(|goal| &mut goal.status) {
                Some(GoalStatus::Active) => {}
                // It was not the user who has paused it.
                Some(status @ GoalStatus::Paused) => {
                    self.paused = true;
                    *status = GoalStatus::Active;
                }
                _ => self.renews = false,
            }
        }
        self.pursues = goal.as_ref().is_some_and(|goal| goal.status == GoalStatus::Active);
        out.events.push(ChatEvent::Goal { goal });
        self.keep_up(out);
        self.go_on(out);
    }

    fn settings(&self) -> ChatEvent {
        let models = self.models.iter().filter_map(|model| {
            let value = string(&model["model"])?;
            Some(Named { name: string(&model["displayName"]).unwrap_or(value.clone()), value })
        });
        let efforts = self.model().and_then(|m| m["supportedReasoningEfforts"].as_array());
        let efforts = efforts.into_iter().flatten().filter_map(|e| e["reasoningEffort"].as_str());
        let efforts = plain(&efforts.collect::<Vec<_>>());
        let modes = plain(&[READ, ASK, AUTO]);
        let settings = [
            Setting::new("model", Kind::Model, self.model.clone(), models.collect()),
            Setting::new("effort", Kind::Effort, self.effort.clone(), efforts),
            Setting::new("mode", Kind::Mode, self.mode.clone(), modes),
        ];
        ChatEvent::Settings { settings: settings.into_iter().flatten().collect() }
    }

    fn commands(&self) -> ChatEvent {
        let mut commands = vec![Command::own("goal")];
        if self.models.iter().any(can_persist) {
            commands.push(Command::own(PERSISTENT));
        }
        commands.extend(["compact", "review", "btw"].map(Command::own));
        commands.extend(self.skills.iter().cloned());
        ChatEvent::Commands { commands }
    }

    fn list_skills(&self, out: &mut Out) {
        let params = json!({"cwds": [self.root]});
        out.write.push(json!({"id": "skills", "method": "skills/list", "params": params}));
    }

    /// Without an answer, the others can still be used.
    fn keep_skills(&mut self, result: &Value) {
        self.skills.clear();
        self.paths.clear();
        let folders = result["data"].as_array().into_iter().flatten();
        let skills = folders.flat_map(|f| f["skills"].as_array().into_iter().flatten());
        for skill in skills.filter(|skill| skill["enabled"] == true) {
            let short = Some(&skill["shortDescription"]).filter(|text| text.is_string());
            let description = short.unwrap_or(&skill["description"]);
            let command = Command::new(&skill["name"], description, &Value::Null, true);
            if let (Some(command), Some(path)) = (command, string(&skill["path"])) {
                self.paths.insert(command.name.clone(), path);
                self.skills.push(command);
            }
        }
    }

    fn begin(&mut self, turn: Option<String>, out: &mut Out) {
        self.turn = turn.or(self.turn.take());
        if self.turn.is_some() && std::mem::take(&mut self.stop) {
            self.interrupt(out);
        }
    }

    fn default_effort(&self) -> Option<String> {
        string(&self.model()?["defaultReasoningEffort"])
    }

    fn response(&mut self, id: u64, message: &Value, out: &mut Out) {
        if let Some(error) = message["error"]["message"].as_str() {
            // Without a conversation, nothing can be done here.
            if id <= THREAD {
                out.fatal = Some(error.into());
            } else if self.turn.is_some() {
                // Another turn has begun first, and goes on.
                out.events.push(ChatEvent::Problem { error: error.into() });
            } else {
                out.events.push(ChatEvent::Idle { error: Some(error.into()) });
            }
            return;
        }
        let result = &message["result"];
        match id {
            INITIALIZE => {
                out.write.push(json!({"method": "initialized"}));
                // Codex itself decides what an earlier conversation starts with.
                out.write.push(match &self.resume {
                    Some(id) if self.fork.is_some() => {
                        let mut params = json!({"threadId": id});
                        if let Some(turn) = self.fork.as_ref().and_then(|fork| fork.upto.as_ref()) {
                            params["lastTurnId"] = json!(turn);
                        }
                        json!({"id": THREAD, "method": "thread/fork", "params": params})
                    }
                    Some(id) => {
                        json!({"id": THREAD, "method": "thread/resume", "params": {"threadId": id}})
                    }
                    None => {
                        json!({"id": THREAD, "method": "thread/start", "params": {"cwd": self.root}})
                    }
                });
            }
            THREAD => {
                let Some(thread) = string(&result["thread"]["id"]) else { return };
                let turns = result["thread"]["turns"].as_array().into_iter().flatten();
                let mut last = None;
                let mut anchors = HashMap::new();
                for turn in turns.clone() {
                    let mut items = turn["items"].as_array().into_iter().flatten();
                    // Another one in the same turn cannot be told from it.
                    let first = items.find(|item| item["type"] == "userMessage");
                    let first = first.and_then(|item| string(&item["id"]));
                    anchors.extend(first.map(|id| (id, last.clone())));
                    last = string(&turn["id"]).or(last);
                }
                self.last_turn = last;
                for item in turns.flat_map(|turn| turn["items"].as_array().into_iter().flatten()) {
                    out.events.extend(event(item, true));
                    let message = string(&item["id"]);
                    if let Some(before) = message.as_ref().and_then(|id| anchors.remove(id)) {
                        out.events.push(ChatEvent::Anchor { message, before, restore: None });
                    }
                    for helper in started(item, None, ToolState::Done) {
                        if let ChatEvent::Helper { id, .. } = &helper {
                            self.unread.insert(id.clone());
                        }
                        out.events.push(helper);
                    }
                }
                self.thread = Some(thread.clone());
                let model = string(&result["model"]);
                self.model.clone_from(&model);
                self.effort = string(&result["reasoningEffort"]);
                self.mode = Some(mode(result).into());
                out.write.push(json!({"id": "models", "method": "model/list", "params": {}}));
                out.events.push(self.settings());
                out.events.push(ChatEvent::Ready { conversation: Some(thread.clone()), model });
                for (text, typed) in std::mem::take(&mut self.waiting) {
                    self.fresh = true;
                    if !typed || !self.run(&text, out) {
                        self.start_turn(&thread, &text, out);
                    }
                }
                self.list_skills(out);
                if self.resume.is_some() && self.fork.is_none() {
                    let params = json!({"threadId": thread});
                    out.write
                        .push(json!({"id": "goal", "method": "thread/goal/get", "params": params}));
                }
            }
            _ => {
                let turn = string(&result["turn"]["id"]);
                self.begin(turn, out);
            }
        }
    }

    fn request(&mut self, message: &Value, out: &mut Out) {
        let (method, params) = (message["method"].as_str().unwrap_or(""), &message["params"]);
        let reason = string(&params["reason"]).unwrap_or_default();
        let id = message["id"].to_string();
        // It was only asked, and must not do anything.
        if params["threadId"].as_str().is_some_and(|thread| self.asides.contains_key(thread)) {
            let result = match method {
                "mcpServer/elicitation/request" => {
                    json!({"action": "decline", "content": null, "_meta": null})
                }
                "item/tool/requestUserInput" => json!({"answers": {}}),
                "item/permissions/requestApproval" => json!({"permissions": {}, "scope": "turn"}),
                _ => json!({"decision": "decline"}),
            };
            out.write.push(json!({"id": message["id"], "result": result}));
            return;
        }
        let every = vec![Choice::Allow, Choice::AllowAlways, Choice::Deny];
        let once = vec![Choice::Allow, Choice::Deny];
        // Codex says only that it lasts as long as the conversation is open.
        let session = |what: &str| vec![Grant { what: what.into(), place: "session".into() }];
        let named = |name: &str, value: &Value| {
            string(value).map(|value| format!("{name}: {value}")).unwrap_or_default()
        };
        let mut event = match method {
            "item/commandExecution/requestApproval" => {
                let kind = Some(&params["kind"]).filter(|kind| **kind != "command");
                let detail = [
                    string(&params["command"]).unwrap_or_default(),
                    named("kind", kind.unwrap_or(&Value::Null)),
                    fields(&params["networkApprovalContext"], &[]),
                    named("cwd", &params["cwd"]),
                    reason,
                ];
                // For the reason alone, nobody can decide.
                let known = detail[..3].iter().any(|part| !part.is_empty());
                let detail = if known { join(&detail) } else { String::new() };
                ask(id.clone(), "command", detail, every, session("same_command"))
            }
            "item/fileChange/requestApproval" => {
                let item = string(&params["itemId"]).unwrap_or_default();
                let change = self.changed.get(&item).cloned().unwrap_or_default();
                let folder = named("folder", &params["grantRoot"]);
                let known = !change.is_empty() || !folder.is_empty();
                let detail = if known { join(&[folder, reason, change]) } else { String::new() };
                ask(id.clone(), "change", detail, every, session("same_files"))
            }
            "item/permissions/requestApproval" => {
                let more = fields(&params["permissions"], &[]);
                let detail = join(&[more, named("cwd", &params["cwd"]), reason]);
                ask(id.clone(), "permissions", detail, every, session("same_permissions"))
            }
            "item/tool/requestUserInput" => {
                let questions = params["questions"].as_array().into_iter().flatten();
                let questions = questions.map(|q| Question {
                    id: string(&q["id"]).unwrap_or_default(),
                    text: string(&q["question"]).unwrap_or_default(),
                    options: proposals(&q["options"]),
                    several: false,
                    secret: q["isSecret"] == true,
                });
                ChatEvent::Ask {
                    id: id.clone(),
                    title: "question".into(),
                    detail: String::new(),
                    choices: once,
                    always: Vec::new(),
                    questions: questions.collect(),
                    helper: None,
                }
            }
            "mcpServer/elicitation/request"
                if params["serverName"] == OWN_SERVER
                    && params["_meta"]["codex_approval_kind"] == "mcp_tool_call" =>
            {
                out.write.push(json!({"id": message["id"], "result": accepted()}));
                return;
            }
            "mcpServer/elicitation/request" => {
                let text = string(&params["message"]).unwrap_or_default();
                let server = string(&params["serverName"]).unwrap_or_default();
                // Tandra has no forms, so one that needs them can only be refused.
                let needs = &params["requestedSchema"]["required"];
                let form = needs.as_array().is_some_and(|fields| !fields.is_empty());
                let simple = !form && params["mode"] != "url";
                let choices = if simple { once } else { vec![Choice::Deny] };
                let more = fields(&params["_meta"], &[]);
                ask(id.clone(), "tool", join(&[server, text, more]), choices, Vec::new())
            }
            _ => {
                let error = json!({"code": -32601, "message": "not supported by Tandra"});
                out.write.push(json!({"id": message["id"], "error": error}));
                return;
            }
        };
        if let ChatEvent::Ask { helper, .. } = &mut event {
            *helper = string(&params["threadId"]).filter(|id| self.thread.as_ref() != Some(id));
        }
        self.asked.insert(id, message.clone());
        out.events.push(event);
    }

    /// What an item says, of the agent or of a helper.
    fn item(&mut self, method: &str, params: &Value) -> Option<ChatEvent> {
        let id = || string(&params["itemId"]).unwrap_or_default();
        let text = || string(&params["delta"]).unwrap_or_default();
        let delta = |role| Some(ChatEvent::Text { id: id(), role, text: text(), append: true });
        let item = &params["item"];
        match method {
            "item/started" => {
                if let (Some(id), "fileChange") =
                    (string(&item["id"]), item["type"].as_str().unwrap_or(""))
                {
                    self.changed.insert(id, changes(item));
                }
                event(item, false)
            }
            "item/completed" => {
                self.changed.remove(item["id"].as_str().unwrap_or_default());
                event(item, true)
            }
            "item/agentMessage/delta" => delta(Role::Agent),
            "item/reasoning/summaryTextDelta" => delta(Role::Thought),
            "item/commandExecution/outputDelta" => {
                Some(ChatEvent::Output { id: id(), text: text() })
            }
            _ => None,
        }
    }

    /// Helpers of the agent have threads of their own.
    fn helper(&mut self, thread: &str, method: &str, params: &Value, out: &mut Out) {
        match method {
            "turn/started" => {
                self.helpers.insert(thread.into(), string(&params["turn"]["id"]));
                out.events.push(ChatEvent::Helper {
                    id: thread.into(),
                    parent: None,
                    kind: HelperKind::Agent,
                    title: None,
                    tool: None,
                    state: Some(ToolState::Running),
                    note: None,
                    can_stop: true,
                });
            }
            "turn/completed" => {
                self.helpers.insert(thread.into(), None);
                let error = string(&params["turn"]["error"]["message"]);
                let state = match params["turn"]["status"].as_str() {
                    _ if error.is_some() => ToolState::Failed,
                    Some("interrupted") => ToolState::Stopped,
                    _ => ToolState::Done,
                };
                out.events.push(news(thread, HelperKind::Agent, state, error));
            }
            _ => {
                let Some(event) = self.item(method, params) else { return };
                out.events.push(ChatEvent::Inside { id: thread.into(), events: vec![event] });
                out.events.extend(started(&params["item"], Some(thread), ToolState::Running));
            }
        }
    }

    /// Commands can go on after the agent has answered.
    fn command(&mut self, method: &str, params: &Value, out: &mut Out) {
        let item = &params["item"];
        let id = item["id"].as_str().or(params["itemId"].as_str()).unwrap_or_default();
        match method {
            "item/started" if item["type"] == "commandExecution" => {
                let command = without_shell(item["command"].as_str().unwrap_or_default());
                self.commands.insert(id.into(), (command, String::new()));
            }
            "item/commandExecution/outputDelta" => {
                let Some((_, printed)) = self.commands.get_mut(id) else { return };
                let text = params["delta"].as_str().unwrap_or_default();
                if self.behind.contains(id) {
                    let events = vec![ChatEvent::Output { id: id.into(), text: text.into() }];
                    out.events.push(ChatEvent::Inside { id: id.into(), events });
                } else if printed.len() < 20_000 {
                    printed.push_str(text);
                }
            }
            "item/completed" if self.commands.remove(id).is_some() && self.behind.remove(id) => {
                let failed = matches!(item["status"].as_str(), Some("failed" | "declined"));
                let state = if failed { ToolState::Failed } else { ToolState::Done };
                let printed = string(&item["aggregatedOutput"]).map(shorten);
                out.events.push(output(id, None, printed, Some(state)));
                out.events.push(news(id, HelperKind::Task, state, None));
            }
            "turn/completed" => {
                // Codex may never say how these have ended.
                if matches!(params["turn"]["status"].as_str(), Some("interrupted" | "failed")) {
                    self.commands.retain(|id, _| self.behind.contains(id));
                }
                for (id, (command, printed)) in &self.commands {
                    if !self.behind.insert(id.clone()) {
                        continue;
                    }
                    out.events.push(ChatEvent::Helper {
                        id: id.clone(),
                        parent: None,
                        kind: HelperKind::Task,
                        title: Some(command.clone()),
                        tool: Some(id.clone()),
                        state: Some(ToolState::Running),
                        note: None,
                        can_stop: false,
                    });
                    let printed = Some(printed.clone()).filter(|text| !text.is_empty());
                    let running = Some(ToolState::Running);
                    out.events.push(output(id, Some(command.clone()), printed, running));
                }
            }
            _ => {}
        }
    }

    fn notification(&mut self, method: &str, params: &Value, out: &mut Out) {
        let item = &params["item"];
        if method == "item/completed"
            && item["type"] == "mcpToolCall"
            && item["server"] == OWN_SERVER
            && item["status"] == "completed"
        {
            let texts = item["result"]["content"].as_array().into_iter().flatten();
            let tool = item["tool"].as_str().unwrap_or_default();
            let mut texts = texts.filter_map(|t| t["text"].as_str());
            out.events.extend(texts.find_map(|text| for_window(tool, text)));
        }
        // Helpers can ask, too.
        if method == "serverRequest/resolved" {
            let id = params["requestId"].to_string();
            if self.asked.remove(&id).is_some() {
                out.events.push(ChatEvent::Answered { id });
            }
            return;
        }
        if let Some(thread) = params["threadId"].as_str()
            && self.asides.contains_key(thread)
        {
            return self.aside(thread, method, params, out);
        }
        if let Some(thread) = params["threadId"].as_str()
            && self.thread.as_deref().is_some_and(|ours| ours != thread)
        {
            self.helper(thread, method, params, out);
            return;
        }
        match method {
            "skills/changed" => self.list_skills(out),
            "thread/goal/updated" => self.keep_goal(&params["goal"], out),
            "thread/goal/cleared" => self.keep_goal(&Value::Null, out),
            "mcpServer/startupStatus/updated" => self.keep_server(params, out),
            "thread/tokenUsage/updated" => {
                let usage = &params["tokenUsage"];
                let size = usage["modelContextWindow"].as_u64();
                let usage = usage["last"]["totalTokens"].as_u64().zip(size);
                out.events.extend(usage.map(|(used, size)| ChatEvent::Usage { used, size }));
            }
            "turn/plan/updated" => out.events.push(todo(&params["plan"], "step")),
            "turn/started" => {
                out.events.push(ChatEvent::Working);
                if std::mem::take(&mut self.fresh) {
                    let before = self.last_turn.clone();
                    out.events.push(ChatEvent::Anchor { message: None, before, restore: None });
                }
                self.begin(string(&params["turn"]["id"]), out);
            }
            "item/started" if item["type"] == "sleep" => {
                let end = item["startedAtMs"].as_i64().zip(item["durationMs"].as_i64());
                out.events.push(ChatEvent::Resting { until: end.map(|(at, long)| at + long) });
            }
            "item/completed" if item["type"] == "sleep" => out.events.push(ChatEvent::Awake),
            // The window shows what the user sends by itself.
            _ if params["item"]["type"] == "userMessage" => {}
            "turn/completed" => {
                self.last_turn = string(&params["turn"]["id"]).or(self.last_turn.take());
                self.turn = None;
                self.stop = false;
                let error = string(&params["turn"]["error"]["message"]);
                // What was said has ended it, and the agent goes on with that.
                let goes_on = !self.held.is_empty();
                out.events.push(if goes_on { ChatEvent::Awake } else { ChatEvent::Idle { error } });
                self.go_on(out);
            }
            _ => {
                out.events.extend(self.item(method, params));
                out.events.extend(started(&params["item"], None, ToolState::Running));
            }
        }
        self.command(method, params, out);
    }
}

impl Translator for Codex {
    fn settings_known(&self) -> bool {
        self.told
    }

    fn start(&mut self, out: &mut Out) {
        let client = json!({
            "name": "tandra",
            "title": "Tandra",
            "version": env!("CARGO_PKG_VERSION"),
        });
        out.write.push(
            json!({"id": INITIALIZE, "method": "initialize", "params": {"clientInfo": client}}),
        );
    }

    fn line(&mut self, message: &Value, out: &mut Out) {
        match (message["method"].as_str(), message.get("id")) {
            (Some(_), Some(_)) => self.request(message, out),
            (Some(method), None) => self.notification(method, &message["params"], out),
            (None, Some(id)) => {
                if let Some(id) = id.as_u64() {
                    self.response(id, message, out);
                } else if let Some(aside) = id.as_str().and_then(|id| id.strip_prefix(ASIDE)) {
                    self.begin_aside(aside, message, out);
                } else if let Some(thread) = id.as_str().and_then(|id| id.strip_prefix(QUESTION))
                    && message["error"].is_object()
                    && let Some((id, _)) = self.asides.remove(thread)
                {
                    let error = string(&message["error"]["message"]);
                    out.events.push(ChatEvent::Aside { id, text: None, error });
                } else if let Some(helper) = id.as_str().and_then(|id| id.strip_prefix(LOOK)) {
                    if let Some(error) = string(&message["error"]["message"]) {
                        self.unread.insert(helper.into());
                        out.events.push(ChatEvent::Problem { error });
                        return;
                    }
                    let turns = message["result"]["thread"]["turns"].as_array();
                    let items = turns.into_iter().flatten().filter_map(|t| t["items"].as_array());
                    let events = items.flatten().filter_map(|item| event(item, true)).collect();
                    out.events.push(ChatEvent::Inside { id: helper.into(), events });
                } else if let Some(text) = id.as_str().and_then(|id| self.steered.remove(id)) {
                    // The turn has ended meanwhile.
                    if message["error"].is_object() {
                        out.events.push(ChatEvent::Working);
                        self.send(&text, out);
                    }
                } else if id == "goal" {
                    if let Some(error) = string(&message["error"]["message"]) {
                        out.events.push(ChatEvent::Problem { error });
                    } else if let Some(goal) = message["result"].get("goal") {
                        self.keep_goal(goal, out);
                    }
                } else if id == "skills" {
                    self.keep_skills(&message["result"]);
                    out.events.push(self.commands());
                } else if id == "models" {
                    self.told = true;
                    let Some(models) = message["result"]["data"].as_array() else { return };
                    self.models.clone_from(models);
                    // Before anything was chosen, the model has its own.
                    self.effort = self.effort.take().or_else(|| self.default_effort());
                    out.events.push(self.commands());
                    out.events.push(self.settings());
                }
            }
            (None, None) => {}
        }
    }

    fn act(&mut self, act: &Act, out: &mut Out) {
        match (act, &self.thread) {
            (Act::Aside { id, question }, Some(thread)) => {
                let params = json!({
                    "threadId": thread,
                    "ephemeral": true,
                    "excludeTurns": true,
                    "sandbox": "read-only",
                    "approvalPolicy": "never",
                });
                let request = format!("{ASIDE}{id}");
                self.steered.insert(request.clone(), question.clone());
                out.write.push(json!({"id": request, "method": "thread/fork", "params": params}));
            }
            (Act::Aside { id, .. }, None) => {
                let error = Some("the conversation is not ready yet".into());
                out.events.push(ChatEvent::Aside { id: id.clone(), text: None, error });
            }
            (Act::Name { name }, Some(thread)) => {
                let params = json!({"threadId": thread, "name": name});
                out.write
                    .push(json!({"id": "name", "method": "thread/name/set", "params": params}));
            }
            _ => {}
        }
    }

    fn send(&mut self, text: &str, out: &mut Out) {
        self.fresh = true;
        match self.thread.clone() {
            Some(thread) => self.start_turn(&thread, text, out),
            None => self.waiting.push((text.into(), false)),
        }
    }

    fn send_typed(&mut self, text: &str, out: &mut Out) {
        if self.thread.is_none() {
            self.waiting.push((text.into(), true));
            return;
        }
        self.fresh = true;
        if !self.run(text, out) {
            self.send(text, out);
        }
    }

    fn steer(&mut self, text: &str, out: &mut Out) {
        let (Some(thread), Some(turn)) = (&self.thread, &self.turn) else {
            return self.send(text, out);
        };
        if !self.changes.is_empty() {
            if self.held.is_empty() {
                self.end_turn(out);
            }
            self.held.push(text.into());
            return;
        }
        self.last_id += 1;
        let id = format!("{STEER}{}", self.last_id);
        let params = json!({"threadId": thread, "expectedTurnId": turn, "input": [said(text)]});
        out.write.push(json!({"id": id, "method": "turn/steer", "params": params}));
        self.steered.insert(id, text.into());
    }

    fn goal(&mut self, action: GoalAction, out: &mut Out) {
        let Some(thread) = self.thread.clone() else { return };
        match action {
            GoalAction::Pause => {
                self.renews = false;
                self.set_goal(json!({"status": "paused"}), out);
            }
            GoalAction::Resume => {
                self.stop = false;
                if !self.changes.is_empty() {
                    if self.turn.is_some() {
                        return self.renew(out);
                    }
                    self.start_turn(&thread, GO_ON, out);
                }
                self.renews = false;
                self.set_goal(json!({"status": "active"}), out);
            }
            GoalAction::Clear => {
                self.renews = false;
                let params = json!({"threadId": thread});
                out.write
                    .push(json!({"id": "goal", "method": "thread/goal/clear", "params": params}));
            }
        }
    }

    fn answer(&mut self, id: &str, answer: &Answer, out: &mut Out) {
        let Some(request) = self.asked.remove(id) else { return };
        let yes = answer.choice != Choice::Deny;
        let always = answer.choice == Choice::AllowAlways;
        let result = match request["method"].as_str().unwrap_or("") {
            "item/permissions/requestApproval" => {
                let given = if yes { request["params"]["permissions"].clone() } else { json!({}) };
                // Leaves out what was not asked for.
                let given = given.as_object().into_iter().flatten().filter(|(_, v)| !v.is_null());
                let given: serde_json::Map<_, _> =
                    given.map(|(k, v)| (k.clone(), v.clone())).collect();
                json!({"permissions": given, "scope": if always { "session" } else { "turn" }})
            }
            "item/tool/requestUserInput" => {
                let answers: serde_json::Map<_, _> = answer
                    .answers
                    .iter()
                    .filter(|_| yes)
                    .map(|(id, answers)| (id.clone(), json!({"answers": answers})))
                    .collect();
                json!({"answers": answers})
            }
            "mcpServer/elicitation/request" if yes => accepted(),
            "mcpServer/elicitation/request" => {
                json!({"action": "decline", "content": null, "_meta": null})
            }
            _ => json!({"decision": match answer.choice {
                Choice::Allow => "accept",
                Choice::AllowAlways => "acceptForSession",
                Choice::Deny => "decline",
            }}),
        };
        out.write.push(json!({"id": request["id"], "result": result}));
        out.events.push(ChatEvent::Answered { id: id.into() });
    }

    fn look(&mut self, helper: &str, out: &mut Out) {
        if self.unread.remove(helper) {
            let params = json!({"threadId": helper, "includeTurns": true});
            let id = format!("{LOOK}{helper}");
            out.write.push(json!({"id": id, "method": "thread/read", "params": params}));
        }
    }

    fn stop(&mut self, helper: &str, out: &mut Out) {
        if let Some(Some(turn)) = self.helpers.get(helper) {
            out.write.push(json!({
                "id": "interrupt",
                "method": "turn/interrupt",
                "params": {"threadId": helper, "turnId": turn},
            }));
        }
    }

    fn set(&mut self, id: &str, value: &str, out: &mut Out) {
        let mut change = |field: &str, value: Value| {
            self.changes.insert(field.into(), value);
        };
        match id {
            "model" => {
                change("model", json!(value));
                self.model = Some(value.into());
                // The next model may not know this one.
                let persists = self.effort.as_deref() == Some(PERSISTENT);
                if !(persists && self.model().is_some_and(can_persist)) {
                    self.effort = self.default_effort();
                }
                self.changes.insert("effort".into(), json!(self.effort));
            }
            "effort" => {
                change("effort", json!(value));
                self.effort = Some(value.into());
            }
            "mode" if [READ, ASK, AUTO].contains(&value) => {
                let write = json!({
                    "type": "workspaceWrite",
                    "writableRoots": [],
                    "networkAccess": false,
                    "excludeTmpdirEnvVar": false,
                    "excludeSlashTmp": false,
                });
                let read = json!({"type": "readOnly", "networkAccess": false});
                change("approvalPolicy", json!("on-request"));
                change("sandboxPolicy", if value == READ { read } else { write });
                change(
                    "approvalsReviewer",
                    json!(if value == AUTO { "auto_review" } else { "user" }),
                );
                self.mode = Some(value.into());
            }
            _ => {}
        }
        out.events.push(self.settings());
        self.keep_up(out);
    }

    fn interrupt(&mut self, out: &mut Out) {
        if !self.waiting.is_empty() {
            self.waiting.clear();
            out.events.push(ChatEvent::Unsent);
            return;
        }
        // Codex would begin the next turn at once.
        self.renews = false;
        if std::mem::take(&mut self.pursues) {
            self.set_goal(json!({"status": "paused"}), out);
        }
        if !std::mem::take(&mut self.held).is_empty() {
            // The turn ends already.
            out.events.push(ChatEvent::Unsent);
        } else if self.turn.is_some() {
            self.end_turn(out);
        } else {
            self.stop = self.thread.is_some();
        }
    }
}

fn said(text: &str) -> Value {
    json!({"type": "text", "text": text, "text_elements": []})
}

/// Gives the message back to the user, with the reason.
fn refuse(error: &str, out: &mut Out) {
    out.events.push(ChatEvent::Problem { error: error.into() });
    out.events.push(ChatEvent::Unsent);
}

fn goal_of(goal: &Value) -> Option<Goal> {
    let status = match goal["status"].as_str()? {
        "active" => GoalStatus::Active,
        "blocked" => GoalStatus::Blocked,
        "usageLimited" => GoalStatus::UsageLimited,
        "budgetLimited" => GoalStatus::BudgetLimited,
        "complete" => GoalStatus::Complete,
        _ => GoalStatus::Paused,
    };
    let seconds = goal["timeUsedSeconds"].as_u64().unwrap_or_default();
    Some(Goal { objective: string(&goal["objective"])?, status, seconds })
}

fn can_persist(model: &Value) -> bool {
    let efforts = model["supportedReasoningEfforts"].as_array().into_iter().flatten();
    efforts.into_iter().any(|effort| effort["reasoningEffort"] == PERSISTENT)
}

fn accepted() -> Value {
    json!({"action": "accept", "content": {}, "_meta": null})
}

fn mode(thread: &Value) -> &'static str {
    let reviewer = &thread["approvalsReviewer"];
    match (thread["approvalPolicy"].as_str(), thread["sandbox"]["type"].as_str()) {
        (Some("on-request"), Some("readOnly")) => READ,
        (Some("on-request"), Some("workspaceWrite")) if reviewer == "auto_review" => AUTO,
        (Some("on-request"), Some("workspaceWrite")) => ASK,
        // What the user has set up for Codex.
        _ => "own",
    }
}

/// Codex names the shell and its options before each command. A question to the
/// user keeps them, because there it matters what runs.
fn without_shell(command: &str) -> String {
    let inner = [" -Command '", " -lc '", " -c '"].iter().find_map(|start| {
        let (shell, rest) = command.split_once(start)?;
        let one = !shell.contains('\'') && !shell.trim_matches('"').contains('"');
        one.then(|| rest.strip_suffix('\''))?
    });
    match inner {
        Some(inner) if !inner.contains('\'') => inner.into(),
        _ => command.into(),
    }
}

/// Every file with what happens to it, for a question about it.
fn changes(item: &Value) -> String {
    let changes = item["changes"].as_array().into_iter().flatten();
    let one = |change: &Value| {
        let text = |field: &str| string(&change[field]).unwrap_or_default();
        let kind = string(&change["kind"]["type"]).unwrap_or_default();
        let moved = string(&change["kind"]["move_path"]).map(|to| format!(" → {to}"));
        join(&[format!("{kind} {}{}", text("path"), moved.unwrap_or_default()), text("diff")])
    };
    changes.map(one).collect::<Vec<_>>().join("\n")
}

/// The helpers that this item has started. They may be known already.
fn started(item: &Value, parent: Option<&str>, state: ToolState) -> Vec<ChatEvent> {
    let (threads, title) = match item["type"].as_str() {
        Some("collabAgentToolCall") if item["tool"] == "spawnAgent" => {
            let threads = item["receiverThreadIds"].as_array().into_iter().flatten();
            (threads.filter_map(string).collect(), string(&item["prompt"]))
        }
        Some("subAgentActivity") if item["kind"] == "started" => {
            (string(&item["agentThreadId"]).into_iter().collect(), string(&item["agentPath"]))
        }
        _ => (Vec::new(), None),
    };
    let title = title.map(|title| title.lines().next().unwrap_or_default().to_owned());
    let helper = |id: String| ChatEvent::Helper {
        id,
        parent: parent.map(Into::into),
        kind: HelperKind::Agent,
        title: title.clone(),
        tool: string(&item["id"]),
        // One that runs has said so already, and may even have ended.
        state: (state != ToolState::Running).then_some(state),
        note: None,
        can_stop: state == ToolState::Running,
    };
    threads.into_iter().map(helper).collect()
}

fn event(item: &Value, finished: bool) -> Option<ChatEvent> {
    let id = string(&item["id"])?;
    let parts = |list: &Value| -> String {
        let list = list.as_array().into_iter().flatten();
        let texts = list.filter_map(|part| part.as_str().or(part["text"].as_str()));
        texts.collect::<Vec<_>>().join("\n\n")
    };
    let text = |role, text: String| {
        // An empty one is only a sign that more will come.
        (!text.is_empty()).then(|| ChatEvent::Text { id: id.clone(), role, text, append: false })
    };
    let state = match item["status"].as_str() {
        Some("failed" | "declined") => ToolState::Failed,
        _ if finished => ToolState::Done,
        _ => ToolState::Running,
    };
    let tool = |title: String, detail: Option<String>, output: Option<String>| {
        Some(ChatEvent::Tool {
            id: id.clone(),
            title: Some(title),
            detail: detail.map(shorten),
            output: output.map(shorten),
            state: Some(state),
        })
    };
    match item["type"].as_str()? {
        "userMessage" => text(Role::User, parts(&item["content"])),
        "agentMessage" | "plan" => text(Role::Agent, string(&item["text"])?),
        "reasoning" => text(Role::Thought, parts(&item["summary"])),
        "commandExecution" => {
            let command = without_shell(item["command"].as_str()?);
            tool(command, None, string(&item["aggregatedOutput"]))
        }
        "fileChange" => {
            let changes = || item["changes"].as_array().into_iter().flatten();
            let paths: Vec<_> = changes().filter_map(|c| c["path"].as_str()).collect();
            let diffs: Vec<_> = changes().filter_map(|c| c["diff"].as_str()).collect();
            tool(paths.join("\n"), Some(diffs.join("\n")), None)
        }
        "mcpToolCall" => {
            let name = format!(
                "{} · {}",
                item["server"].as_str().unwrap_or(""),
                item["tool"].as_str().unwrap_or("")
            );
            let output = string(&item["error"]["message"])
                .or_else(|| Some(parts(&item["result"]["content"])).filter(|t| !t.is_empty()));
            tool(name, Some(format!("{:#}", item["arguments"])), output)
        }
        "collabAgentToolCall" => {
            let name = item["tool"].as_str()?;
            let prompt = string(&item["prompt"]);
            let first = prompt.as_deref().and_then(|prompt| prompt.lines().next());
            let title = first.map_or(name.into(), |first| format!("{name} · {first}"));
            tool(title, prompt, None)
        }
        "contextCompaction" => tool("/compact".into(), None, None),
        "imageGeneration" if finished => {
            Some(ChatEvent::Picture { id: id.clone(), path: string(&item["savedPath"])? })
        }
        "webSearch" => tool(string(&item["query"]).unwrap_or("web".into()), None, None),
        _ => None,
    }
}
