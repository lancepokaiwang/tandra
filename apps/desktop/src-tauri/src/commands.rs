//! What the window may ask for. It names projects by id and files by their path
//! inside the project, never by a full path.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tandra_core::{
    Activity, Agent, Decision, DispatchKind, DispatchStatus, NewNote, NewTask, Note, Project,
    Status, Store, TaskHistory, TaskPatch, TaskWithHandoff, Work, default_data_dir,
};
use tandra_history::{
    Conversation, Found, History, Homes, Ledger, Running, Session, Spent, State as Doing, Tool,
    Watch,
};
use tandra_workspace::{
    Account, Act, Answer, Brief, ChatEvent, Chats, ClaudeSession, CloudJob, CommitDetails,
    CommitLog, Diff, Entry, Fork, GitHubAccount, GoalAction, Limit, Opener, PastHelper, Preview,
    Program, Pulls, Repository, TerminalEvent, Terminals, ToolSchedule, Wish,
    account as ask_account, claude_sessions, commit_diff, commit_picture, create_folder,
    delete_conversation as delete_with_tool, design_icons as draw_icons, find_icon, find_named,
    find_repositories, forget_icon, git_commit, git_diff, git_history, git_init,
    keep_drawing as keep_svg, keep_icon, list_dir, list_files, old_picture, open_file, open_in,
    open_in_vscode, open_pulls, openers as find_openers, own_icon, picture as read_picture,
    preview, repositories, show_in_file_manager, usage, write_file,
};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Manager, State, UserAttentionType, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::dispatch::runner_name;

/// The UI translates `code`; `detail` is the original message.
#[derive(Debug, Clone, Serialize)]
pub struct CommandError {
    pub code: &'static str,
    pub detail: String,
}

impl From<tandra_core::Error> for CommandError {
    fn from(e: tandra_core::Error) -> Self {
        use tandra_core::Error;
        let code = match &e {
            Error::UnknownProject(_) => "unknown_project",
            Error::DuplicateProject(_) => "duplicate_project",
            Error::InUse(_) => "in_use",
            _ => "store",
        };
        Self { code, detail: e.to_string() }
    }
}

impl From<tandra_workspace::Error> for CommandError {
    fn from(e: tandra_workspace::Error) -> Self {
        Self { code: e.code(), detail: e.to_string() }
    }
}

pub type Result<T> = std::result::Result<T, CommandError>;

#[derive(Debug, Serialize)]
pub struct ProjectView {
    id: i64,
    name: String,
    path: String,
    exists: bool,
    auto_dispatch: bool,
    /// The place of the chats that belong to no project.
    general: bool,
}

/// The folder that the chats without a project work in.
fn general_folder() -> Option<PathBuf> {
    Some(default_data_dir().ok()?.join("chats"))
}

