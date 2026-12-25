//! `agy acp`: the Agent Client Protocol, <https://agentclientprotocol.com>.

use std::collections::HashMap;
use std::path::Path;

use serde_json::{Value, json};

use super::{
    Answer, ChatEvent, Choice, Kind, Named, Out, Role, Setting, ToolState, Translator, shorten,
    string,
};

const INITIALIZE: u64 = 1;
const SESSION: u64 = 2;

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
        }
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
            out.events.push(ChatEvent::Idle { error: Some(error.into()) });
            return;
        }
        let result = &message["result"];
        match id {
            INITIALIZE => {
                let mut params = json!({"cwd": self.root, "mcpServers": []});
                let method = match &self.resume {
                    Some(id) => {
                        params["sessionId"] = json!(id);
                        "session/load"
                    }
                    None => "session/new",
                };
                out.write.push(request(SESSION, method, params));
            }
            SESSION => {
                // Only a new conversation gets its id here.
                let Some(session) = string(&result["sessionId"]).or(self.resume.clone()) else {
                    return;
                };
                self.session = Some(session.clone());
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
            "tool_call" | "tool_call_update" => {
                self.role = None;
                out.events.extend(tool(update));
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
        out.events.push(ChatEvent::Text { id, role, text, append: true });
    }

    fn settings(&mut self, options: &Value, out: &mut Out) {
        let Some(options) = options.as_array() else { return };
        self.settings = options.iter().filter_map(setting).collect();
        out.events.push(ChatEvent::Settings { settings: self.settings.clone() });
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
                let title = string(&call["title"]).unwrap_or_default();
                let choices = [Choice::Allow, Choice::AllowAlways, Choice::Deny];
                let offered = |choice: &Choice| option(message, *choice).is_some();
                out.events.push(ChatEvent::Ask {
                    id: id.clone(),
                    title: "tool".into(),
                    detail: title,
                    choices: choices.into_iter().filter(offered).collect(),
                    questions: Vec::new(),
                });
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
                        out.events.push(ChatEvent::Settings { settings: self.settings.clone() });
                    }
                    self.settings(&message["result"]["configOptions"], out);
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
        let outcome = match option(&message, answer.choice) {
            Some(option) => json!({"outcome": "selected", "optionId": option}),
            None => json!({"outcome": "cancelled"}),
        };
        let result = json!({"outcome": outcome});
        out.write.push(json!({"jsonrpc": "2.0", "id": message["id"], "result": result}));
        out.events.push(ChatEvent::Answered { id: id.into() });
    }

    fn interrupt(&mut self, out: &mut Out) {
        if let Some(session) = &self.session {
            let params = json!({"sessionId": session});
            out.write.push(json!({"jsonrpc": "2.0", "method": "session/cancel", "params": params}));
        }
        self.cancel_questions(out);
    }

    fn set(&mut self, id: &str, value: &str, out: &mut Out) {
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
    Setting::new(option["id"].as_str()?, kind, string(&option["currentValue"]), options)
}

fn option(message: &Value, choice: Choice) -> Option<Value> {
    let kinds: &[&str] = match choice {
        Choice::Allow => &["allow_once"],
        Choice::AllowAlways => &["allow_always"],
        Choice::Deny => &["reject_once", "reject_always"],
    };
    let options = message["params"]["options"].as_array()?;
    let of = |kind: &&str| options.iter().find(|option| option["kind"] == **kind);
    kinds.iter().find_map(of).map(|option| option["optionId"].clone())
}

fn tool(call: &Value) -> Option<ChatEvent> {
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
            Some("completed") => ToolState::Done,
            Some("failed") => ToolState::Failed,
            _ => ToolState::Running,
        },
    })
}
