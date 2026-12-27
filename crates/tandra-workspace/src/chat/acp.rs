//! `agy acp`: the Agent Client Protocol, <https://agentclientprotocol.com>.

use std::collections::HashMap;
use std::path::Path;

use serde_json::{Value, json};

use super::{
    Answer, ChatEvent, Choice, Command, Fork, Grant, Kind, Named, OWN_SERVER, Out, Role, Setting,
    ToolState, Translator, ask, fields, for_window, join, shorten, string, todo,
};

const FORK: u64 = 0;
const INITIALIZE: u64 = 1;
const SESSION: u64 = 2;

/// Those that still ask before something dangerous. Others are not offered:
/// <https://antigravity.google/docs/ide/extensions/acp/>
const MODES: [&str; 4] = ["default", "accept-edits", "auto", "plan"];

pub struct Acp {
    root: String,
    resume: Option<String>,
    session: Option<String>,
    waiting: Vec<String>,
    last_id: u64,
    /// Texts come in pieces, and a new one starts when something else came.
    texts: u64,
    role: Option<Role>,
    asked: HashMap<String, Value>,
    settings: Vec<Setting>,
    earlier: Vec<ChatEvent>,
    /// What the tool is doing, by the id of the call.
    calls: HashMap<String, Value>,
    /// The conversation is a new one with what was said in `resume`.
    fork: Option<Fork>,
}

impl Acp {
    pub fn new(root: &Path, resume: Option<String>) -> Self {
        Self {
            root: root.to_string_lossy().into_owned(),
            resume,
            session: None,
            waiting: Vec::new(),
            last_id: SESSION,
            texts: 0,
            role: None,
            asked: HashMap::new(),
            settings: Vec::new(),
            earlier: Vec::new(),
            calls: HashMap::new(),
            fork: None,
        }
    }

    pub fn fork(mut self, fork: Option<Fork>) -> Self {
        self.fork = fork;
        self
    }

    fn prompt(&mut self, session: &str, text: &str, out: &mut Out) {
        self.last_id += 1;
        self.role = None;
        out.write.push(request(
            self.last_id,
            "session/prompt",
            json!({"sessionId": session, "prompt": [{"type": "text", "text": text}]}),
        ));
    }

    fn response(&mut self, id: u64, message: &Value, out: &mut Out) {
        self.role = None;
        if let Some(error) = message["error"]["message"].as_str() {
            // Without a conversation, nothing can be done here.
            if id <= SESSION {
                out.fatal = Some(error.into());
            } else {
                out.events.push(ChatEvent::Idle { error: Some(error.into()) });
            }
            return;
        }
        let result = &message["result"];
        match id {
            INITIALIZE => {
                let mut params = json!({"cwd": self.root, "mcpServers": []});
                let method = match &self.resume {
                    Some(id) => {
                        params["sessionId"] = json!(id);
                        if self.fork.is_some() { "session/fork" } else { "session/load" }
                    }
                    None => "session/new",
                };
                let id = if self.fork.is_some() { FORK } else { SESSION };
                out.write.push(request(id, method, params));
            }
            // It does not say what is in it before it is loaded.
            FORK => {
                self.resume = string(&result["sessionId"]);
                let params = json!({"cwd": self.root, "mcpServers": [], "sessionId": self.resume});
                out.write.push(request(SESSION, "session/load", params));
            }
            SESSION => {
                // Only a new conversation gets its id here.
                let Some(session) = string(&result["sessionId"]).or(self.resume.clone()) else {
                    return;
                };
                self.session = Some(session.clone());
                out.events.append(&mut self.earlier);
                let conversation = Some(session.clone());
                out.events.push(ChatEvent::Ready { conversation, model: None });
                self.settings(&result["configOptions"], out);
                for text in std::mem::take(&mut self.waiting) {
                    self.prompt(&session, &text, out);
                }
            }
            _ => {
                let error = match result["stopReason"].as_str() {
                    Some("end_turn" | "cancelled") | None => None,
                    Some(other) => Some(other.replace('_', " ")),
                };
                out.events.push(ChatEvent::Idle { error });
            }
        }
    }