impl From<Project> for ProjectView {
    fn from(p: Project) -> Self {
        let path = Path::new(&p.path);
        let exists = path.is_dir();
        let general = general_folder().is_some_and(|folder| folder == path);
        Self {
            id: p.id,
            name: p.name,
            path: p.path,
            exists,
            auto_dispatch: p.auto_dispatch,
            general,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Bill {
    spent: Vec<Spent>,
    /// How many files could not be read, so that their tokens are missing.
    unread: usize,
}

pub struct App {
    /// A store that cannot be opened is reported in the window.
    store: Result<Mutex<Store>>,
    pub terminals: Terminals,
    pub chats: Chats,
    history: History,
    /// The number of the last search. Older ones stop.
    search: AtomicU64,
    /// Only one at a time can bring it up to date.
    ledger: Mutex<()>,
    agents: Mutex<Agents>,
    /// Under this name it claims dispatches.
    pub runner: String,
    /// When that name was last shown to be there. By the clock, which also goes
    /// on while the computer sleeps.
    pub last_beat: Mutex<Option<SystemTime>>,
    /// The repositories inside of each project, and when they were looked for.
    inner: Mutex<HashMap<PathBuf, (Instant, Vec<String>)>>,
}

/// What was found out about the sessions of all agents.
#[derive(Default)]
struct Agents {
    watch: Watch,
    claude: Vec<ClaudeSession>,
    /// When Claude Code gave the last list.
    answered: Option<Instant>,
    /// When to ask it again, and what its records looked like the last time.
    asked: Option<(Instant, HashMap<String, i64>)>,
}

impl Agents {
    /// Takes the answer of Claude Code, and says when to ask again even without
    /// a sign of news. If it fails once, what was known stays for a while.
    fn hear(&mut self, answer: tandra_workspace::Result<Vec<ClaudeSession>>) -> Duration {
        /// A program can end without a sign.
        const AGAIN: Duration = Duration::from_secs(30);
        const AFTER_FAILURE: Duration = Duration::from_secs(5);
        const KEEP: Duration = Duration::from_secs(60);
        match answer {
            Ok(claude) => {
                self.claude = claude;
                self.answered = Some(Instant::now());
                AGAIN
            }
            Err(tandra_workspace::Error::NotInstalled(_)) => {
                self.claude.clear();
                AGAIN
            }
            Err(_) => {
                if self.answered.is_none_or(|at| at.elapsed() > KEEP) {
                    self.claude.clear();
                }
                AFTER_FAILURE
            }
        }
    }
}

impl App {
    pub fn new(store: tandra_core::Result<Store>) -> Self {
        Self {
            store: store.map(Mutex::new).map_err(Into::into),
            terminals: Terminals::default(),
            chats: Chats::default(),
            history: History::new(Homes::of_user()),
            search: AtomicU64::default(),
            ledger: Mutex::default(),
            agents: Mutex::default(),
            runner: runner_name(),
            last_beat: Mutex::default(),
            inner: Mutex::default(),
        }
    }

    /// Ends every program that was started for the window.
    pub fn close_all(&self) {
        // First, so that a chat that closes cannot report its run as failed.
        self.interrupt_dispatches();
        self.terminals.close_all();
        self.chats.close_all();
    }

    pub fn store(&self) -> Result<MutexGuard<'_, Store>> {
        let store = self.store.as_ref().map_err(Clone::clone)?;
        Ok(store.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn projects(&self) -> Result<Vec<ProjectView>> {
        // The folders are checked without holding the lock: a network folder
        // can take long to answer.
        let projects = self.store()?.list_projects()?;
        Ok(projects.into_iter().map(Into::into).collect())
    }

    /// Everything in all projects that is not done, or whose review needs the user.
    fn open_tasks(&self) -> Result<Vec<TaskWithHandoff>> {
        let store = self.store()?;
        let mut tasks = Vec::new();
        for project in store.list_projects()? {
            let all = store.list_tasks_with_handoff(project.id, true)?;
            tasks
                .extend(all.into_iter().filter(|t| t.task.status != Status::Done || needs_user(t)));
        }
        Ok(tasks)
    }

    /// What the agents do now in all projects. A tool that is not there or does
    /// not answer has no sessions.
    fn agents(&self) -> Result<Vec<Session>> {
        let projects = self.store()?.list_projects()?;
        let projects: Vec<_> = projects.into_iter().map(|p| (p.id, p.path.into())).collect();
        let homes = self.history.homes();
        let mut agents = self.agents.lock().unwrap_or_else(PoisonError::into_inner);
        let since = Watch::claude_since(homes);
        let known = |(again, then): &(Instant, _)| Instant::now() < *again && *then == since;
        if !agents.asked.as_ref().is_some_and(known) {
            let wait = agents.hear(claude_sessions());
            agents.asked = Some((Instant::now() + wait, since.clone()));
        }
        let claude: Vec<_> = agents
            .claude
            .iter()
            .map(|session| Running {
                id: session.id.clone(),
                folder: session.folder.clone(),
                state: match session {
                    s if s.is_waiting() => Doing::Waiting,
                    s if s.is_busy() => Doing::Busy,
                    _ => Doing::Idle,
                },
                since: since.get(&session.id).copied().unwrap_or(session.started_at),
            })
            .collect();
        Ok(agents.watch.sessions(homes, &projects, &claude))
    }

    /// What all models took, from the records that the tools keep.
    fn tokens(&self, ledger: &Path) -> Result<Bill> {
        let projects = self.store()?.list_projects()?;
        let projects: Vec<_> = projects.into_iter().map(|p| (p.id, p.path.into())).collect();
        let _one = self.ledger.lock().unwrap_or_else(PoisonError::into_inner);
        let spent = Ledger::open(ledger).and_then(|mut ledger| {
            let unread = ledger.update(self.history.homes())?;
            Ok(Bill { spent: ledger.spent(&projects)?, unread })
        });
        spent.map_err(|e| CommandError { code: "tokens", detail: e.to_string() })
    }

    fn add_project(&self, path: &str) -> Result<ProjectView> {
        let name = Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned());
        Ok(self.store()?.add_project(name.as_deref().unwrap_or(path), path)?.into())
    }

    /// The window asks every second, but new repositories are rare.
    fn repositories(&self, project_id: i64) -> Result<Vec<Repository>> {
        const AGAIN: Duration = Duration::from_secs(10);
        let root = self.root(project_id)?;
        let lock = || self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let known = lock().get(&root).filter(|(at, _)| at.elapsed() < AGAIN).cloned();
        let inner = match known {
            Some((_, inner)) => inner,
            None => {
                let inner = find_repositories(&root);
                lock().insert(root.clone(), (Instant::now(), inner.clone()));
                inner
            }
        };
        Ok(repositories(&root, &inner)?)
    }

    /// The folder of a repository inside the project, or the project itself.
    fn repository(&self, project_id: i64, repo: &str) -> Result<PathBuf> {
        let root = self.root(project_id)?;
        if repo.is_empty() {
            return Ok(root);
        }
        // Checks that it is inside the project, also after following links.
        tandra_workspace::resolve(&root, repo)?;
        Ok(root.join(repo))
    }

    /// The folder of the repository `repo` of a project, and `path` inside it.
    fn in_repository<'a>(
        &self,
        project_id: i64,
        repo: &str,
        path: &'a str,
    ) -> Result<(PathBuf, &'a str)> {
        let root = self.repository(project_id, repo)?;
        Ok((root, if repo.is_empty() { path } else { below(repo, path)? }))
    }

    pub fn root(&self, project_id: i64) -> Result<PathBuf> {
        let projects = self.store()?.list_projects()?;
        let project = projects.into_iter().find(|p| p.id == project_id);
        project
            .map(|p| p.path.into())
            .ok_or_else(|| tandra_core::Error::UnknownProject(format!("#{project_id}")).into())
    }
}

/// Whether the review of a task that is done waits for the user.
fn needs_user(task: &TaskWithHandoff) -> bool {
    use DispatchStatus::{Failed, Interrupted, Pending, Waiting};
    task.latest_dispatch.as_ref().is_some_and(|d| {
        d.kind == DispatchKind::Review
            && matches!(d.status, Pending | Waiting | Failed | Interrupted)
    })
}

fn below<'a>(repo: &str, path: &'a str) -> Result<&'a str> {
    let rest = path.strip_prefix(repo).and_then(|rest| rest.strip_prefix('/'));
    rest.ok_or_else(|| tandra_workspace::Error::Outside.into())
}

// `async` keeps slow disks and git away from the thread that draws the window.

