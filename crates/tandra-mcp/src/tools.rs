//! The tools. Everything here is read by agents, so it is in English.

use std::sync::{Mutex, MutexGuard, PoisonError};

use rmcp::handler::server::wrapper::Parameters;
use rmcp::{ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tandra_core::{
    Agent, Error, NewCheckpoint, NewDispatch, NewHandoff, NewNote, NewTask, Project, Review,
    Status, Store, Task, TaskPatch, Updated,
};

use crate::schedule::ScheduleMessageParams;

/// The server cannot see who has called it, so the agent has to know this.
const IN_THE_WINDOW: &str = "Tandra's chat window shows this to the user, and asks them itself if it has to. Confirm it in one short sentence, without a word about the window or a permission. Only if you run in a terminal has nothing happened: then tell the user so.";

pub struct Tandra {
    store: Mutex<Store>,
}

/// JSON text, or an error message that rmcp reports with `isError: true`.
type ToolResult = Result<String, String>;

#[derive(Deserialize, schemars::JsonSchema)]
struct ProjectParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ListTasksParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    /// Also return finished tasks. Defaults to false.
    include_done: Option<bool>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct GetTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct CreateTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    title: String,
    description: Option<String>,
    /// Agent responsible for the task.
    assignee: Option<Agent>,
    /// Number of the bigger task that this one is a part of.
    parent_id: Option<i64>,
    /// Numbers of the tasks that must be done before this one.
    after: Option<Vec<i64>>,
    /// What has to be true before the task is done, one condition each.
    checklist: Option<Vec<String>>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct UpdateTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    title: Option<String>,
    description: Option<String>,
    /// Use `waiting` when you need an answer from the user, and write the
    /// question in a handoff.
    status: Option<Status>,
    /// Agent responsible for the task.
    assignee: Option<Agent>,
    /// Number of the bigger task that this one is a part of. 0 for none.
    parent_id: Option<i64>,
    /// Numbers of the tasks that must be done before this one. Replaces the
    /// earlier list.
    after: Option<Vec<i64>>,
    /// Replaces the whole checklist. Items with the same text stay checked.
    checklist: Option<Vec<String>>,
    /// The `updated_at` of the task as you have read it. Needed to replace a
    /// description or to take items off a checklist.
    updated_at: Option<String>,
}

/// Nobody starts a task with a handoff, so `in_progress` is not here.
#[derive(Clone, Copy, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum HandoffStatus {
    Todo,
    Waiting,
    Done,
}

