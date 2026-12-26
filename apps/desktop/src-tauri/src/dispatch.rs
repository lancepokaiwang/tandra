//! What the window may ask about dispatches, and the heartbeat of the ones that
//! it runs.

use std::sync::PoisonError;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tandra_core::{Claimed, Dispatch, DispatchLink, Progress};
use tauri::{AppHandle, Manager, State};

use crate::commands::{App, Result};

/// How often the runner shows that it is still there.
const BEAT: Duration = Duration::from_secs(10);
/// A run whose runner was silent for this long is over.
const STALE_SECONDS: i64 = 60;

/// A name that no other window has, not even a later one of the same process id.
pub fn runner_name() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let started = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{count}", std::process::id(), started.as_nanos())
}

/// Keeps beating for as long as the process lives.
pub fn start_heartbeat(app: AppHandle) {
    thread::spawn(move || {
        loop {
            app.state::<App>().heartbeat();
            thread::sleep(BEAT);
        }
    });
}

impl App {
    /// `held` names the dispatches whose chats the page has. Any other run of
    /// this window is lost, and would occupy its agent for as long as we beat.
    fn claim(&self, held: &[i64]) -> Result<Option<Claimed>> {
        let store = self.store()?;
        store.interrupt_runner(&self.runner, held)?;
        Ok(store.claim_dispatch(&self.runner)?)
    }

    fn heartbeat(&self) {
        self.beat_and_sweep(STALE_SECONDS);
    }

    fn beat_and_sweep(&self, stale_seconds: i64) {
        // A failure only skips this turn: the next one tries again.
        let Ok(store) = self.store() else { return };
        // The beat comes first, or a computer that wakes up from sleep would
        // interrupt its own runs.
        if store.beat(&self.runner).is_err() {
            return;
        }
        let mut last = self.last_beat.lock().unwrap_or_else(PoisonError::into_inner);
        let silent = last.replace(SystemTime::now()).and_then(|at| at.elapsed().ok());
        // After a sleep, the other windows are as late as this one was. They
        // have until the next round to show that they are still there.
        if silent.is_some_and(|time| time.as_secs_f64() > stale_seconds as f64) {
            return;
        }
        let _ = store.interrupt_stale(stale_seconds);
    }

    /// Ends the runs of this window, whose chats are about to be lost.
    pub fn interrupt_dispatches(&self) {
        // If this fails, they end when their beats are missed.
        if let Ok(store) = self.store() {
            let _ = store.interrupt_runner(&self.runner, &[]);
        }
    }
}

#[tauri::command(async)]
pub fn dispatch_claim(app: State<App>, held: Vec<i64>) -> Result<Option<Claimed>> {
    app.claim(&held)
}

/// `attempt` is the `attempts` of the claim.
#[tauri::command(async)]
pub fn dispatch_report(
    app: State<App>,
    id: i64,
    attempt: i64,
    progress: Progress,
) -> Result<Option<Dispatch>> {
    Ok(app.store()?.report_dispatch(id, &app.runner, attempt, progress)?)
}

/// `attempt` is 0 for the conversation that has dispatched the work.
#[tauri::command(async)]
pub fn dispatch_link(
    app: State<App>,
    project_id: i64,
    id: i64,
    attempt: i64,
    conversation: String,
) -> Result<()> {
    Ok(app.store()?.link_dispatch(project_id, id, attempt, &conversation)?)
}

#[tauri::command(async)]
pub fn dispatch_links(app: State<App>, project_id: i64) -> Result<Vec<DispatchLink>> {
    Ok(app.store()?.dispatch_links(project_id)?)
}

#[tauri::command(async)]
pub fn dispatch_allow(app: State<App>, project_id: i64, id: i64) -> Result<Dispatch> {
    Ok(app.store()?.allow_dispatch(project_id, id)?)
}

#[tauri::command(async)]
pub fn dispatch_cancel(app: State<App>, project_id: i64, id: i64) -> Result<Dispatch> {
    Ok(app.store()?.cancel_dispatch(project_id, id)?)
}

#[tauri::command(async)]
pub fn dispatch_retry(app: State<App>, project_id: i64, id: i64) -> Result<Dispatch> {
    Ok(app.store()?.retry_dispatch(project_id, id)?)
}

#[tauri::command(async)]
pub fn dispatch_accept(app: State<App>, project_id: i64, id: i64) -> Result<Dispatch> {
    Ok(app.store()?.accept_dispatch(project_id, id)?)
}