#[tauri::command(async)]
pub fn projects(app: State<App>) -> Result<Vec<ProjectView>> {
    app.projects()
}

#[tauri::command(async)]
pub fn open_tasks(app: State<App>) -> Result<Vec<TaskWithHandoff>> {
    app.open_tasks()
}

/// Done tasks included.
#[tauri::command(async)]
pub fn project_tasks(app: State<App>, project_id: i64) -> Result<Vec<TaskWithHandoff>> {
    Ok(app.store()?.list_tasks_with_handoff(project_id, true)?)
}

#[tauri::command(async)]
pub fn recent_activity(app: State<App>) -> Result<Vec<Activity>> {
    Ok(app.store()?.activity(30)?)
}

/// One tool that cannot be read does not hide the others.
#[derive(Debug, Serialize)]
pub struct Conversations {
    tool: Tool,
    conversations: Vec<Conversation>,
    error: Option<String>,
}

#[tauri::command]
pub async fn project_conversations(
    handle: AppHandle,
    project_id: i64,
) -> Result<Vec<Conversations>> {
    in_background(move || {
        let app = handle.state::<App>();
        let root = app.root(project_id)?;
        let tools = [Tool::Claude, Tool::Codex, Tool::Antigravity];
        let read = |tool| match app.history.list(tool, &root) {
            Ok(conversations) => Conversations { tool, conversations, error: None },
            Err(e) => Conversations { tool, conversations: Vec::new(), error: Some(e) },
        };
        Ok(tools.map(read).into())
    })
    .await
}

/// Looks for `words` in what was said. `on_step` hears how many conversations
/// are done, of how many. `None` once a higher number than `run` has come.
#[tauri::command]
pub async fn search_conversations(
    handle: AppHandle,
    project_id: i64,
    words: String,
    run: u64,
    on_step: Channel<(usize, usize)>,
) -> Result<Option<Found>> {
    with_app(handle, move |app| {
        let root = app.root(project_id)?;
        app.search.fetch_max(run, Ordering::Relaxed);
        let go_on = || app.search.load(Ordering::Relaxed) == run;
        let step = |done, all| drop(on_step.send((done, all)));
        Ok(app.history.search(&root, &words, &go_on, &step))
    })
    .await
}

#[tauri::command]
pub fn stop_search(app: State<App>, run: u64) {
    app.search.fetch_max(run + 1, Ordering::Relaxed);
}

/// Codex and Antigravity delete it themselves, for good. Claude Code has no
/// command for one conversation, so its files go to the recycle bin.
#[tauri::command]
pub async fn delete_conversation(
    handle: AppHandle,
    project_id: i64,
    tool: Program,
    id: String,
) -> Result<()> {
    in_background(move || {
        let app = handle.state::<App>();
        let root = app.root(project_id)?;
        if tool != Program::Claude {
            return Ok(delete_with_tool(tool, &id, &root)?);
        }
        let files = app.history.claude_files(&root, &id);
        if files.is_empty() {
            return Err(tandra_workspace::Error::NotFound.into());
        }
        files.iter().try_for_each(|file| to_recycle_bin(file))
    })
    .await
}

/// Starts a conversation, or shows an earlier one and goes on with it.
#[tauri::command]
pub async fn chat_open(
    handle: AppHandle,
    project_id: i64,
    tool: Program,
    resume: Option<String>,
    fork: Option<Fork>,
    wishes: Vec<Wish>,
    events: Channel<Vec<ChatEvent>>,
) -> Result<u32> {
    in_background(move || {
        let app = handle.state::<App>();
        let root = app.root(project_id)?;
        let (history, helpers) = match &resume {
            Some(id) if tool == Program::Claude => {
                (app.history.claude_transcript(&root, id), app.history.claude_subagents(&root, id))
            }
            _ => Default::default(),
        };
        let helpers = helpers.into_iter().map(|helper| PastHelper {
            id: helper.id,
            title: helper.description,
            tool: helper.tool,
            file: helper.transcript,
        });
        let emit = move |all| drop(events.send(all));
        Ok(app.chats.open(
            tool,
            &root,
            resume.as_deref(),
            fork,
            &history,
            helpers.collect(),
            wishes,
            emit,
        )?)
    })
    .await
}

#[tauri::command]
pub async fn chat_send(handle: AppHandle, id: u32, text: String, typed: bool) -> Result<()> {
    in_background(move || Ok(handle.state::<App>().chats.send(id, &text, typed)?)).await
}

#[tauri::command(async)]
pub fn chat_steer(app: State<App>, id: u32, text: String) -> Result<()> {
    Ok(app.chats.steer(id, &text)?)
}

#[tauri::command(async)]
pub fn chat_goal(app: State<App>, id: u32, action: GoalAction) -> Result<()> {
    Ok(app.chats.goal(id, action)?)
}

/// Starts the tool before the first message, so that it can say what there is
/// to choose.
#[tauri::command]
pub async fn chat_prepare(handle: AppHandle, id: u32) -> Result<()> {
    in_background(move || Ok(handle.state::<App>().chats.prepare(id)?)).await
}

#[tauri::command(async)]
pub fn chat_set(app: State<App>, id: u32, setting: String, value: String) -> Result<()> {
    Ok(app.chats.set(id, &setting, &value)?)
}

/// What the user wants beside the conversation. May have to start the tool first.
#[tauri::command]
pub async fn chat_act(handle: AppHandle, id: u32, act: Act) -> Result<()> {
    in_background(move || Ok(handle.state::<App>().chats.act(id, &act)?)).await
}

#[tauri::command(async)]
pub fn chat_answer(app: State<App>, id: u32, ask: String, answer: Answer) -> Result<()> {
    Ok(app.chats.answer(id, &ask, &answer)?)
}

