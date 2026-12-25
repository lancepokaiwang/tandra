//! `claude -p` with `stream-json` in both directions. How it asks for
//! permission is not in its documentation, but in the official open source SDK:
//! <https://github.com/anthropics/claude-agent-sdk-python>

use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};

use super::{
    Answer, ChatEvent, Choice, Kind, Named, Out, Question, Role, Setting, ToolState, Translator,
    plain, shorten, string,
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
}

impl Claude {
    fn control(&mut self, request: Value, out: &mut Out) {
        self.last_id += 1;
        let id = format!("tandra-{}", self.last_id);
        out.write.push(json!({"type": "control_request", "request_id": id, "request": request}));
    }

    /// Answers to `control`: only those with something to know matter.
    fn control_response(&mut self, response: &Value, out: &mut Out) {
        if let Some(error) = string(&response["error"]) {
            out.events.push(ChatEvent::Problem { error });
            out.events.push(self.settings());
            return;
        }
        let answer = &response["response"];
        if let Some(models) = answer["models"].as_array() {
            self.models.clone_from(models);
            self.mode = string(&answer["current_permission_mode"]);
            self.control(json!({"subtype": "get_settings"}), out);
        } else if answer["applied"].is_object() {
            let model = answer["applied"]["model"].as_str();
            let is = |m: &&Value| m["resolvedModel"].as_str() == model;
            // Several names can mean the same model.
            let same = self.chosen().filter(is).or_else(|| self.models.iter().find(is));
            self.model = same.and_then(|m| string(&m["value"])).or(model.map(Into::into));
            self.effort = string(&answer["applied"]["effort"]);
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
        let questions = if name == "AskUserQuestion" { questions(request) } else { Vec::new() };
        let mut choices = vec![Choice::Allow, Choice::Deny];
        if questions.is_empty() && suggestions(request).is_some() {
            choices.insert(1, Choice::AllowAlways);
        }
        let (title, detail) = describe(&name, &request["input"]);
        out.events.push(ChatEvent::Ask {
            id: id.clone(),
            title: if questions.is_empty() { "tool" } else { "question" }.into(),
            detail: match detail {
                _ if !questions.is_empty() => String::new(),
                Some(detail) if detail != title => format!("{title}\n{detail}"),
                _ => title,
            },
            choices,
            questions,
        });
        self.asked.insert(id, request.clone());
    }
}

impl Translator for Claude {
    fn start(&mut self, out: &mut Out) {
        self.control(json!({"subtype": "initialize", "hooks": null}), out);
    }

    fn line(&mut self, message: &Value, out: &mut Out) {
        // What helpers of the agent do is not shown one by one.
        if message["parent_tool_use_id"].is_string() {
            return;
        }
        match message["type"].as_str().unwrap_or("") {
            "system" if message["subtype"] == "init" => out.events.push(ChatEvent::Ready {
                conversation: string(&message["session_id"]),
                model: string(&message["model"]),
            }),
            // Also when the agent has changed it, for example after a plan.
            "system" if message["permissionMode"].is_string() => {
                self.mode = string(&message["permissionMode"]);
                out.events.push(self.settings());
            }
            "control_response" => self.control_response(&message["response"], out),
            "stream_event" => self.piece(&message["event"], out),
            "assistant" => {
                let id = message["message"]["id"].as_str().unwrap_or("");
                let streamed = self.streamed.contains(id);
                let blocks = message["message"]["content"].as_array().into_iter().flatten();
                if let Some(text) = blocks.filter_map(|block| string(&block["text"])).next_back() {
                    self.last_text = Some(text);
                }
                out.events.extend(
                    events(message)
                        .into_iter()
                        .filter(|event| !(streamed && matches!(event, ChatEvent::Text { .. }))),
                );
            }
            // The window shows what the user sends by itself.
            "user" => out.events.extend(
                events(message).into_iter().filter(|e| !matches!(e, ChatEvent::Text { .. })),
            ),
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
            }
            _ => {}
        }
    }

