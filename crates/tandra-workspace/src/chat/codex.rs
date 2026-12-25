//! `codex app-server`: JSON-RPC without the version field, one message a line.
//! <https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>

use std::collections::HashMap;
use std::path::Path;

use serde_json::{Value, json};

use super::{
    Answer, ChatEvent, Choice, Grant, Kind, Named, Out, Question, Role, Setting, ToolState,
    Translator, ask, fields, join, plain, proposals, shorten, string,
};

const INITIALIZE: u64 = 1;
const THREAD: u64 = 2;

/// What the agent may do without asking, like the choices in Codex itself.
const READ: &str = "read";
const ASK: &str = "ask";
const AUTO: &str = "auto";

pub struct Codex {
    root: String,
    resume: Option<String>,
    thread: Option<String>,
    turn: Option<String>,
    /// Messages from before the tool was ready.
    waiting: Vec<String>,
    last_id: u64,
    /// Questions to the user, by the id that the window gets.
    asked: HashMap<String, Value>,
    /// Changes of files that may still be asked about, by the id of the item.
    changed: HashMap<String, String>,
    /// The user has stopped a turn that has no id yet.
    stop: bool,
    models: Vec<Value>,
    model: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
    /// Goes with the next message, and counts from then on.
    changes: serde_json::Map<String, Value>,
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
            model: None,
            effort: None,
            mode: None,
            changes: serde_json::Map::new(),
        }
    }

    fn start_turn(&mut self, thread: &str, text: &str, out: &mut Out) {
        self.last_id += 1;
        self.stop = false;
        let input = json!([{"type": "text", "text": text, "text_elements": []}]);
        let mut params = std::mem::take(&mut self.changes);
        params.insert("threadId".into(), json!(thread));
        params.insert("input".into(), input);
        out.write.push(json!({"id": self.last_id, "method": "turn/start", "params": params}));
    }

    fn settings(&self) -> ChatEvent {
        let models = self.models.iter().filter_map(|model| {
            let value = string(&model["model"])?;
            Some(Named { name: string(&model["displayName"]).unwrap_or(value.clone()), value })
        });
        let model = self.models.iter().find(|m| m["model"].as_str() == self.model.as_deref());
        let efforts = model.and_then(|m| m["supportedReasoningEfforts"].as_array());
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

    fn begin(&mut self, turn: Option<String>, out: &mut Out) {
        self.turn = turn.or(self.turn.take());
        if self.turn.is_some() && std::mem::take(&mut self.stop) {
            self.interrupt(out);
        }
    }

    fn default_effort(&self) -> Option<String> {
        let model = self.models.iter().find(|m| m["model"].as_str() == self.model.as_deref())?;
        string(&model["defaultReasoningEffort"])
    }

    fn response(&mut self, id: u64, message: &Value, out: &mut Out) {
        if let Some(error) = message["error"]["message"].as_str() {
            // Without a conversation, nothing can be done here.
            if id <= THREAD {
                out.fatal = Some(error.into());
            } else {
                out.events.push(ChatEvent::Idle { error: Some(error.into()) });
            }
            return;
        }
        let result = &message["result"];
        match id {
            INITIALIZE => {
                out.write.push(json!({"method": "initialized"}));
                // An earlier conversation keeps the settings it had.
                out.write.push(match &self.resume {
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
                for item in turns.flat_map(|turn| turn["items"].as_array().into_iter().flatten()) {
                    out.events.extend(event(item, true));
                }
                self.thread = Some(thread.clone());
                let model = string(&result["model"]);
                self.model.clone_from(&model);
                self.effort = string(&result["reasoningEffort"]);
                self.mode = Some(mode(result).into());
                out.write.push(json!({"id": "models", "method": "model/list", "params": {}}));
                out.events.push(self.settings());
                out.events.push(ChatEvent::Ready { conversation: Some(thread.clone()), model });
                for text in std::mem::take(&mut self.waiting) {
                    self.start_turn(&thread, &text, out);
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
        let every = vec![Choice::Allow, Choice::AllowAlways, Choice::Deny];
        let once = vec![Choice::Allow, Choice::Deny];
        // Codex says only that it lasts as long as the conversation is open.
        let session = |what: &str| vec![Grant { what: what.into(), place: "session".into() }];
        let named = |name: &str, value: &Value| {
            string(value).map(|value| format!("{name}: {value}")).unwrap_or_default()
        };
        let event = match method {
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
                }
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
        self.asked.insert(id, message.clone());
        out.events.push(event);
    }

    fn notification(&mut self, method: &str, params: &Value, out: &mut Out) {
        // Helpers of the agent have threads of their own.
        if let Some(thread) = params["threadId"].as_str()
            && self.thread.as_deref().is_some_and(|ours| ours != thread)
        {
            return;
        }
        let delta = |role| ChatEvent::Text {
            id: string(&params["itemId"]).unwrap_or_default(),
            role,
            text: string(&params["delta"]).unwrap_or_default(),
            append: true,
        };
        match method {
            "turn/started" => {
                out.events.push(ChatEvent::Working);
                self.begin(string(&params["turn"]["id"]), out);
            }
            // The window shows what the user sends by itself.
            _ if params["item"]["type"] == "userMessage" => {}
            "item/started" => {
                let item = &params["item"];
                if let (Some(id), "fileChange") =
                    (string(&item["id"]), item["type"].as_str().unwrap_or(""))
                {
                    self.changed.insert(id, changes(item));
                }
                out.events.extend(event(item, false));
            }
            "item/completed" => out.events.extend(event(&params["item"], true)),
            "item/agentMessage/delta" => out.events.push(delta(Role::Agent)),
            "item/reasoning/summaryTextDelta" => out.events.push(delta(Role::Thought)),
            "item/commandExecution/outputDelta" => out.events.push(ChatEvent::Output {
                id: string(&params["itemId"]).unwrap_or_default(),
                text: string(&params["delta"]).unwrap_or_default(),
            }),
            "serverRequest/resolved" => {
                let id = params["requestId"].to_string();
                if self.asked.remove(&id).is_some() {
                    out.events.push(ChatEvent::Answered { id });
                }
            }
            "turn/completed" => {
                self.turn = None;
                self.stop = false;
                self.changed.clear();
                let error = string(&params["turn"]["error"]["message"]);
                out.events.push(ChatEvent::Idle { error });
            }
            _ => {}
        }
    }
}

impl Translator for Codex {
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
                } else if let Some(models) = message["result"]["data"].as_array() {
                    self.models.clone_from(models);
                    // Before anything was chosen, the model has its own.
                    self.effort = self.effort.take().or_else(|| self.default_effort());
                    out.events.push(self.settings());
                }
            }
            (None, None) => {}
        }
    }

    fn send(&mut self, text: &str, out: &mut Out) {
        match self.thread.clone() {
            Some(thread) => self.start_turn(&thread, text, out),
            None => self.waiting.push(text.into()),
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
            "mcpServer/elicitation/request" if yes => {
                json!({"action": "accept", "content": {}, "_meta": null})
            }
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

    fn set(&mut self, id: &str, value: &str, out: &mut Out) {
        let mut change = |field: &str, value: Value| {
            self.changes.insert(field.into(), value);
        };
        match id {
            "model" => {
                change("model", json!(value));
                self.model = Some(value.into());
                // The next model may not know this one.
                self.effort = self.default_effort();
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
    }

    fn interrupt(&mut self, out: &mut Out) {
        if !self.waiting.is_empty() {
            self.waiting.clear();
            out.events.push(ChatEvent::Unsent);
            return;
        }
        let (Some(thread), Some(turn)) = (&self.thread, &self.turn) else {
            self.stop = self.thread.is_some();
            return;
        };
        // The answer to this says nothing: the turn ends as always.
        out.write.push(json!({
            "id": "interrupt",
            "method": "turn/interrupt",
            "params": {"threadId": thread, "turnId": turn},
        }));
    }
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
        "webSearch" => tool(string(&item["query"]).unwrap_or("web".into()), None, None),
        _ => None,
    }
}