/// Asks for what a helper has done, which comes with the other events.
#[tauri::command]
pub async fn chat_look(handle: AppHandle, id: u32, helper: String) -> Result<()> {
    with_app(handle, move |app| Ok(app.chats.look(id, &helper)?)).await
}

#[tauri::command(async)]
pub fn chat_stop(app: State<App>, id: u32, helper: String) -> Result<()> {
    Ok(app.chats.stop(id, &helper)?)
}

#[tauri::command(async)]
pub fn chat_interrupt(app: State<App>, id: u32) -> Result<()> {
    Ok(app.chats.interrupt(id)?)
}

#[tauri::command(async)]
pub fn chat_close(app: State<App>, id: u32) {
    app.chats.close(id);
}

pub fn to_recycle_bin(path: &Path) -> Result<()> {
    #[allow(unused_mut)]
    let mut bin = trash::TrashContext::default();
    // The other way asks for permission to control the Finder.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        bin.set_delete_method(DeleteMethod::NsFileManager);
    }
    bin.delete(path).map_err(|e| CommandError { code: "delete", detail: e.to_string() })
}

/// For work that can take many seconds. The other commands share a few
/// threads, and would have to wait for it.
pub async fn in_background<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let done = tauri::async_runtime::spawn_blocking(work).await;
    done.unwrap_or_else(|e| Err(CommandError { code: "io", detail: e.to_string() }))
}

/// For what runs git or reads many files, which can take long in a big project.
async fn with_app<T: Send + 'static>(
    handle: AppHandle,
    work: impl FnOnce(&App) -> Result<T> + Send + 'static,
) -> Result<T> {
    in_background(move || work(&handle.state::<App>())).await
}

/// A folder of our own for temporary things.
pub fn cache(handle: &AppHandle, name: &str, code: &'static str) -> Result<PathBuf> {
    let failed = |e: String| CommandError { code, detail: e };
    let folder = handle.path().app_cache_dir().map_err(|e| failed(e.to_string()))?.join(name);
    std::fs::create_dir_all(&folder).map_err(|e| failed(e.to_string()))?;
    Ok(folder)
}

/// Whether the user is signed in to a tool.
#[tauri::command]
pub async fn account(handle: AppHandle, program: Program) -> Result<Account> {
    let folder = cache(&handle, "usage", "io")?;
    in_background(move || Ok(ask_account(program, &folder))).await
}

/// Whether pull requests can be read, and as whom.
#[tauri::command]
pub async fn github_account(handle: AppHandle) -> Result<GitHubAccount> {
    let folder = cache(&handle, "usage", "io")?;
    in_background(move || Ok(tandra_workspace::github_account(&folder))).await
}

/// Where sounds come out now. Nothing if the system does not tell.
#[tauri::command(async)]
pub fn audio_output() -> Result<Option<crate::audio::AudioOutput>> {
    crate::audio::output().map_err(|detail| CommandError { code: "audio", detail })
}

/// Shows a message of the system, and lets the window ask for attention until
/// it gets the focus. A click brings the window to the front, and `clicked`
/// tells the page. Only Windows reports clicks.
#[tauri::command(async)]
pub fn notify(
    window: WebviewWindow,
    title: String,
    body: String,
    clicked: Channel<()>,
) -> Result<()> {
    let _ = window.request_user_attention(Some(UserAttentionType::Informational));
    let failed = |detail: String| CommandError { code: "notify", detail };
    #[cfg(windows)]
    {
        let id = window.config().identifier.clone();
        let folder = window.path().app_local_data_dir().map_err(|e| failed(e.to_string()))?;
        let front = move || {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            let _ = clicked.send(());
        };
        crate::toast::show(&id, &folder, &title, &body, front).map_err(failed)
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        drop(clicked);
        let message = window.notification().builder().title(title).body(body);
        message.show().map_err(|e| failed(e.to_string()))
    }
}

/// Keeps a picture from the clipboard, so that an agent can read it. Gives its
/// path. Those of the last weeks stay, because conversations name them.
#[tauri::command]
pub async fn keep_picture(handle: AppHandle, request: Request<'_>) -> Result<String> {
    const KEEP: Duration = Duration::from_secs(60 * 60 * 24 * 60);
    let picture = png(request.body())?.to_vec();
    let folder = cache(&handle, "attachments", "picture")?;
    in_background(move || {
        for old in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let age = old.metadata().and_then(|meta| meta.modified()).map(|at| at.elapsed());
            if matches!(age, Ok(Ok(age)) if age > KEEP) {
                let _ = std::fs::remove_file(old.path());
            }
        }
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
        let file = folder.join(format!("picture-{}.png", now.as_millis()));
        let failed = |e: std::io::Error| CommandError { code: "picture", detail: e.to_string() };
        std::fs::write(&file, picture).map_err(failed)?;
        Ok(file.to_string_lossy().into_owned())
    })
    .await
}

/// How much of a subscription is used.
#[tauri::command]
pub async fn subscription_usage(handle: AppHandle, program: Program) -> Result<Vec<Limit>> {
    let folder = cache(&handle, "usage", "usage")?;
    in_background(move || Ok(usage(program, &folder)?)).await
}

/// How long tasks were in progress. `now` is the time of the window.
#[tauri::command(async)]
pub fn work(app: State<App>, now: String) -> Result<Vec<Work>> {
    Ok(app.store()?.work(&now)?)
}

#[tauri::command]
pub async fn agents(handle: AppHandle) -> Result<Vec<Session>> {
    in_background(move || handle.state::<App>().agents()).await
}

/// The first time can take a while, because there may be many records.
#[tauri::command]
pub async fn tokens(handle: AppHandle) -> Result<Bill> {
    let ledger = tandra_core::default_data_dir()?.join("tokens.db");
    in_background(move || handle.state::<App>().tokens(&ledger)).await
}

