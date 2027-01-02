//! Conversations in a chat window. Runs the official tool that the user has
//! signed in to, in the mode that it offers to other programs. Each tool has a
//! translator between its messages and the events that the window knows.

mod acp;
mod claude;
mod codex;
mod wishes;

use std::collections::hash_map::RandomState;
use std::collections::{HashMap, VecDeque};
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::terminal::{Program, check_id};
use crate::{Error, Result};

pub use wishes::Wish;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatEvent {
    /// The tool is ready, and this is the conversation it uses.
    Ready { conversation: Option<String>, model: Option<String> },
    /// The tool takes long to start. These are the last lines of its errors.
    Slow { errors: String },
    /// It has started after all.
    Started,
    /// Adds to the text with this id, or replaces it.
    Text { id: String, role: Role, text: String, append: bool },
    /// Something the agent does. `None` leaves what was there.
    Tool {
        id: String,
        title: Option<String>,
        detail: Option<String>,
        output: Option<String>,
        state: Option<ToolState>,
    },
    /// What the user can choose for this conversation, all of it.
    Settings { settings: Vec<Setting> },
    /// What the user can call with a slash, all of it.
    Commands { commands: Vec<Command> },
    /// What the agent works towards, turn after turn. `None` if there is nothing.
    Goal { goal: Option<Goal> },
    /// Something did not work, but the conversation goes on.
    Problem { error: String },
    /// More output of a tool that is running.
    Output { id: String, text: String },
    /// The agent waits until the user answers. `detail` is everything that a
    /// yes allows, and `always` what more it allows from then on.
    Ask {
        id: String,
        title: String,
        detail: String,
        choices: Vec<Choice>,
        always: Vec<Grant>,
        questions: Vec<Question>,
        /// Who asks, if it is not the agent itself.
        helper: Option<String>,
    },
    /// Nobody needs to answer this any more.
    Answered { id: String },
    /// The agent works, also if nobody has written to it.
    Working,
    /// The agent waits in the middle of a turn, and goes on by itself. `until`
    /// is in milliseconds since 1970.
    Resting { until: Option<i64> },
    /// It goes on.
    Awake,
    /// The last message was stopped before the tool has got it.
    Unsent,
    /// The agent has finished and waits for the next message.
    Idle { error: Option<String> },
    /// What the user may want to write next, in the words of the tool.
    Suggested { text: String },
    /// The tool has ended.
    Closed { error: Option<String> },
    /// The agent, or a helper of it, has dispatched a task with Tandra.
    Dispatched { id: i64 },
    /// The agent wants to be told something later. `when` is as our own server has checked it.
    Schedule { id: String, message: String, when: Value },
    /// It does not need that any more. `None` stands for all of the conversation.
    Unschedule { id: Option<String> },
    /// The tool has a timer of its own, which ends with it. `None` if it is gone.
    Timer { id: String, plan: Option<OwnTimer> },
    /// Something that goes on beside the conversation. `None` leaves what was
    /// there.
    Helper {
        id: String,
        /// The helper that has started it, if it was not the agent itself.
        parent: Option<String>,
        kind: HelperKind,
        title: Option<String>,
        /// The step of the conversation that has started it.
        tool: Option<String>,
        state: Option<ToolState>,
        note: Option<String>,
        can_stop: bool,
    },
    /// How much of what the model can remember is in use, in tokens.
    Usage { used: u64, size: u64 },
    /// What the agent wants to do, all of it.
    Todo { steps: Vec<Step> },
    /// The tool has found a title.
    Titled { title: String },
    /// Where to begin again to take a message of the user back.
    Anchor {
        /// `None` is the one that was sent last.
        message: Option<String>,
        /// The last thing before it. `None` if it is the first.
        before: Option<String>,
        /// Brings the files back as they were then.
        restore: Option<String>,
    },
    /// The files that change to be as before `message`, or that have.
    Restored { message: String, dry: bool, files: Vec<String>, done: bool, error: Option<String> },
    /// The answer to a question beside the conversation.
    Aside { id: String, text: Option<String>, error: Option<String> },
    /// The agent has made it.
    Picture { id: String, path: String },
    /// The servers with tools that do not work, all of them.
    Servers { servers: Vec<Server> },
    /// What happens inside of a helper.
    Inside { id: String, events: Vec<ChatEvent> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Step {
    pub text: String,
    pub state: StepState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepState {
    Pending,
    Active,
    Done,
}

/// The tools have the same three states, and other names for them.
fn todo(all: &Value, text: &str) -> ChatEvent {
    let step = |one: &Value| {
        let state = match one["status"].as_str() {
            Some("completed") => StepState::Done,
            Some("in_progress" | "inProgress") => StepState::Active,
            _ => StepState::Pending,
        };
        Some(Step { text: string(&one[text])?, state })
    };
    ChatEvent::Todo { steps: all.as_array().into_iter().flatten().filter_map(step).collect() }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Server {
    pub name: String,
    pub state: ServerState,
    pub error: Option<String>,
    /// Whether the tool can try again.
    pub can_connect: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServerState {
    Failed,
    NeedsLogin,
}

/// Begins a new conversation with what was said in another one.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Fork {
    /// The last thing that it keeps, as an `Anchor` names it. `None` is all.
    pub upto: Option<String>,
}

/// What the user wants beside the conversation. A tool ignores what it cannot do.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Act {
    /// Brings the files back. `dry` only tells which.
    Restore {
        message: String,
        dry: bool,
    },
    Aside {
        id: String,
        question: String,
    },
    /// Lets the other windows of the tool know the name, too.
    Name {
        name: String,
    },
    /// Finds a title for a conversation about this.
    Title {
        about: String,
    },
    /// Tries to reach a server again.
    Connect {
        server: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OwnTimer {
    pub cron: String,
    pub message: String,
    pub once: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HelperKind {
    /// Another agent with a conversation of its own.
    Agent,
    /// A command that runs in the background.
    Task,
}

/// A helper of an earlier conversation with Claude Code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PastHelper {
    pub id: String,
    pub title: Option<String>,
    pub tool: Option<String>,
    /// Its transcript.
    pub file: PathBuf,
}

/// News about a helper that is known already.
fn news(id: &str, kind: HelperKind, state: ToolState, note: Option<String>) -> ChatEvent {
    ChatEvent::Helper {
        id: id.into(),
        parent: None,
        kind,
        title: None,
        tool: None,
        state: Some(state),
        note,
        can_stop: false,
    }
}

/// The output of a command in the background, as a step of its own.
fn output(
    id: &str,
    title: Option<String>,
    output: Option<String>,
    state: Option<ToolState>,
) -> ChatEvent {
    let step = ChatEvent::Tool { id: id.into(), title, detail: None, output, state };
    ChatEvent::Inside { id: id.into(), events: vec![step] }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Agent,
    Thought,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolState {
    Running,
    Done,
    Failed,
    /// The user or the agent has ended it early.
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    Allow,
    /// Also the same kind of thing from now on, as the tool understands it.
    AllowAlways,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Setting {
    pub id: String,
    pub kind: Kind,
    pub value: String,
    pub options: Vec<Named>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Model,
    Effort,
    /// What the agent may do without asking.
    Mode,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Command {
    /// Without the slash.
    pub name: String,
    pub description: Option<String>,
    /// What can follow the name.
    pub hint: Option<String>,
    /// Comes from a skill or a plugin, and not from the tool itself.
    pub skill: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Goal {
    pub objective: String,
    pub status: GoalStatus,
    /// How long the agent has worked on it.
    pub seconds: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalStatus {
    Active,
    Paused,
    Blocked,
    UsageLimited,
    BudgetLimited,
    Complete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalAction {
    Pause,
    Resume,
    Clear,
}

/// The name after a slash at the beginning, and what follows it.
fn command(text: &str) -> Option<(&str, &str)> {
    let text = text.strip_prefix('/')?;
    let (name, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    (!name.is_empty()).then(|| (name, rest.trim()))
}

impl Command {
    /// `None` for one that cannot be offered. After `clear`, the window would
    /// still show what the agent has forgotten.
    fn new(name: &Value, description: &Value, hint: &Value, skill: bool) -> Option<Self> {
        let name = string(name).filter(|name| name != "clear")?;
        Some(Self { name, description: string(description), hint: string(hint), skill })
    }

    /// The window knows how to describe it.
    fn own(name: &str) -> Self {
        Self { name: name.into(), description: None, hint: None, skill: false }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Named {
    pub value: String,
    pub name: String,
}

impl Setting {
    /// `None` if there is nothing to choose. The value it has now can always
    /// be seen, even if the tool does not list it.
    fn new(id: &str, kind: Kind, value: Option<String>, mut options: Vec<Named>) -> Option<Self> {
        let value = value?;
        if options.is_empty() {
            return None;
        }
        if options.iter().all(|option| option.value != value) {
            options.insert(0, Named { value: value.clone(), name: value.clone() });
        }
        Some(Self { id: id.into(), kind, value, options })
    }
}

fn plain(values: &[&str]) -> Vec<Named> {
    let named = |value: &&str| Named { value: (*value).into(), name: (*value).into() };
    values.iter().map(named).collect()
}

/// Something that the tool will not ask about again.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Grant {
    pub what: String,
    /// Where the tool keeps it, in its own words. `session` ends with the chat.
    pub place: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Question {
    pub id: String,
    pub text: String,
    pub options: Vec<Proposal>,
    pub several: bool,
    /// Nobody else should see the answer on the screen.
    pub secret: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Proposal {
    pub label: String,
    pub description: Option<String>,
}

fn proposals(options: &Value) -> Vec<Proposal> {
    let options = options.as_array().into_iter().flatten();
    let proposal = |option: &Value| {
        let description = string(&option["description"]);
        Some(Proposal { label: string(&option["label"])?, description })
    };
    options.filter_map(proposal).collect()
}

/// The name of our own server, whose tools need no permission. It has to come
/// from the tool that asks, and never from a text that an agent can write.
const OWN_SERVER: &str = "tandra";

/// Whether the window has something to do after this tool of ours.
fn concerns_window(tool: &str) -> bool {
    matches!(tool, "dispatch_task" | "schedule_message" | "stop_scheduled_message")
}

/// What the window has to do, from the answer of a tool of ours.
fn for_window(tool: &str, answer: &str) -> Option<ChatEvent> {
    let answer: Value = serde_json::from_str(answer).ok()?;
    match tool {
        "dispatch_task" => Some(ChatEvent::Dispatched { id: answer["id"].as_i64()? }),
        "schedule_message" => {
            let plan = &answer["schedule"];
            Some(ChatEvent::Schedule {
                id: string(&plan["id"])?,
                message: string(&plan["message"])?,
                when: Some(&plan["when"]).filter(|when| when.is_object())?.clone(),
            })
        }
        "stop_scheduled_message" => {
            let stop = answer["stop"].as_object()?;
            Some(ChatEvent::Unschedule { id: stop.get("id").and_then(string) })
        }
        _ => None,
    }
}

/// A question for a permission. What cannot be described cannot be allowed.
fn ask(
    id: String,
    title: &str,
    detail: String,
    mut choices: Vec<Choice>,
    always: Vec<Grant>,
) -> ChatEvent {
    if detail.trim().is_empty() {
        choices.retain(|choice| *choice == Choice::Deny);
    }
    if always.is_empty() {
        choices.retain(|choice| *choice != Choice::AllowAlways);
    }
    ChatEvent::Ask {
        id,
        title: title.into(),
        detail,
        choices,
        always,
        questions: Vec::new(),
        helper: None,
    }
}

/// Every field, so that nothing of what is allowed stays hidden.
fn fields(value: &Value, except: &[&str]) -> String {
    let fields = value.as_object().into_iter().flatten();
    let shown = fields.filter(|(name, value)| !except.contains(&name.as_str()) && !value.is_null());
    let line = |(name, value): (&String, &Value)| match value.as_str() {
        Some(text) => format!("{name}: {text}"),
        None => format!("{name}: {value:#}"),
    };
    shown.map(line).collect::<Vec<_>>().join("\n")
}

fn join(parts: &[String]) -> String {
    let parts: Vec<_> = parts.iter().filter(|part| !part.is_empty()).map(String::as_str).collect();
    parts.join("\n")
}

#[derive(Debug, Clone, Deserialize)]
pub struct Answer {
    pub choice: Choice,
    /// By the id of the question.
    #[serde(default)]
    pub answers: HashMap<String, Vec<String>>,
    /// Why not. Only Claude Code can be told.
    #[serde(default)]
    pub reason: Option<String>,
}

/// What to do after something has happened.
#[derive(Debug, Default)]
struct Out {
    /// Lines for the tool.
    write: Vec<Value>,
    events: Vec<ChatEvent>,
    /// Why the tool is of no use, and has to end.
    fatal: Option<String>,
}

/// Knows the messages of one tool. Does not start or read anything itself.
trait Translator: Send {
    fn start(&mut self, out: &mut Out);
    fn line(&mut self, message: &Value, out: &mut Out);
    fn send(&mut self, text: &str, out: &mut Out);
    /// From the user, who can call a command with it. Tandra itself cannot.
    fn send_typed(&mut self, text: &str, out: &mut Out) {
        self.send(text, out);
    }
    /// Says something in the middle of the turn, without an end to it.
    fn steer(&mut self, text: &str, out: &mut Out) {
        self.send(text, out);
    }
    fn goal(&mut self, _action: GoalAction, _out: &mut Out) {}
    fn answer(&mut self, id: &str, answer: &Answer, out: &mut Out);
    fn interrupt(&mut self, out: &mut Out);
    fn set(&mut self, id: &str, value: &str, out: &mut Out);
    /// The user looks at a helper, whose events may not have come by themselves.
    fn look(&mut self, _helper: &str, _out: &mut Out) {}
    fn stop(&mut self, _helper: &str, _out: &mut Out) {}
    fn act(&mut self, _act: &Act, _out: &mut Out) {}
    /// Whether the tool has said all that there is to choose, or will not.
    fn settings_known(&self) -> bool;
}

fn translator(
    program: Program,
    root: &Path,
    resume: Option<&str>,
    fork: Option<Fork>,
    history: &[Value],
    helpers: Vec<PastHelper>,
    wishes: Vec<Wish>,
) -> Result<Box<dyn Translator>> {
    let resume = resume.map(str::to_owned);
    let tool: Box<dyn Translator> = match program {
        Program::Claude => Box::new(claude::Claude::new(helpers).after(history)),
        Program::Codex => Box::new(codex::Codex::new(root, resume).fork(fork)),
        Program::Antigravity => Box::new(acp::Acp::new(root, resume).fork(fork)),
        Program::Shell => return Err(Error::Chat("a shell has no chat".into())),
    };
    Ok(Box::new(wishes::Wishing::new(tool, wishes)))
}

fn arguments<'a>(
    program: Program,
    resume: Option<&'a str>,
    fork: Option<&'a Fork>,
) -> Vec<&'a str> {
    match program {
        Program::Claude => {
            let mut args = vec![
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--permission-prompt-tool",
                "stdio",
            ];
            args.extend(resume.into_iter().flat_map(|id| ["--resume", id]));
            if let Some(fork) = fork {
                args.push("--fork-session");
                let upto = fork.upto.as_deref().into_iter();
                args.extend(upto.flat_map(|id| ["--resume-session-at", id]));
            }
            args
        }
        Program::Codex => vec!["app-server"],
        _ => vec!["acp"],
    }
}

type Emit = Arc<dyn Fn(Vec<ChatEvent>) + Send + Sync>;

#[derive(Default)]
pub struct Chats {
    all: Mutex<HashMap<u32, Arc<Chat>>>,
    last_id: Mutex<u32>,
}

struct Chat {
    program: Program,
    root: PathBuf,
    resume: Option<String>,
    fork: Option<Fork>,
    /// So long may the tool take to start before the user hears of it.
    patience: Duration,
    emit: Emit,
    state: Mutex<State>,
}

const PATIENCE: Duration = Duration::from_secs(20);
/// So many lines of errors are kept, and so many say why a tool has ended.
const ERRORS: usize = 30;
const LAST_ERRORS: usize = 5;
/// No line of errors is longer, in characters.
const ERROR_WIDTH: usize = 500;

struct State {
    translator: Box<dyn Translator>,
    /// `None` before the start and after the end.
    process: Option<(Child, Sender<Value>)>,
    /// While the tool has not said that it is there.
    starting: Option<Starting>,
    closed: bool,
}

struct Starting {
    /// Ends the wait when it is dropped.
    _wait: Sender<()>,
    /// The user has heard that it takes long.
    told: bool,
}

/// What a tool has written to its errors last.
type Errors = Arc<Mutex<VecDeque<String>>>;

impl Chats {
    /// `history` holds the earlier lines of a conversation with Claude Code,
    /// which does not send them itself. It is started when the user begins to
    /// write, so that looking at a conversation changes nothing.
    ///
    /// `wishes` are what it should start with, in the order in which they apply.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        &self,
        program: Program,
        root: &Path,
        resume: Option<&str>,
        fork: Option<Fork>,
        history: &[Value],
        helpers: Vec<PastHelper>,
        wishes: Vec<Wish>,
        emit: impl Fn(Vec<ChatEvent>) + Send + Sync + 'static,
    ) -> Result<u32> {
        resume.map_or(Ok(()), check_id)?;
        let upto = fork.as_ref().and_then(|fork| fork.upto.as_deref());
        upto.map_or(Ok(()), check_id)?;
        let history = claude::upto(history, upto);
        let mut before = claude::history(history);
        let helpers = if upto.is_some() { claude::kept(helpers, history) } else { helpers };
        before.extend(helpers.iter().map(claude::past));
        let chat = Arc::new(Chat {
            program,
            root: root.to_owned(),
            resume: resume.map(str::to_owned),
            fork: fork.clone(),
            patience: PATIENCE,
            emit: Arc::new(emit),
            state: Mutex::new(State {
                translator: translator(program, root, resume, fork, history, helpers, wishes)?,
                process: None,
                starting: None,
                closed: false,
            }),
        });
        // Known before it starts, so that nothing can miss its process.
        let mut last_id = self.last_id.lock().unwrap_or_else(PoisonError::into_inner);
        *last_id += 1;
        let id = *last_id;
        drop(last_id);
        self.lock().insert(id, Arc::clone(&chat));
        let started = if program == Program::Claude {
            // Fails now and not after the first message.
            crate::usage::tool(program, &[]).map(|_| {
                // A fork gets its own id with the first message.
                let conversation = chat.resume.clone().filter(|_| chat.fork.is_none());
                before.push(ChatEvent::Ready { conversation, model: None });
                (chat.emit)(before);
            })
        } else {
            chat.run(&mut chat.lock())
        };
        if started.is_err() {
            self.lock().remove(&id);
        }
        started.map(|()| id)
    }

    /// Starts the tool, if it does not run yet.
    pub fn prepare(&self, id: u32) -> Result<()> {
        let chat = self.get(id)?;
        let mut state = chat.lock();
        if state.process.is_none() { chat.run(&mut state) } else { Ok(()) }
    }

    pub fn set(&self, id: u32, setting: &str, value: &str) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.set(setting, value, out));
        Ok(())
    }

    /// `typed` says that it is from the user, and may be a command.
    pub fn send(&self, id: u32, text: &str, typed: bool) -> Result<()> {
        let chat = self.get(id)?;
        let mut state = chat.lock();
        if state.process.is_none() {
            chat.run(&mut state)?;
        }
        chat.with(&mut state, |translator, out| match typed {
            true => translator.send_typed(text, out),
            false => translator.send(text, out),
        });
        Ok(())
    }

    pub fn steer(&self, id: u32, text: &str) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.steer(text, out));
        Ok(())
    }

    pub fn goal(&self, id: u32, action: GoalAction) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.goal(action, out));
        Ok(())
    }

    pub fn answer(&self, id: u32, ask: &str, answer: &Answer) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.answer(ask, answer, out));
        Ok(())
    }

    pub fn interrupt(&self, id: u32) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.interrupt(out));
        Ok(())
    }

    pub fn look(&self, id: u32, helper: &str) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.look(helper, out));
        Ok(())
    }

    pub fn stop(&self, id: u32, helper: &str) -> Result<()> {
        let chat = self.get(id)?;
        chat.with(&mut chat.lock(), |translator, out| translator.stop(helper, out));
        Ok(())
    }

    /// Also starts the tool, which may not have been needed until now.
    pub fn act(&self, id: u32, act: &Act) -> Result<()> {
        let chat = self.get(id)?;
        let mut state = chat.lock();
        if state.process.is_none() {
            chat.run(&mut state)?;
        }
        chat.with(&mut state, |translator, out| translator.act(act, out));
        Ok(())
    }

    pub fn close(&self, id: u32) {
        let chat = self.lock().remove(&id);
        if let Some(chat) = chat {
            chat.close();
        }
    }

    pub fn close_all(&self) {
        let all: Vec<_> = self.lock().drain().collect();
        all.iter().for_each(|(_, chat)| chat.close());
    }

    fn get(&self, id: u32) -> Result<Arc<Chat>> {
        self.lock().get(&id).cloned().ok_or_else(|| Error::Chat("this chat is closed".into()))
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<u32, Arc<Chat>>> {
        self.all.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Chat {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Lets the translator work, then passes on what it says.
    fn with(&self, state: &mut State, work: impl FnOnce(&mut dyn Translator, &mut Out)) {
        let mut out = Out::default();
        work(state.translator.as_mut(), &mut out);
        if let Some((_, input)) = &state.process {
            for line in out.write {
                let _ = input.send(line);
            }
        }
        if out.events.iter().any(|event| matches!(event, ChatEvent::Ready { .. })) {
            self.started(state);
        }
        if let Some(error) = out.fatal {
            out.events.push(ChatEvent::Closed { error: Some(error) });
        }
        if !out.events.is_empty() && !state.closed {
            let closed = matches!(out.events.last(), Some(ChatEvent::Closed { .. }));
            (self.emit)(out.events);
            if closed {
                state.closed = true;
                state.starting = None;
                if let Some((child, _)) = state.process.take() {
                    crate::usage::end(child);
                }
            }
        }
    }

    fn started(&self, state: &mut State) {
        if state.starting.take().is_some_and(|starting| starting.told) {
            (self.emit)(vec![ChatEvent::Started]);
        }
    }

    /// Tells the user if the tool takes long, and what it complains about.
    fn watch_start(self: &Arc<Self>, state: &mut State, errors: Errors) {
        let (wait, started) = channel::<()>();
        state.starting = Some(Starting { _wait: wait, told: false });
        let chat = Arc::clone(self);
        thread::spawn(move || {
            let mut said = None;
            while started.recv_timeout(if said.is_none() {
                chat.patience
            } else {
                chat.patience / 4
            }) == Err(RecvTimeoutError::Timeout)
            {
                let errors = last_lines(&errors, ERRORS);
                if said.as_ref() == Some(&errors) {
                    continue;
                }
                let mut state = chat.lock();
                let Some(starting) = &mut state.starting else { return };
                starting.told = true;
                (chat.emit)(vec![ChatEvent::Slow { errors: errors.clone() }]);
                said = Some(errors);
            }
        });
    }

    fn run(self: &Arc<Self>, state: &mut State) -> Result<()> {
        let arguments = arguments(self.program, self.resume.as_deref(), self.fork.as_ref());
        let command = crate::usage::tool(self.program, &arguments)?;
        self.run_command(state, command)
    }

    fn run_command(
        self: &Arc<Self>,
        state: &mut State,
        mut command: std::process::Command,
    ) -> Result<()> {
        if state.closed {
            return Err(Error::Chat("this chat is closed".into()));
        }
        crate::usage::hide_window(&mut command);
        if self.program == Program::Claude {
            // Not as an argument, which an older version would refuse.
            command.env("CLAUDE_CODE_FORWARD_SUBAGENT_TEXT", "1");
            // Keeps the files as they were before each message.
            command.env("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "1");
        }
        let mut child = command
            .current_dir(&self.root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::Chat(e.to_string()))?;
        let (mut input, output, errors) =
            match (child.stdin.take(), child.stdout.take(), child.stderr.take()) {
                (Some(input), Some(output), Some(errors)) => (input, output, errors),
                _ => return Err(Error::Chat("the tool cannot be reached".into())),
            };
        // A thread of its own: the tool may not read while it is writing.
        let (tx, rx) = channel::<Value>();
        thread::spawn(move || {
            for line in rx {
                if writeln!(input, "{line}").and_then(|()| input.flush()).is_err() {
                    break;
                }
            }
        });
        let kept = Errors::default();
        let reader = thread::spawn({
            let kept = Arc::clone(&kept);
            move || read_errors(errors, &kept)
        });
        state.process = Some((child, tx));
        self.watch_start(state, Arc::clone(&kept));
        self.with(state, |translator, out| translator.start(out));
        let chat = Arc::clone(self);
        thread::spawn(move || {
            let mut output = BufReader::new(output);
            let mut line = Vec::new();
            while let Ok(1..) = output.read_until(b'\n', &mut line) {
                // A login shell may print other things first.
                if let Ok(message) = serde_json::from_slice::<Value>(&line) {
                    let mut state = chat.lock();
                    // It is only ready with the first message of the user.
                    if chat.program == Program::Claude {
                        chat.started(&mut state);
                    }
                    chat.with(&mut state, |translator, out| translator.line(&message, out));
                }
                line.clear();
            }
            let _ = reader.join();
            chat.ended(last_lines(&kept, LAST_ERRORS));
        });
        Ok(())
    }

    fn ended(&self, errors: String) {
        let mut state = self.lock();
        state.starting = None;
        let Some((child, _)) = state.process.take() else { return };
        crate::usage::end(child);
        if !state.closed {
            state.closed = true;
            let error = Some(errors).filter(|errors| !errors.is_empty());
            (self.emit)(vec![ChatEvent::Closed { error }]);
        }
    }

    fn close(&self) {
        let mut state = self.lock();
        state.closed = true;
        state.starting = None;
        if let Some((child, _)) = state.process.take() {
            crate::usage::end(child);
        }
    }
}

/// Reads all of it, and keeps the end, where the reason is.
fn read_errors(errors: impl Read, kept: &Errors) {
    let mut errors = BufReader::new(errors);
    let mut line = Vec::new();
    while let Ok(1..) = errors.read_until(b'\n', &mut line) {
        let text: String =
            String::from_utf8_lossy(&line).trim().chars().take(ERROR_WIDTH).collect();
        line.clear();
        if text.is_empty() {
            continue;
        }
        let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
        kept.push_back(text);
        if kept.len() > ERRORS {
            kept.pop_front();
        }
    }
}

fn last_lines(errors: &Errors, count: usize) -> String {
    let errors = errors.lock().unwrap_or_else(PoisonError::into_inner);
    let lines: Vec<_> = errors.iter().skip(errors.len().saturating_sub(count)).cloned().collect();
    lines.join("\n")
}

/// An id that nobody else has. Not a secret.
fn new_id() -> String {
    let part = || RandomState::new().build_hasher().finish();
    let (a, b) = (part(), part());
    format!(
        "{:08x}-{:04x}-4{:03x}-8{:03x}-{:012x}",
        a >> 32,
        (a >> 16) & 0xffff,
        a & 0xfff,
        b >> 52,
        b & 0xffff_ffff_ffff
    )
}

/// The text of a field, `None` if it has none.
fn string(value: &Value) -> Option<String> {
    value.as_str().filter(|text| !text.is_empty()).map(str::to_owned)
}

/// For things that can be long: the window does not need more.
fn shorten(text: String) -> String {
    const LIMIT: usize = 20_000;
    match text.char_indices().nth(LIMIT) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}

#[cfg(test)]
mod feature_tests;
#[cfg(test)]
mod tests;