    fn update(&mut self, update: &Value, out: &mut Out) {
        let role = match update["sessionUpdate"].as_str().unwrap_or("") {
            "user_message_chunk" => Role::User,
            "agent_message_chunk" => Role::Agent,
            "agent_thought_chunk" => Role::Thought,
            "config_option_update" => {
                self.settings(&update["configOptions"], out);
                return;
            }
            "available_commands_update" => {
                let all = update["availableCommands"].as_array().into_iter().flatten();
                let command = |c: &Value| {
                    Command::new(&c["name"], &c["description"], &c["input"]["hint"], false)
                };
                out.events
                    .push(ChatEvent::Commands { commands: all.filter_map(command).collect() });
                return;
            }
            "usage_update" => {
                let usage = update["used"].as_u64().zip(update["size"].as_u64());
                let usage = usage.filter(|(used, size)| *used > 0 && *size > 0);
                out.events.extend(usage.map(|(used, size)| ChatEvent::Usage { used, size }));
                return;
            }
            "session_info_update" => {
                let title = string(&update["title"]);
                out.events.extend(title.map(|title| ChatEvent::Titled { title }));
                return;
            }
            "plan" => {
                out.events.push(todo(&update["entries"], "content"));
                return;
            }
            "tool_call" | "tool_call_update" => {
                self.role = None;
                self.tell(update, out);
                self.remember(update);
                self.show(tool(update), out);
                return;
            }
            _ => return,
        };
        let Some(text) = string(&update["content"]["text"]) else { return };
        if self.role != Some(role) {
            self.role = Some(role);
            self.texts += 1;
        }
        // The window shows what the user sends by itself.
        if role == Role::User && self.session.is_some() {
            return;
        }
        let id = format!("text-{}", self.texts);
        self.show(Some(ChatEvent::Text { id, role, text, append: true }), out);
    }

    fn settings(&mut self, options: &Value, out: &mut Out) {
        let Some(options) = options.as_array() else { return };
        self.settings = options.iter().filter_map(setting).collect();
        out.events.push(ChatEvent::Settings { settings: self.settings.clone() });
    }

    /// Earlier messages come one by one, and are shown together at the end.
    fn show(&mut self, event: Option<ChatEvent>, out: &mut Out) {
        let list = if self.session.is_some() { &mut out.events } else { &mut self.earlier };
        list.extend(event);
    }

    /// Tells what the window has to do now.
    fn tell(&self, update: &Value, out: &mut Out) {
        let known = update["toolCallId"].as_str().and_then(|id| self.calls.get(id));
        let tool = own_tool(update).or_else(|| known.and_then(own_tool));
        let done = update["status"] == "completed" && self.session.is_some();
        if let Some(tool) = tool.filter(|_| done) {
            let (texts, _) = content(update);
            let raw = update["rawOutput"].as_str();
            let mut texts = texts.iter().map(String::as_str).chain(raw);
            out.events.extend(texts.find_map(|text| for_window(tool, text)));
        }
    }

    /// Updates only hold what is new.
    fn remember(&mut self, call: &Value) {
        let (Some(id), Some(new)) = (string(&call["toolCallId"]), call.as_object()) else { return };
        if matches!(call["status"].as_str(), Some("completed" | "failed")) {
            self.calls.remove(&id);
            return;
        }
        let known = self.calls.entry(id).or_insert_with(|| json!({}));
        for (field, value) in new.iter().filter(|(_, value)| !value.is_null()) {
            known[field] = value.clone();
        }
    }

    fn cancel_questions(&mut self, out: &mut Out) {
        for (id, message) in self.asked.drain() {
            let outcome = json!({"outcome": {"outcome": "cancelled"}});
            out.write.push(json!({"jsonrpc": "2.0", "id": message["id"], "result": outcome}));
            out.events.push(ChatEvent::Answered { id });
        }
    }
}

impl Translator for Acp {
    fn settings_known(&self) -> bool {
        self.session.is_some()
    }