/// The user chooses the place, so the window cannot write where it wants. False
/// if they cancel.
#[tauri::command]
pub async fn save_picture(window: WebviewWindow, request: Request<'_>) -> Result<bool> {
    let picture = png(request.body())?.to_vec();
    let name = request.headers().get("name").and_then(|name| name.to_str().ok());
    let name = format!("{}.png", name.unwrap_or("tandra"));
    in_background(move || {
        let ask = window.dialog().file().set_parent(&window);
        let place = ask.set_file_name(name).add_filter("PNG", &["png"]).blocking_save_file();
        let Some(place) = place else { return Ok(false) };
        let failed = |e: String| CommandError { code: "picture", detail: e };
        let place = place.into_path().map_err(|e| failed(e.to_string()))?;
        std::fs::write(place, picture).map_err(|e| failed(e.to_string()))?;
        Ok(true)
    })
    .await
}

fn png(body: &InvokeBody) -> Result<&[u8]> {
    match body {
        InvokeBody::Raw(bytes) if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Ok(bytes),
        _ => Err(CommandError { code: "picture", detail: "not a PNG".into() }),
    }
}

#[tauri::command(async)]
pub fn add_project(app: State<App>, path: String) -> Result<ProjectView> {
    app.add_project(&path)
}

/// Where to chat without a project. It is made when it is first needed.
#[tauri::command(async)]
pub fn general_project(app: State<App>) -> Result<ProjectView> {
    let folder = default_data_dir()?.join("chats");
    std::fs::create_dir_all(&folder).map_err(tandra_core::Error::from)?;
    let path = folder.to_string_lossy();
    let known = app.projects()?.into_iter().find(|project| project.general);
    match known {
        Some(project) => Ok(project),
        None => Ok(app.store()?.add_project("Tandra", &path)?.into()),
    }
}

#[tauri::command(async)]
pub fn input_method() -> Option<crate::ime::InputMethod> {
    crate::ime::input_method()
}

#[tauri::command(async)]
pub fn tool_schedules() -> Vec<ToolSchedule> {
    tandra_workspace::tool_schedules()
}

/// Makes a folder for a new project. If git is not there, it goes on without.
#[tauri::command(async)]
pub fn create_project(
    app: State<App>,
    parent: PathBuf,
    name: String,
    purpose: String,
    git: bool,
) -> Result<ProjectView> {
    let folder = create_folder(&parent, &name, &purpose)?;
    if git && let Err(e) = git_init(&folder) {
        eprintln!("no repository for the new project: {e}");
    }
    app.add_project(&folder.to_string_lossy())
}

#[tauri::command(async)]
pub fn rename_project(app: State<App>, project_id: i64, name: String) -> Result<()> {
    Ok(app.store()?.rename_project(project_id, &name)?)
}

/// Its folder stays.
#[tauri::command(async)]
pub fn remove_project(app: State<App>, project_id: i64) -> Result<()> {
    app.store()?.remove_project(project_id)?;
    // The project is gone, whatever happens to its picture.
    let _ = icon_folder().map(|folder| forget_icon(&folder, project_id));
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct ProjectIcon {
    /// With the whole picture in it.
    url: String,
    /// The user has chosen it.
    own: bool,
}

fn icon_folder() -> Result<PathBuf> {
    Ok(default_data_dir()?.join("icons"))
}

fn icon_of(app: &App, project_id: i64) -> Result<Option<ProjectIcon>> {
    if let Some(url) = own_icon(&icon_folder()?, project_id) {
        return Ok(Some(ProjectIcon { url, own: true }));
    }
    let found = find_icon(&app.root(project_id)?);
    Ok(found.map(|url| ProjectIcon { url, own: false }))
}

#[tauri::command]
pub async fn project_icon(handle: AppHandle, project_id: i64) -> Result<Option<ProjectIcon>> {
    with_app(handle, move |app| icon_of(app, project_id)).await
}

/// Without a path, the one of the project itself counts again.
#[tauri::command(async)]
pub fn set_project_icon(
    app: State<App>,
    project_id: i64,
    path: Option<PathBuf>,
) -> Result<Option<ProjectIcon>> {
    app.root(project_id)?;
    match path {
        Some(path) => keep_icon(&icon_folder()?, project_id, &path)?,
        None => forget_icon(&icon_folder()?, project_id)?,
    }
    icon_of(&app, project_id)
}

/// Lets an AI draw icons, which uses some of the subscription. A project that
/// is there already says itself what it is for.
#[tauri::command]
pub async fn design_icons(
    handle: AppHandle,
    program: Program,
    project_id: Option<i64>,
    name: String,
    purpose: String,
    style: String,
) -> Result<Vec<String>> {
    let folder = cache(&handle, "icons", "design")?;
    in_background(move || {
        let purpose = match project_id {
            Some(id) => read_me(&handle.state::<App>().root(id)?),
            None => purpose,
        };
        Ok(draw_icons(program, &folder, &Brief { name, purpose, style })?)
    })
    .await
}

/// Empty if there is none.
fn read_me(root: &Path) -> String {
    match preview(root, "README.md") {
        Ok(Preview::Text { text, .. }) => text,
        _ => String::new(),
    }
}

#[tauri::command(async)]
pub fn keep_drawing(app: State<App>, project_id: i64, svg: String) -> Result<Option<ProjectIcon>> {
    app.root(project_id)?;
    keep_svg(&icon_folder()?, project_id, &svg)?;
    icon_of(&app, project_id)
}

/// Gives its number.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn create_task(
    app: State<App>,
    project_id: i64,
    title: String,
    description: String,
    assignee: Option<Agent>,
    parent_id: Option<i64>,
    after: Vec<i64>,
    checklist: Vec<String>,
) -> Result<i64> {
    let new = NewTask { title, description, assignee, parent_id, after, checklist };
    Ok(app.store()?.create(project_id, new)?.id)
}