    fn send(&mut self, text: &str, out: &mut Out) {
        self.stopped = false;
        out.write.push(json!({
            "type": "user",
            "message": {"role": "user", "content": text},
            "parent_tool_use_id": null,
            "session_id": "default",
        }));
    }

    fn answer(&mut self, id: &str, answer: &Answer, out: &mut Out) {
        let Some(request) = self.asked.remove(id) else { return };
        let mut input = request["input"].clone();
        let response = match answer.choice {
            Choice::Deny => json!({"behavior": "deny", "message": "The user said no."}),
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
        let response = json!({"subtype": "success", "request_id": id, "response": response});
        out.write.push(json!({"type": "control_response", "response": response}));
        out.events.push(ChatEvent::Answered { id: id.into() });
    }

    fn interrupt(&mut self, out: &mut Out) {
        self.stopped = true;
        self.control(json!({"subtype": "interrupt"}), out);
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

fn suggestions(request: &Value) -> Option<&Value> {
    let rules = &request["permission_suggestions"];
    rules.as_array().is_some_and(|rules| !rules.is_empty()).then_some(rules)
}

/// Answers go by the text of the question.
fn questions(request: &Value) -> Vec<Question> {
    let questions = request["input"]["questions"].as_array().into_iter().flatten();
    let question = |q: &Value| {
        let text = string(&q["question"])?;
        let options = q["options"].as_array().into_iter().flatten();
        Some(Question {
            id: text.clone(),
            text,
            options: options.filter_map(|option| string(&option["label"])).collect(),
            several: q["multiSelect"] == true,
        })
    };
    questions.filter_map(question).collect()
}

/// A line that says what a tool does, and the rest of it.
fn describe(name: &str, input: &Value) -> (String, Option<String>) {
    let all = || {
        let some = input.as_object().is_some_and(|input| !input.is_empty());
        some.then(|| shorten(format!("{input:#}")))
    };
    if let Some(command) = string(&input["command"]) {
        return (command, None);
    }
    if let Some(plan) = string(&input["plan"]) {
        return (name.into(), Some(shorten(plan)));
    }
    let Some(path) = string(&input["file_path"]) else {
        let what = ["pattern", "url", "query", "description"];
        let what = what.iter().find_map(|field| string(&input[field]));
        return (what.map_or(name.into(), |what| format!("{name} · {what}")), all());
    };
    let lines = |text: &str, sign: &str| {
        text.lines().map(|line| format!("{sign}{line}\n")).collect::<String>()
    };
    let one = |edit: &Value| {
        let old = edit["old_string"].as_str().unwrap_or("");
        let new = edit["new_string"].as_str().or(edit["content"].as_str()).unwrap_or("");
        lines(old, "-") + &lines(new, "+")
    };
    let change = match input["edits"].as_array() {
        Some(edits) => edits.iter().map(one).collect(),
        None => one(input),
    };
    (format!("{name} · {path}"), (!change.is_empty()).then(|| shorten(change)))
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
                    state: ToolState::Running,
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
                    state: if block["is_error"] == true {
                        ToolState::Failed
                    } else {
                        ToolState::Done
                    },
                })
            }
            _ => None,
        }
    };
    blocks.iter().enumerate().filter_map(event).collect()
}

/// What was said before, from the lines of the transcript.
pub fn history(lines: &[Value]) -> Vec<ChatEvent> {
    let shown = lines.iter().filter(|line| {
        ["isMeta", "isSidechain", "isCompactSummary"].iter().all(|flag| line[flag] != true)
    });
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
        if let ChatEvent::Tool { state: state @ ToolState::Running, .. } = event {
            *state = ToolState::Done;
        }
    }
    all
}

fn is_note(text: &str) -> bool {
    let tags = ["<command-", "<local-command", "<system-reminder", "<task-notification", "<ide_"];
    tags.iter().any(|tag| text.trim_start().starts_with(tag))
}
