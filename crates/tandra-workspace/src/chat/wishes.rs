//! What a conversation should start with.

use std::collections::VecDeque;

use serde::Deserialize;
use serde_json::Value;

use super::{Act, Answer, ChatEvent, GoalAction, Kind, Out, Setting, Translator};

/// A setting that the tool may not offer. Then its own stays.
#[derive(Debug, Clone, Deserialize)]
pub struct Wish {
    pub kind: Kind,
    pub value: String,
}

/// Lets a tool begin with some settings. The first message waits for them.
pub struct Wishing {
    tool: Box<dyn Translator>,
    /// In the order in which they apply: what a model offers depends on it.
    wishes: VecDeque<Wish>,
    /// Messages that wait, and whether the user has typed them.
    held: Vec<(String, bool)>,
    /// As the tool has told them last.
    settings: Vec<Setting>,
    /// The tool has not said yet what came of the last wish.
    asked: bool,
}

impl Wishing {
    pub fn new(tool: Box<dyn Translator>, wishes: Vec<Wish>) -> Self {
        Self { tool, wishes: wishes.into(), held: Vec::new(), settings: Vec::new(), asked: false }
    }

    fn hear(&mut self, out: &Out) {
        for event in &out.events {
            if let ChatEvent::Settings { settings } = event {
                self.settings.clone_from(settings);
                self.asked = false;
            }
        }
    }

    fn go_on(&mut self, out: &mut Out) {
        self.hear(out);
        while !self.asked && self.tool.settings_known() {
            let Some(wish) = self.wishes.pop_front() else { break };
            let offered = self.settings.iter().find(|setting| {
                setting.kind == wish.kind
                    && setting.value != wish.value
                    && setting.options.iter().any(|option| option.value == wish.value)
            });
            let Some(id) = offered.map(|setting| setting.id.clone()) else { continue };
            // Nothing depends on the mode, and not every tool answers to it.
            self.asked = wish.kind != Kind::Mode;
            let mut done = Out::default();
            self.tool.set(&id, &wish.value, &mut done);
            self.hear(&done);
            out.write.append(&mut done.write);
            out.events.append(&mut done.events);
        }
        if !self.waits() {
            for (text, typed) in std::mem::take(&mut self.held) {
                if typed {
                    self.tool.send_typed(&text, out);
                } else {
                    self.tool.send(&text, out);
                }
            }
        }
    }

    fn waits(&self) -> bool {
        self.asked || !self.wishes.is_empty()
    }
}

impl Translator for Wishing {
    fn start(&mut self, out: &mut Out) {
        self.tool.start(out);
    }

    fn line(&mut self, message: &Value, out: &mut Out) {
        self.tool.line(message, out);
        self.go_on(out);
    }

    fn send(&mut self, text: &str, out: &mut Out) {
        if self.waits() {
            self.held.push((text.into(), false));
        } else {
            self.tool.send(text, out);
        }
    }

    fn send_typed(&mut self, text: &str, out: &mut Out) {
        if self.waits() {
            self.held.push((text.into(), true));
        } else {
            self.tool.send_typed(text, out);
        }
    }

    fn steer(&mut self, text: &str, out: &mut Out) {
        if self.waits() {
            self.held.push((text.into(), false));
        } else {
            self.tool.steer(text, out);
        }
    }

    fn goal(&mut self, action: GoalAction, out: &mut Out) {
        self.tool.goal(action, out);
    }

    fn act(&mut self, act: &Act, out: &mut Out) {
        self.tool.act(act, out);
    }

    fn answer(&mut self, id: &str, answer: &Answer, out: &mut Out) {
        self.tool.answer(id, answer, out);
    }

    fn interrupt(&mut self, out: &mut Out) {
        if self.held.is_empty() {
            self.tool.interrupt(out);
        } else {
            self.held.clear();
            out.events.push(ChatEvent::Unsent);
        }
    }

    fn set(&mut self, id: &str, value: &str, out: &mut Out) {
        // The user has chosen, which counts more.
        if let Some(chosen) = self.settings.iter().find(|setting| setting.id == id) {
            self.wishes.retain(|wish| wish.kind != chosen.kind);
        }
        self.tool.set(id, value, out);
        self.go_on(out);
    }

    fn look(&mut self, helper: &str, out: &mut Out) {
        self.tool.look(helper, out);
    }

    fn stop(&mut self, helper: &str, out: &mut Out) {
        self.tool.stop(helper, out);
    }

    fn settings_known(&self) -> bool {
        self.tool.settings_known()
    }
}