#[tauri::command(async)]
pub fn task_history(app: State<App>, project_id: i64, task_id: i64) -> Result<TaskHistory> {
    Ok(app.store()?.task_history(project_id, task_id)?)
}

#[tauri::command(async)]
pub fn decisions(app: State<App>, project_id: i64) -> Result<Vec<Decision>> {
    Ok(app.store()?.decisions(project_id)?)
}

/// What the user or the agents have written down about the project.
#[tauri::command(async)]
pub fn notes(app: State<App>, project_id: i64) -> Result<Vec<Note>> {
    Ok(app.store()?.notes(project_id)?)
}

/// Without a number it is a new one.
#[tauri::command(async)]
pub fn save_note(
    app: State<App>,
    project_id: i64,
    id: Option<i64>,
    title: String,
    content: String,
) -> Result<()> {
    app.store()?.save_note(project_id, NewNote { id, title, content, from: None, seen: None })?;
    Ok(())
}

#[tauri::command(async)]
pub fn delete_note(app: State<App>, project_id: i64, id: i64) -> Result<()> {
    Ok(app.store()?.delete_note(project_id, id)?)
}

/// Pauses the task, or lets it go on if there is no reason.
#[tauri::command(async)]
pub fn pause_task(
    app: State<App>,
    project_id: i64,
    task_id: i64,
    reason: Option<String>,
) -> Result<()> {
    let store = app.store()?;
    match reason {
        Some(reason) => store.pause_task(project_id, task_id, &reason, true)?,
        None => store.resume_task(project_id, task_id, true)?,
    };
    Ok(())
}

#[tauri::command(async)]
pub fn check_item(
    app: State<App>,
    project_id: i64,
    task_id: i64,
    item: i64,
    done: bool,
) -> Result<()> {
    app.store()?.check_items(project_id, task_id, &[item], done)?;
    Ok(())
}

/// What is left out stays as it is. The user may start a paused task.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn update_task(
    app: State<App>,
    project_id: i64,
    task_id: i64,
    title: Option<String>,
    description: Option<String>,
    status: Option<Status>,
    assignee: Option<Agent>,
    unassign: Option<bool>,
    checklist: Option<Vec<String>>,
    checklist_before: Option<Vec<String>>,
    parent_id: Option<i64>,
    after: Option<Vec<i64>>,
) -> Result<()> {
    let unassign = unassign.unwrap_or_default();
    let resume = matches!(status, Some(Status::InProgress | Status::Done));
    let patch = TaskPatch {
        title,
        description,
        status,
        assignee,
        unassign,
        checklist,
        checklist_before,
        parent_id,
        after,
        resume,
    };
    app.store()?.update_task(project_id, task_id, patch)?;
    Ok(())
}

#[tauri::command(async)]
pub fn delete_task(app: State<App>, project_id: i64, task_id: i64) -> Result<()> {
    Ok(app.store()?.delete_task(project_id, task_id)?)
}

#[tauri::command(async)]
pub fn project_dir(app: State<App>, project_id: i64, path: String) -> Result<Vec<Entry>> {
    Ok(list_dir(&app.root(project_id)?, &path)?)
}

#[tauri::command(async)]
pub fn project_file(app: State<App>, project_id: i64, path: String) -> Result<Preview> {
    Ok(preview(&app.root(project_id)?, &path)?)
}

/// The files that an agent can mean with `path`, which is not always the whole
/// path. `used` are those that it has read or changed.
#[tauri::command]
pub async fn project_find(
    handle: AppHandle,
    project_id: i64,
    path: String,
    used: Vec<String>,
    tool: Program,
    conversation: Option<String>,
) -> Result<Vec<String>> {
    with_app(handle, move |app| {
        let root = app.root(project_id)?;
        // Only Claude Code writes down where it is.
        let folders = || match conversation {
            Some(id) if tool == Program::Claude => app.history.claude_folders(&root, &id),
            _ => Vec::new(),
        };
        Ok(find_named(&root, &path, &used, folders)?)
    })
    .await
}

#[tauri::command]
pub async fn project_changes(handle: AppHandle, project_id: i64) -> Result<Vec<Repository>> {
    with_app(handle, move |app| app.repositories(project_id)).await
}

/// A picture as it was before it was changed.
#[tauri::command]
pub async fn project_old_picture(
    handle: AppHandle,
    project_id: i64,
    repo: String,
    path: String,
) -> Result<Option<Preview>> {
    with_app(handle, move |app| {
        let (root, path) = app.in_repository(project_id, &repo, &path)?;
        Ok(old_picture(&root, path)?)
    })
    .await
}

#[tauri::command]
pub async fn project_files(handle: AppHandle, project_id: i64) -> Result<Vec<String>> {
    with_app(handle, move |app| Ok(list_files(&app.root(project_id)?)?)).await
}

#[tauri::command(async)]
pub fn save_file(
    app: State<App>,
    project_id: i64,
    path: String,
    text: String,
    before: String,
) -> Result<()> {
    Ok(write_file(&app.root(project_id)?, &path, &text, &before)?)
}

/// Pictures that agents have made may be anywhere.
#[tauri::command(async)]
pub fn picture(path: PathBuf) -> Result<Preview> {
    Ok(read_picture(&path)?)
}

#[tauri::command(async)]
pub fn open_outside(path: PathBuf) -> Result<()> {
    Ok(open_file(&path)?)
}

#[tauri::command(async)]
pub fn openers() -> Vec<Opener> {
    find_openers()
}

