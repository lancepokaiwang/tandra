//! The ten tools. Everything here is read by agents, so it is in English.

use std::sync::{Mutex, MutexGuard, PoisonError};

use rmcp::handler::server::wrapper::Parameters;
use rmcp::{ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tandra_core::{
    Agent, Error, NewDispatch, NewHandoff, Project, Review, Status, Store, TaskPatch,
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
}

#[derive(Deserialize, schemars::JsonSchema)]
struct UpdateTaskParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    project_path: String,
    task_id: i64,
    title: Option<String>,
    description: Option<String>,
    /// Use `waiting` when you need an answer from the user.
    status: Option<Status>,
    /// Agent responsible for the task.
    assignee: Option<Agent>,
    /// Number of the bigger task that this one is a part of. 0 for none.
    parent_id: Option<i64>,
    /// Numbers of the tasks that must be done before this one. Replaces the
    /// earlier list.
    after: Option<Vec<i64>>,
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
    /// What is finished.
    done: String,
    /// What comes next, with enough detail to continue without asking.
    next: String,
    /// The request code, if the message that asked for this handoff names one.
    /// Copy it exactly. Otherwise leave it out.
    request: Option<String>,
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

#[tool_router]
impl Tandra {
    pub fn new(store: Store) -> Self {
        Tandra { store: Mutex::new(store) }
    }

    #[tool(
        description = "Read the project's unfinished tasks, latest handoffs and latest decisions. Always call this before you start working.",
        annotations(read_only_hint = true)
    )]
    fn get_project_context(&self, Parameters(p): Parameters<ProjectParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| store.context(project.id))
    }

    #[tool(
        description = "List the project's tasks, newest first, each with its latest handoff. Use this when get_project_context shows a task but not its handoff.",
        annotations(read_only_hint = true)
    )]
    fn list_tasks(&self, Parameters(p): Parameters<ListTasksParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            store.list_tasks_with_handoff(project.id, p.include_done.unwrap_or(false))
        })
    }

    #[tool(
        description = "Create a task with status todo. When you split a big task, create that task first, then its parts with parent_id, and give their order with after: the user sees both. Call a task by its number and title when you talk to the user."
    )]
    fn create_task(&self, Parameters(p): Parameters<CreateTaskParams>) -> ToolResult {
        self.run(&p.project_path, |store, project| {
            let description = p.description.as_deref().unwrap_or_default();
            let after = p.after.unwrap_or_default();
            store.create_part(project.id, &p.title, description, p.assignee, p.parent_id, &after)
        })
    }

    #[tool(
        description = "Change a task's title, description, status, assignee or place among the others. Set status to in_progress when you start a task and to done when it is finished. Fields you leave out stay unchanged."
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
        };
        self.run(&p.project_path, |store, project| store.update_task(project.id, p.task_id, patch))
    }

    #[tool(
        description = "Record what is done and what comes next on a task, so another agent can continue. Always call this before you stop."
    )]
    fn add_handoff(&self, Parameters(p): Parameters<AddHandoffParams>) -> ToolResult {
        let handoff = NewHandoff {
            task_id: p.task_id,
            from: p.from,
            to: p.to,
            done: p.done,
            next: p.next,
            request: p.request,
        };
        self.run(&p.project_path, |store, project| store.add_handoff(project.id, handoff))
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
        description = "Give the result of a review of dispatched work. Only call this when a review message asks you to, with the id that it names. Returning the work sets its task to todo and hands your note to the agent that did it; it is not dispatched again."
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
Before you stop, call add_handoff with what is done and what is next. \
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
        _ => error.to_string(),
    }
}