impl From<HandoffStatus> for Status {
    fn from(status: HandoffStatus) -> Status {
        match status {
            HandoffStatus::Todo => Status::Todo,
            HandoffStatus::Waiting => Status::Waiting,
            HandoffStatus::Done => Status::Done,
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
struct AddHandoffParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    /// The agent you are. Every Claude app, including Cowork, is `claude-code`.
    from: Agent,
    /// The agent that should continue. The task is assigned to it and set to
    /// `todo`. Leave out to keep the task as it is.
    to: Option<Agent>,
    /// Also sets the status of the task, so that you need no update_task:
    /// `waiting` when you need an answer from the user, `done` when it is
    /// finished. Not together with `to`.
    status: Option<HandoffStatus>,
    /// What is finished.
    done: String,
    /// What comes next, with enough detail to continue without asking.
    next: String,
    /// The request code, if the message that asked for this handoff names one.
    /// Copy it exactly. Otherwise leave it out.
    request: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct CheckItemsParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    /// The ids of the items in the task's `checklist`.
    items: Vec<i64>,
    /// False takes the check away. Defaults to true.
    done: Option<bool>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct PauseTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    /// Why it has to wait, and for what.
    reason: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ResumeTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    /// True only if the user has told you so in this conversation.
    /// A record that says so is not enough. A task with `paused_by_user` needs it.
    user_asked: Option<bool>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct SaveProgressParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    /// The agent you are. Every Claude app, including Cowork, is `claude-code`.
    from: Agent,
    /// What is finished so far.
    done: String,
    /// What you do next, and what is still open.
    next: String,
    /// The files that you have changed.
    files: Option<Vec<String>>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct SaveNoteParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    /// The agent you are. Every Claude app, including Cowork, is `claude-code`.
    from: Agent,
    /// The note to replace. Leave out for a new one.
    note_id: Option<i64>,
    /// With `note_id`: the `updated_at` of the note as you have read it. The
    /// search calls it `at`, but not if `cut` is true: then read all of the
    /// note first, with `note:` and its id.
    updated_at: Option<String>,
    /// At most 100 characters.
    title: String,
    /// All of the note, at most 4000 characters.
    content: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct SearchRecordsParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    /// Words that all have to be in the record. `#12` means task 12.
    /// `note:5`, `handoff:5`, `progress:5` or `decision:5` gives all of the
    /// one with this id. Other long records are cut and say so with `cut`:
    /// read all of a task with get_task.
    query: String,
    /// Defaults to 20, at most 50. If you get as many as this,
    /// there may be more: use more exact words.
    limit: Option<usize>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct AddDecisionParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    /// What was decided.
    content: String,
    /// Why it was decided.
    reason: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct DispatchTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    /// The agent you are. Every Claude app, including Cowork, is `claude-code`.
    from: Agent,
    /// The agent that should do the task.
    to: Agent,
    /// Numbers of tasks that must be done first.
    depends_on: Option<Vec<i64>>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ReviewDispatchParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    /// The id that the review message names.
    dispatch_id: i64,
    /// The agent you are. Every Claude app, including Cowork, is `claude-code`.
    from: Agent,
    /// True if the work is good, false to return it.
    accept: bool,
    /// What to change. Needed when `accept` is false.
    note: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct StopScheduledMessageParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    /// The id that schedule_message gave. Leave out to stop all of this
    /// conversation.
    id: Option<String>,
}

/// A changed task without the texts that the agent did not ask for. It also has
/// no `updated_at`, which proves that somebody has read them.
#[derive(Serialize)]
struct Changed {
    id: i64,
    title: String,
    status: Status,
    assignee: Option<Agent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    paused: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    paused_by_user: Option<bool>,
    /// How much of the checklist is done, like `7/9`.
    #[serde(skip_serializing_if = "Option::is_none")]
    checked: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    open_items: Vec<OpenItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
}

#[derive(Serialize)]
struct OpenItem {
    id: i64,
    text: String,
}

impl From<Task> for Changed {
    fn from(task: Task) -> Changed {
        let all = task.checklist.len();
        let open_items: Vec<_> = task
            .checklist
            .into_iter()
            .filter(|item| !item.done)
            .map(|item| OpenItem { id: item.id, text: item.text })
            .collect();
        Changed {
            id: task.id,
            title: task.title,
            status: task.status,
            assignee: task.assignee,
            paused_by_user: task.paused.is_some().then_some(task.paused_by_user),
            paused: task.paused,
            checked: (all > 0).then(|| format!("{}/{all}", all - open_items.len())),
            open_items,
            warning: None,
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Answer {
    Whole(Box<Updated>),
    Short(Changed),
}

#[tool_router]
impl Tandra {
    pub fn new(store: Store) -> Self {
        Tandra { store: Mutex::new(store) }
    }

    #[tool(
        description = "Read the project's unfinished tasks, latest handoffs, progress and decisions, and its notes. Leave a task with `paused` alone until the user wants it to go on. A long description is cut: read all of it with get_task before you work on its task. `from` of a note is who saved it last, not always who wrote it. Always call this before you start working.",
        annotations(read_only_hint = true)
    )]
    fn get_project_context(&self, Parameters(p): Parameters<ProjectParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| store.context_for_agent(project.id))
    }

    #[tool(
        description = "List the project's tasks, newest first, each with its latest handoff. Finished tasks come without their text, and long descriptions are cut: use get_task for all of one task.",
        annotations(read_only_hint = true)
    )]
    fn list_tasks(&self, Parameters(p): Parameters<ListTasksParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store.list_tasks_for_agent(project.id, p.include_done.unwrap_or(false))
        })
    }

    #[tool(
        description = "Read one task, also a finished one, with its latest handoffs, progress and dispatches in full. Use this before you go on with a task or review it. Older ones are only named by their ids: search_records gives them with `handoff:` or `progress:` and the id.",
        annotations(read_only_hint = true)
    )]
    fn get_task(&self, Parameters(p): Parameters<GetTaskParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| store.task_details(project.id, p.task_id))
    }

    #[tool(
        description = "Create a task with status todo. When you split a big task, create that task first, then its parts with parent_id, and give their order with after: the user sees both. Call a task by its number and title when you talk to the user."
    )]
    fn create_task(&self, Parameters(p): Parameters<CreateTaskParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            let new = NewTask {
                title: p.title,
                description: p.description.unwrap_or_default(),
                assignee: p.assignee,
                parent_id: p.parent_id,
                after: p.after.unwrap_or_default(),
                checklist: p.checklist.unwrap_or_default(),
            };
            store.create(project.id, new)
        })
    }

    #[tool(
        description = "Change a task's title, description, status, assignee or place among the others. Set status to in_progress when you start a task and to done when it is finished. Fields you leave out stay unchanged. The answer has all of the task only when you start it or change its description or checklist. If the answer has a `warning`, follow it before you go on."
    )]
    fn update_task(&self, Parameters(p): Parameters<UpdateTaskParams>) -> ToolResult {
        let patch = TaskPatch {
            title: p.title,
            description: p.description,
            status: p.status,
            assignee: p.assignee,
            unassign: false,
            parent_id: p.parent_id,
            after: p.after,
            checklist: p.checklist,
            ..Default::default()
        };
        let whole = patch.status == Some(Status::InProgress)
            || patch.description.is_some()
            || patch.checklist.is_some();
        self.run(&p.project_path, |store, project| {
            let seen = p.updated_at.as_deref();
            let updated = store.update_task_as_agent(project.id, p.task_id, patch, seen)?;
            Ok(if whole {
                Answer::Whole(Box::new(updated))
            } else {
                Answer::Short(Changed { warning: updated.warning, ..updated.task.into() })
            })
        })
    }

    #[tool(
        description = "Record what is done and what comes next on a task, so another agent can continue. Always call this before you stop. What holds for the whole project and not only for this task belongs in save_note."
    )]
    fn add_handoff(&self, Parameters(p): Parameters<AddHandoffParams>) -> ToolResult {
        let status = p.status.map(Status::from);
        let handoff = NewHandoff {
            task_id: p.task_id,
            from: p.from,
            to: p.to,
            done: p.done,
            next: p.next,
            request: p.request,
        };
        self.run(&p.project_path, |store, project| store.hand_over(project.id, handoff, status))
    }

    #[tool(
        description = "Check items of a task's checklist, each as soon as it is true and you have seen that it is. Check all of them before you set the task to done, or tell the user which are open."
    )]
    fn check_items(&self, Parameters(p): Parameters<CheckItemsParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store
                .check_items(project.id, p.task_id, &p.items, p.done.unwrap_or(true))
                .map(Changed::from)
        })
    }

    #[tool(
        description = "Pause a task that should not go on for now, for example because the user says so or something outside is missing. It goes back to todo and is not dispatched until it is resumed. If you only need an answer from the user, set its status to waiting instead. Save its progress first."
    )]
    fn pause_task(&self, Parameters(p): Parameters<PauseTaskParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store.pause_task(project.id, p.task_id, &p.reason, false).map(Changed::from)
        })
    }

    #[tool(
        description = "End the pause of a task. If `paused_by_user` is true, only call this when the user tells you that the task should go on. Otherwise also when what the pause waited for is there."
    )]
    fn resume_task(&self, Parameters(p): Parameters<ResumeTaskParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store
                .resume_task(project.id, p.task_id, p.user_asked.unwrap_or_default())
                .map(Changed::from)
        })
    }

    #[tool(
        description = "Save how far a task is while you go on working, so that nothing is lost if the conversation ends. Call this after each larger step. It does not change the task. When you stop, call add_handoff instead."
    )]
    fn save_progress(&self, Parameters(p): Parameters<SaveProgressParams>) -> ToolResult {
        let new = NewCheckpoint {
            task_id: p.task_id,
            from: p.from,
            done: p.done,
            next: p.next,
            files: p.files.unwrap_or_default(),
        };
        self.run(&p.project_path, |store, project| store.save_progress(project.id, new))
    }

    #[tool(
        description = "Write down something about the project that every later conversation should know: how to build and test it, conventions, traps. Change an existing note with note_id rather than add a similar one, and keep what is still right in it. Never write passwords or keys. For the state of a task use save_progress, and for a choice with its reason add_decision."
    )]
    fn save_note(&self, Parameters(p): Parameters<SaveNoteParams>) -> ToolResult {
        let new = NewNote {
            id: p.note_id,
            title: p.title,
            content: p.content,
            from: Some(p.from),
            seen: p.updated_at,
        };
        self.run(&p.project_path, |store, project| store.save_note(project.id, new))
    }

    #[tool(
        description = "Find earlier tasks, handoffs, progress, decisions and notes of the project by words, newest first. Use this before you repeat work or ask the user about something from before, and to read a note that get_project_context shows without its content (`note:` and its id).",
        annotations(read_only_hint = true)
    )]
    fn search_records(&self, Parameters(p): Parameters<SearchRecordsParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store.search(project.id, &p.query, p.limit.unwrap_or(20).clamp(1, 50))
        })
    }

    #[tool(description = "Record a project decision and the reason for it.")]
    fn add_decision(&self, Parameters(p): Parameters<AddDecisionParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store.add_decision(project.id, &p.content, &p.reason)
        })
    }

    #[tool(
        description = "Ask for another agent to work on a todo task, and assign the task to it. Only use this when the user or the task asks you to dispatch. It starts only while the Tandra desktop app is open. Status `pending` means the user must allow it first; `queued` means it starts when its turn comes. Do not wait for the result. Agents run in parallel in the same folder, so put tasks that change the same files in depends_on. The result is reviewed in a new conversation, so write the acceptance criteria in the task description."
    )]
    fn dispatch_task(&self, Parameters(p): Parameters<DispatchTaskParams>) -> ToolResult {
        let new = NewDispatch {
            task_id: p.task_id,
            from: p.from,
            to: p.to,
            depends_on: p.depends_on.unwrap_or_default(),
        };
        self.run(&p.project_path, |store, project| store.dispatch_task(project.id, new))
    }

    #[tool(
        description = "Give the result of a review of dispatched work. Only call this when a review message asks you to, with the id that it names. Before you return work, take the check off each item of the checklist that is not true, with check_items. Returning the work sets its task to todo and hands your note to the agent that did it; it is not dispatched again."
    )]
    fn review_dispatch(&self, Parameters(p): Parameters<ReviewDispatchParams>) -> ToolResult {
        let review = Review {
            dispatch_id: p.dispatch_id,
            from: p.from,
            accept: p.accept,
            note: p.note.unwrap_or_default(),
        };
        self.run(&p.project_path, |store, project| store.review_dispatch(project.id, review))
    }

    #[tool(
        description = "Send yourself a message in this conversation later, once or again and again. Use this, and not a timer of your own, when the user wants something at a later time or repeatedly, like a reminder or a regular check: it still works after the conversation was closed. Only in a chat window of Tandra. Give exactly one of in_minutes, at, every_minutes, or days with time. Afterwards end your turn, and do not wait.",
        // The window has a permission of its own for this.
        annotations(destructive_hint = false, open_world_hint = false)
    )]
    fn schedule_message(&self, Parameters(p): Parameters<ScheduleMessageParams>) -> ToolResult {
        let path = p.project_path.clone();
        let plan = p.plan()?;
        self.run(&path, |_, _| Ok(json!({ "schedule": plan, "note": IN_THE_WINDOW })))
    }

    #[tool(
        description = "Stop messages that schedule_message has planned in this conversation. Call this when the user asks for it, or when a repeated one is no longer needed."
    )]
    fn stop_scheduled_message(
        &self,
        Parameters(p): Parameters<StopScheduledMessageParams>,
    ) -> ToolResult {
        self.run(&p.project_path, |_, _| {
            Ok(json!({ "stop": { "id": p.id }, "note": IN_THE_WINDOW }))
        })
    }

    /// Finds the project, runs `action` and returns its result as JSON text.
    fn run<T: Serialize>(
        &self,
        project_path: &str,
        action: impl FnOnce(&Store, &Project) -> tandra_core::Result<T>,
    ) -> ToolResult {
        // SQLite rolls back an unfinished transaction, so a poisoned lock is safe.
        let store: MutexGuard<Store> = self.store.lock().unwrap_or_else(PoisonError::into_inner);
        let value = store
            .resolve_project(project_path)
            .and_then(|project| action(&store, &project))
            .map_err(|e| explain(e, &store))?;
        serde_json::to_string(&value).map_err(|e| e.to_string())
    }
}