#[tauri::command(async)]
pub fn project_open_in(
    app: State<App>,
    project_id: i64,
    opener: Opener,
    path: String,
) -> Result<()> {
    Ok(open_in(opener, &app.root(project_id)?, &path)?)
}

#[tauri::command]
pub async fn project_pulls(handle: AppHandle, project_id: i64) -> Result<Option<Pulls>> {
    with_app(handle, move |app| Ok(open_pulls(&app.root(project_id)?)?)).await
}

#[tauri::command]
pub async fn project_diff(
    handle: AppHandle,
    project_id: i64,
    repo: String,
    path: String,
    old_path: Option<String>,
) -> Result<Diff> {
    with_app(handle, move |app| {
        let (root, path) = app.in_repository(project_id, &repo, &path)?;
        let old_path = match &old_path {
            Some(old) if !repo.is_empty() => Some(below(&repo, old)?),
            old => old.as_deref(),
        };
        Ok(git_diff(&root, path, old_path)?)
    })
    .await
}

/// The commits of a repository in the project, or `None` if they are still those
/// that `known` stands for.
#[tauri::command]
pub async fn project_history(
    handle: AppHandle,
    project_id: i64,
    repo: String,
    all: bool,
    limit: usize,
    known: Option<String>,
) -> Result<Option<CommitLog>> {
    with_app(handle, move |app| {
        Ok(git_history(&app.repository(project_id, &repo)?, all, limit, known.as_deref())?)
    })
    .await
}

#[tauri::command]
pub async fn project_commit(
    handle: AppHandle,
    project_id: i64,
    repo: String,
    hash: String,
) -> Result<CommitDetails> {
    with_app(handle, move |app| Ok(git_commit(&app.repository(project_id, &repo)?, &hash)?)).await
}

/// Unlike in `project_diff`, the paths start at the repository.
#[tauri::command]
pub async fn project_commit_diff(
    handle: AppHandle,
    project_id: i64,
    repo: String,
    hash: String,
    path: String,
    old_path: Option<String>,
) -> Result<Diff> {
    with_app(handle, move |app| {
        let root = app.repository(project_id, &repo)?;
        Ok(commit_diff(&root, &hash, &path, old_path.as_deref())?)
    })
    .await
}

#[tauri::command]
pub async fn project_commit_picture(
    handle: AppHandle,
    project_id: i64,
    repo: String,
    hash: String,
    path: String,
    before: bool,
) -> Result<Option<Preview>> {
    with_app(handle, move |app| {
        Ok(commit_picture(&app.repository(project_id, &repo)?, &hash, &path, before)?)
    })
    .await
}

#[tauri::command(async)]
pub fn project_in_vscode(app: State<App>, project_id: i64, path: String) -> Result<()> {
    Ok(open_in_vscode(&app.root(project_id)?, &path)?)
}

#[tauri::command(async)]
pub fn project_reveal(app: State<App>, project_id: i64, path: String) -> Result<()> {
    Ok(show_in_file_manager(&app.root(project_id)?, &path)?)
}

/// `events` carries the output as raw bytes, and at the end `{ "exit": code }`.
/// One channel for both keeps them in order.
#[tauri::command(async)]
pub fn terminal_open(
    app: State<App>,
    project_id: i64,
    program: Program,
    resume: Option<String>,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let root = app.root(project_id)?;
    let size = (cols, rows);
    Ok(app.terminals.open(&root, program, resume.as_deref(), size, pass_on(events))?)
}

/// The sessions of Claude in the cloud, for one repository of the project.
#[tauri::command(async)]
pub fn terminal_cloud(
    app: State<App>,
    project_id: i64,
    repo: String,
    job: CloudJob,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let root = app.repository(project_id, &repo)?;
    Ok(app.terminals.open_cloud(&root, &job, (cols, rows), pass_on(events))?)
}

/// Lets the user sign in to a tool or out of it, in the terminal of that tool.
#[tauri::command(async)]
pub fn terminal_account(
    handle: AppHandle,
    app: State<App>,
    program: Program,
    sign_in: bool,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let folder = cache(&handle, "usage", "terminal")?;
    Ok(app.terminals.open_account(&folder, program, sign_in, (cols, rows), pass_on(events))?)
}

#[tauri::command(async)]
pub fn terminal_github(
    handle: AppHandle,
    app: State<App>,
    sign_in: bool,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Result<u32> {
    let folder = cache(&handle, "usage", "terminal")?;
    Ok(app.terminals.open_github(&folder, sign_in, (cols, rows), pass_on(events))?)
}

fn pass_on(events: Channel<InvokeResponseBody>) -> impl Fn(TerminalEvent) + Send + 'static {
    move |event| {
        // Sending fails only when the window is gone.
        let _ = events.send(match event {
            TerminalEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
            TerminalEvent::Exit(code) => {
                InvokeResponseBody::Json(serde_json::json!({ "exit": code }).to_string())
            }
        });
    }
}

// These return at once, and running them in order keeps the keys in order.

#[tauri::command]
pub fn terminal_write(app: State<App>, id: u32, data: String) -> Result<()> {
    Ok(app.terminals.write(id, data.as_bytes())?)
}

#[tauri::command]
pub fn terminal_resize(app: State<App>, id: u32, cols: u16, rows: u16) -> Result<()> {
    Ok(app.terminals.resize(id, cols, rows)?)
}

/// Whether something would be lost if it were closed now.
#[tauri::command(async)]
pub fn terminal_busy(app: State<App>, id: u32) -> bool {
    app.terminals.is_busy(id)
}

/// How many terminals of the window are busy.
#[tauri::command(async)]
pub fn terminals_busy(app: State<App>) -> usize {
    app.terminals.busy()
}