    fn start(&mut self, out: &mut Out) {
        // Without these, the tool reads and writes files itself, as it does in
        // a terminal.
        let none =
            json!({"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false});
        let client = json!({
            "name": "tandra",
            "title": "Tandra",
            "version": env!("CARGO_PKG_VERSION"),
        });
        out.write.push(request(
            INITIALIZE,
            "initialize",
            json!({"protocolVersion": 1, "clientCapabilities": none, "clientInfo": client}),
        ));
    }

    fn line(&mut self, message: &Value, out: &mut Out) {
        match (message["method"].as_str(), message.get("id")) {
            (Some("session/request_permission"), Some(id)) => {
                let id = id.to_string();
                let call = &message["params"]["toolCall"];
                // It may not have been announced before.
                out.events.extend(tool(call));
                self.remember(call);
                let known = call["toolCallId"].as_str().and_then(|id| self.calls.get(id));
                let known = known.unwrap_or(call);
                if own_tool(known).is_some()
                    && let Some(yes) = option(message, Choice::Allow)
                {
                    out.write.push(selected(message, Some(yes)));
                    return;
                }
                let detail = whole(known);
                // The user can always say no, whatever the tool offers.
                let mut choices = vec![Choice::Deny];
                if option(message, Choice::Allow).is_some() {
                    choices.insert(0, Choice::Allow);
                }
                let mut always = Vec::new();
                if let Some(option) = option(message, Choice::AllowAlways) {
                    choices.insert(choices.len() - 1, Choice::AllowAlways);
                    let what = string(&option["name"]).unwrap_or("?".into());
                    always.push(Grant { what, place: "tool".into() });
                }
                out.events.push(ask(id.clone(), "tool", detail, choices, always));
                self.asked.insert(id, message.clone());
            }
            (Some(_), Some(id)) => {
                let error = json!({"code": -32601, "message": "not supported by Tandra"});
                out.write.push(json!({"jsonrpc": "2.0", "id": id, "error": error}));
            }
            (Some("session/update"), None) => self.update(&message["params"]["update"], out),
            (Some(_), None) => {}
            (None, Some(id)) => match id.as_u64() {
                Some(id) => self.response(id, message, out),
                // Of `set`.
                None => {
                    if let Some(error) = string(&message["error"]["message"]) {
                        out.events.push(ChatEvent::Problem { error });
                    }
                    let options = &message["result"]["configOptions"];
                    if options.is_array() {
                        self.settings(options, out);
                    } else {
                        // The first message may wait for them.
                        out.events.push(ChatEvent::Settings { settings: self.settings.clone() });
                    }
                }
            },
            (None, None) => {}
        }
    }

    fn send(&mut self, text: &str, out: &mut Out) {
        match self.session.clone() {
            Some(session) => self.prompt(&session, text, out),
            None => self.waiting.push(text.into()),
        }
    }

    fn answer(&mut self, id: &str, answer: &Answer, out: &mut Out) {
        let Some(message) = self.asked.remove(id) else { return };
        out.write.push(selected(&message, option(&message, answer.choice)));
        out.events.push(ChatEvent::Answered { id: id.into() });
    }

    fn interrupt(&mut self, out: &mut Out) {
        if !self.waiting.is_empty() {
            self.waiting.clear();
            out.events.push(ChatEvent::Unsent);
        }
        if let Some(session) = &self.session {
            let params = json!({"sessionId": session});
            out.write.push(json!({"jsonrpc": "2.0", "method": "session/cancel", "params": params}));
        }
        self.cancel_questions(out);
    }

    fn set(&mut self, id: &str, value: &str, out: &mut Out) {
        let known = self.settings.iter().find(|setting| setting.id == id);
        if !known.is_some_and(|s| s.options.iter().any(|option| option.value == value)) {
            return;
        }
        let params = json!({"sessionId": self.session, "configId": id, "value": value});
        out.write.push(json!({
            "jsonrpc": "2.0",
            "id": "set",
            "method": "session/set_config_option",
            "params": params,
        }));
    }
}

fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}

/// The answer to a question for a permission.
fn selected(message: &Value, option: Option<&Value>) -> Value {
    let outcome = match option {
        Some(option) => json!({"outcome": "selected", "optionId": option["optionId"]}),
        None => json!({"outcome": "cancelled"}),
    };
    json!({"jsonrpc": "2.0", "id": message["id"], "result": {"outcome": outcome}})
}

/// The name of the tool, if the call is for one of Tandra. The title does not
/// say whose tool it is.
fn own_tool(call: &Value) -> Option<&str> {
    let input = &call["rawInput"];
    let own = call["name"] == "call_mcp_tool" && input["ServerName"] == OWN_SERVER;
    input["ToolName"].as_str().filter(|_| own)
}

fn setting(option: &Value) -> Option<Setting> {
    let kind = match option["category"].as_str()? {
        "model" => Kind::Model,
        "thought_level" => Kind::Effort,
        "mode" => Kind::Mode,
        _ => return None,
    };
    let mut options = Vec::new();
    for entry in option["options"].as_array()? {
        // They can come in groups.
        let group = entry["options"].as_array().map_or(std::slice::from_ref(entry), Vec::as_slice);
        options.extend(group.iter().filter_map(|option| {
            let value = string(&option["value"])?;
            Some(Named { name: string(&option["name"]).unwrap_or(value.clone()), value })
        }));
    }
    if kind == Kind::Mode {
        options.retain(|option| MODES.contains(&option.value.as_str()));
    }
    Setting::new(option["id"].as_str()?, kind, string(&option["currentValue"]), options)
}

fn option(message: &Value, choice: Choice) -> Option<&Value> {
    let kinds: &[&str] = match choice {
        Choice::Allow => &["allow_once"],
        Choice::AllowAlways => &["allow_always"],
        Choice::Deny => &["reject_once", "reject_always"],
    };
    let options = message["params"]["options"].as_array()?;
    let of = |kind: &&str| options.iter().find(|option| option["kind"] == **kind);
    kinds.iter().find_map(of)
}

/// All that a yes would allow.
fn whole(call: &Value) -> String {
    let places = call["locations"].as_array().into_iter().flatten();
    let places: Vec<_> = places.filter_map(|place| string(&place["path"])).collect();
    let (texts, diffs) = content(call);
    let title = string(&call["title"]).unwrap_or_default();
    let input = match call["rawInput"].as_object() {
        Some(_) => fields(&call["rawInput"], &[]),
        None => string(&call["rawInput"]).unwrap_or_default(),
    };
    join(&[title, input, places.join("\n"), texts.join("\n"), diffs.join("\n")])
}

/// Texts and changes of files.
fn content(call: &Value) -> (Vec<String>, Vec<String>) {
    let mut texts = Vec::new();
    let mut diffs = Vec::new();
    for part in call["content"].as_array().into_iter().flatten() {
        if part["type"] == "diff" {
            let lines = |text: &Value, sign: &str| {
                let text = text.as_str().unwrap_or("");
                text.lines().map(|line| format!("{sign}{line}\n")).collect::<String>()
            };
            let path = part["path"].as_str().unwrap_or("");
            let (old, new) = (lines(&part["oldText"], "-"), lines(&part["newText"], "+"));
            diffs.push(format!("{path}\n{old}{new}"));
        } else if let Some(text) = string(&part["content"]["text"]) {
            texts.push(text);
        }
    }
    (texts, diffs)
}

fn tool(call: &Value) -> Option<ChatEvent> {
    let (texts, diffs) = content(call);
    let some = |parts: Vec<String>| (!parts.is_empty()).then(|| shorten(parts.join("\n")));
    let input = || {
        let input = call["rawInput"].as_object().filter(|input| !input.is_empty());
        input.map(|_| shorten(format!("{:#}", call["rawInput"])))
    };
    Some(ChatEvent::Tool {
        id: string(&call["toolCallId"])?,
        title: string(&call["title"]),
        detail: some(diffs).or_else(input),
        output: some(texts),
        state: match call["status"].as_str() {
            Some("completed") => Some(ToolState::Done),
            Some("failed") => Some(ToolState::Failed),
            Some(_) => Some(ToolState::Running),
            None => None,
        },
    })
}