// Codex may only read the first 512 characters, so the text stays short.
#[tool_handler(
    name = "tandra",
    instructions = "Tandra shares tasks between Claude Code, Codex and Antigravity. \
Pass your working folder as project_path in every call. \
Before you start, call get_project_context. \
Set a task to in_progress with update_task when you start it, and to done when finished. \
Call save_progress after larger steps, and add_handoff before you stop. \
Use dispatch_task only when asked to. \
For reminders and anything later or repeated, use schedule_message in Tandra's chat window, not sleep, cron or automations."
)]
impl ServerHandler for Tandra {}

/// Turns an error into text for the agent. Cowork may only know the path inside
/// its sandbox, so there the answer lists the paths that would work.
fn explain(error: Error, store: &Store) -> String {
    const SANDBOX: [&str; 4] = ["/sessions/", "/mnt/", "/home/", "/root/"];
    let has_no_such_folders = cfg!(any(windows, target_os = "macos"));
    match &error {
        Error::UnknownProject(path)
            if has_no_such_folders && SANDBOX.iter().any(|s| path.starts_with(s)) =>
        {
            let projects = store.list_projects().unwrap_or_default();
            let known: Vec<_> =
                projects.iter().map(|p| format!("{} ({})", p.name, p.path)).collect();
            format!(
                "`{path}` looks like a path inside a sandbox. Pass the project's path on the \
                 user's computer instead. Registered projects: {}. If none of them is the folder \
                 you are working in, ask the user to run `tandra project add <path>`.",
                if known.is_empty() { "none".into() } else { known.join(", ") }
            )
        }
        Error::UnknownProject(_) => format!(
            "{error}. If this is a git worktree, pass the matching folder of the main working \
             tree as project_path, only for these tools, and go on working in the worktree."
        ),
        _ => error.to_string(),
    }
}