#[tauri::command(async)]
pub fn set_auto_dispatch(app: State<App>, project_id: i64, on: bool) -> Result<()> {
    Ok(app.store()?.set_auto_dispatch(project_id, on)?)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tandra_core::{Agent, DispatchStatus, NewDispatch, Store};

    use crate::commands::App;

    fn app(dir: &tempfile::TempDir) -> App {
        App::new(Store::open(&dir.path().join("data")))
    }

    /// Lets the runner of `app` claim a new dispatch, and returns its project.
    fn claim(app: &App) -> i64 {
        claim_as(app, &app.runner, Agent::Codex)
    }

    /// The same for any runner, in a project of its own for each agent.
    fn claim_as(app: &App, runner: &str, to: Agent) -> i64 {
        let store = app.store().unwrap();
        let path = format!("/w/{to:?}");
        let project_id = store.add_project("p", &path).unwrap().id;
        let new = NewDispatch {
            task_id: store.create_task(project_id, "t", "", None).unwrap().id,
            from: Agent::ClaudeCode,
            to,
            depends_on: Vec::new(),
        };
        let id = store.dispatch_task(project_id, new).unwrap().id;
        store.allow_dispatch(project_id, id).unwrap();
        store.claim_dispatch(runner).unwrap().unwrap();
        project_id
    }

    fn status(app: &App, project_id: i64) -> DispatchStatus {
        let tasks = app.store().unwrap().list_tasks_with_handoff(project_id, true).unwrap();
        tasks[0].latest_dispatch.as_ref().unwrap().status
    }

    #[test]
    fn reload_interrupts_own_runs() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        let project_id = claim(&app);
        app.close_all();
        assert_eq!(status(&app, project_id), DispatchStatus::Interrupted);
    }

    #[test]
    fn a_claim_that_nobody_holds_ends_at_the_next_one() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        let project_id = claim(&app);
        let id = {
            let store = app.store().unwrap();
            let tasks = store.list_tasks_with_handoff(project_id, true).unwrap();
            tasks[0].latest_dispatch.as_ref().unwrap().id
        };
        assert_eq!(app.claim(&[id]).unwrap(), None);
        assert_eq!(status(&app, project_id), DispatchStatus::Running);
        assert_eq!(app.claim(&[]).unwrap(), None);
        assert_eq!(status(&app, project_id), DispatchStatus::Interrupted);
    }

    #[test]
    fn runner_names_differ() {
        let dir = tempfile::tempdir().unwrap();
        assert_ne!(app(&dir).runner, app(&dir).runner);
    }

    #[test]
    fn heartbeat_keeps_own_runs_and_ends_stale_ones() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        let own = claim(&app);
        let other = claim_as(&app, "another", Agent::Antigravity);
        // Both runs get older than the limit.
        std::thread::sleep(Duration::from_millis(1200));
        app.beat_and_sweep(1);
        assert_eq!(status(&app, own), DispatchStatus::Running);
        assert_eq!(status(&app, other), DispatchStatus::Interrupted);
    }

    #[test]
    fn a_window_that_was_silent_itself_ends_no_other_runs_at_first() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(&dir);
        app.beat_and_sweep(1);
        let own = claim(&app);
        let healthy = claim_as(&app, "healthy", Agent::Antigravity);
        let gone = claim_as(&app, "gone", Agent::ClaudeCode);
        // The computer sleeps, and this window is the first to go on.
        std::thread::sleep(Duration::from_millis(1200));
        app.beat_and_sweep(1);
        for project_id in [own, healthy, gone] {
            assert_eq!(status(&app, project_id), DispatchStatus::Running);
        }

        // By the next round, the other windows that go on have shown it.
        app.store().unwrap().beat("healthy").unwrap();
        app.beat_and_sweep(1);
        assert_eq!(status(&app, own), DispatchStatus::Running);
        assert_eq!(status(&app, healthy), DispatchStatus::Running);
        assert_eq!(status(&app, gone), DispatchStatus::Interrupted);
    }

    #[test]
    fn a_store_that_cannot_be_opened_does_no_harm() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("file");
        std::fs::write(&file, "").unwrap();
        let app = App::new(Store::open(&file));
        assert!(app.store().is_err());
        app.heartbeat();
        app.close_all();
    }
}