#[tauri::command]
pub fn terminal_close(app: State<App>, id: u32) {
    app.terminals.close(id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(dir: &tempfile::TempDir) -> App {
        App::new(Store::open(&dir.path().join("data")))
    }

    #[test]
    fn one_failure_does_not_hide_the_sessions_of_claude() {
        let one = r#"[{"sessionId": "a", "cwd": "/web", "status": "waiting", "startedAt": 1}]"#;
        let failure = || Err(tandra_workspace::Error::Usage("too slow".into()));
        let mut agents = Agents::default();
        let usual = agents.hear(Ok(serde_json::from_str(one).unwrap()));
        assert!(agents.hear(failure()) < usual);
        assert_eq!(agents.claude.len(), 1);
        agents.answered = Instant::now().checked_sub(Duration::from_secs(61));
        agents.hear(failure());
        assert!(agents.claude.is_empty());
    }

    #[test]
    fn projects_report_missing_folders() {
        let dir = tempfile::tempdir().unwrap();
        let (here, gone) = (dir.path().join("here"), dir.path().join("gone"));
        std::fs::create_dir(&here).unwrap();
        std::fs::create_dir(&gone).unwrap();
        let app = app(&dir);
        assert_eq!(app.add_project(here.to_str().unwrap()).unwrap().name, "here");
        app.add_project(gone.to_str().unwrap()).unwrap();
        std::fs::remove_dir(&gone).unwrap();
        let list = app.projects().unwrap();
        let found: Vec<_> = list.iter().map(|p| (p.name.as_str(), p.exists)).collect();
        assert_eq!(found, [("here", true), ("gone", false)]);
    }

    #[test]
    fn unknown_project_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(app(&dir).root(7).unwrap_err().code, "unknown_project");
    }

    #[test]
    fn adding_a_project_twice_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        app.add_project(dir.path().to_str().unwrap()).unwrap();
        let again = app.add_project(dir.path().to_str().unwrap());
        assert_eq!(again.unwrap_err().code, "duplicate_project");
    }

    #[test]
    fn open_tasks_come_from_every_project() {
        use tandra_core::{Status, TaskPatch};
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        for name in ["one", "two"] {
            let path = dir.path().join(name);
            let id = app.add_project(path.to_str().unwrap()).unwrap().id;
            let store = app.store().unwrap();
            store.create_task(id, name, "", None).unwrap();
            let done = store.create_task(id, "done", "", None).unwrap();
            let patch = TaskPatch { status: Some(Status::Done), ..Default::default() };
            store.update_task(id, done.id, patch).unwrap();
        }
        let titles: Vec<_> = app.open_tasks().unwrap().into_iter().map(|t| t.task.title).collect();
        assert_eq!(titles, ["one", "two"]);
    }

    #[test]
    fn a_done_task_is_there_while_its_review_needs_the_user() {
        use tandra_core::{NewDispatch, Progress, Status, TaskPatch};
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        let project = app.add_project(dir.path().to_str().unwrap()).unwrap().id;
        let titles = || app.open_tasks().unwrap().len();
        let store = || app.store().unwrap();
        let task = store().create_task(project, "x", "", None).unwrap().id;
        let (from, to) = (Agent::ClaudeCode, Agent::Codex);
        let new = NewDispatch { task_id: task, from, to, depends_on: Vec::new() };
        let work = store().dispatch_task(project, new).unwrap();
        store().allow_dispatch(project, work.id).unwrap();
        let run = store().claim_dispatch("a").unwrap().unwrap().dispatch;
        let done = TaskPatch { status: Some(Status::Done), ..Default::default() };
        store().update_task(project, task, done).unwrap();
        store().report_dispatch(run.id, "a", run.attempts, Progress::Rested).unwrap();
        assert_eq!(titles(), 0);
        let review = store().claim_dispatch("a").unwrap().unwrap().dispatch;
        let failed = Progress::Failed { reason: "stopped".into() };
        store().report_dispatch(review.id, "a", review.attempts, failed).unwrap();
        assert_eq!(titles(), 1);
    }

    #[test]
    fn a_path_in_a_repository_starts_there() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        std::fs::create_dir_all(dir.path().join("p/apps/web")).unwrap();
        let id = app.add_project(dir.path().join("p").to_str().unwrap()).unwrap().id;
        let (root, path) = app.in_repository(id, "apps/web", "apps/web/src/a.ts").unwrap();
        assert!(root.ends_with("apps/web"));
        assert_eq!(path, "src/a.ts");
        assert_eq!(app.in_repository(id, "", "a.ts").unwrap().1, "a.ts");
        for (repo, path) in [("apps/web", "apps/website/a.ts"), ("../p", "../p/a.ts")] {
            assert_eq!(app.in_repository(id, repo, path).unwrap_err().code, "outside");
        }
    }

    #[test]
    fn a_broken_store_is_reported_by_every_command() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("data"), "a file, not a folder").unwrap();
        assert_eq!(app(&dir).projects().unwrap_err().code, "store");
    }

    #[test]
    fn errors_serialize_with_code_and_detail() {
        let error = CommandError::from(tandra_workspace::Error::Git("bad".into()));
        let json = serde_json::to_value(error).unwrap();
        assert_eq!(json, serde_json::json!({ "code": "git", "detail": "git: bad" }));
    }

    #[test]
    fn only_a_png_is_saved_as_a_picture() {
        assert!(png(&InvokeBody::Raw(b"\x89PNG\r\n\x1a\nrest".to_vec())).is_ok());
        assert_eq!(png(&InvokeBody::Raw(b"MZ".to_vec())).unwrap_err().code, "picture");
        assert_eq!(png(&InvokeBody::default()).unwrap_err().code, "picture");
    }
}
