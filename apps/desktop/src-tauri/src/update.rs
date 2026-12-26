//! Updates from the releases on GitHub. A new version is downloaded in the
//! background and installed when the user asks for it or closes the window.

use std::fs::{self, File};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::watch;

use crate::bundled;
use crate::commands::{App, CommandError};

type Result<T> = std::result::Result<T, CommandError>;

fn failed(e: impl ToString) -> CommandError {
    CommandError { code: "update", detail: e.to_string() }
}

/// What was downloaded and waits to be installed.
struct Pending<T> {
    checking: tauri::async_runtime::Mutex<()>,
    ready: Mutex<Option<T>>,
    /// Whether closing the window installs it. The page says so once it has
    /// read the settings.
    auto: watch::Sender<bool>,
}

impl<T> Default for Pending<T> {
    fn default() -> Self {
        Self {
            checking: Default::default(),
            ready: Mutex::new(None),
            auto: watch::Sender::new(false),
        }
    }
}

impl<T> Pending<T> {
    fn ready(&self) -> MutexGuard<'_, Option<T>> {
        self.ready.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Calls `find` unless there is something already. A second check waits for
    /// the first one. Unless the user `asked` for it, a check stops when
    /// automatic updates are turned off. Answers whether it came to its end.
    async fn check<E>(
        &self,
        asked: bool,
        find: impl AsyncFnOnce() -> std::result::Result<Option<T>, E>,
    ) -> std::result::Result<bool, E> {
        let mut auto = self.auto.subscribe();
        let turned_off = async {
            // Only a change counts: the page may ask before it has said that
            // automatic updates are on.
            while !asked && auto.changed().await.is_ok() {
                if !*auto.borrow_and_update() {
                    return;
                }
            }
            std::future::pending().await
        };
        let work = async {
            let _checking = self.checking.lock().await;
            if self.ready().is_none() {
                let found = find().await?;
                *self.ready() = found;
            }
            Ok(true)
        };
        tokio::select! {
            biased;
            () = turned_off => Ok(false),
            done = work => done,
        }
    }

    fn take(&self) -> Option<T> {
        self.ready().take()
    }

    fn take_on_exit(&self) -> Option<T> {
        if *self.auto.borrow() { self.take() } else { None }
    }

    fn put_back(&self, ready: T) {
        *self.ready() = Some(ready);
    }

    fn set_auto(&self, on: bool) {
        self.auto.send_replace(on);
    }
}

/// Every open window holds a shared lock on one file. The installer on Windows
/// ends all of them, and with them the work of their agents.
struct OpenWindow(Option<File>);

impl OpenWindow {
    fn new(data_dir: &Path) -> Self {
        let lock = || {
            fs::create_dir_all(data_dir)?;
            let file = File::create(data_dir.join("window.lock"))?;
            file.lock_shared()?;
            Ok::<_, std::io::Error>(file)
        };
        Self(lock().ok())
    }

    fn is_only(&self) -> bool {
        let Some(file) = &self.0 else { return true };
        let _ = file.unlock();
        let only = file.try_lock().is_ok();
        let _ = file.unlock();
        let _ = file.lock_shared();
        only
    }
}

/// Whether Windows lets the installer start. A virus scanner or a policy may
/// not, and the updater finds out only after it has closed everything. The
/// program is ended before it runs a single instruction.
#[cfg(windows)]
fn try_installer(bytes: &[u8]) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_SUSPENDED: u32 = 0x4;
    const ERROR_ELEVATION_REQUIRED: i32 = 740;

    let dir = tempfile::tempdir()?;
    let file = dir.path().join("Tandra-setup.exe");
    fs::write(&file, bytes)?;
    match std::process::Command::new(&file).creation_flags(CREATE_SUSPENDED).spawn() {
        Ok(mut child) => {
            child.kill()?;
            child.wait()?;
            Ok(())
        }
        // The updater can ask for these rights, this cannot.
        Err(e) if e.raw_os_error() == Some(ERROR_ELEVATION_REQUIRED) => Ok(()),
        Err(e) => Err(e),
    }
}

struct Download {
    update: Update,
    bytes: Vec<u8>,
}

pub struct Updates {
    pending: Pending<Download>,
    window: OpenWindow,
}

impl Updates {
    pub fn new(data_dir: Option<&Path>) -> Self {
        Self {
            pending: Pending::default(),
            window: data_dir.map_or(OpenWindow(None), OpenWindow::new),
        }
    }

    /// Installs what is ready, unless the user does not want that.
    pub fn install_on_exit(&self) {
        if !self.window.is_only() {
            return;
        }
        if let Some(Download { update, bytes }) = self.pending.take_on_exit()
            && let Err(e) = update.restart_after_install(false).install(bytes)
        {
            eprintln!("the update could not be installed: {e}");
        }
    }
}

#[derive(Serialize)]
pub struct Status {
    version: String,
    /// A build from source has no installer to replace it with.
    supported: bool,
    /// The version that waits to be installed.
    ready: Option<String>,
}

#[tauri::command]
pub fn update_status(app: AppHandle, updates: State<'_, Updates>) -> Status {
    Status {
        version: app.package_info().version.to_string(),
        supported: bundled::source().is_some(),
        ready: updates.pending.ready().as_ref().map(|ready| ready.update.version.clone()),
    }
}

/// Looks for a new version, and answers when it is downloaded and verified.
/// `asked` says that the user wants it now, not the timer.
#[tauri::command]
pub async fn update_check(
    asked: bool,
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Status> {
    if bundled::source().is_some() {
        let find = async || {
            let handle = app.clone();
            let updater = app
                .updater_builder()
                // On Windows the installer ends the program without `RunEvent::Exit`.
                .on_before_exit(move || {
                    handle.state::<App>().close_all();
                    handle.cleanup_before_exit();
                })
                .build()?;
            let Some(update) = updater.check().await? else { return Ok(None) };
            let bytes = update.download(|_, _| {}, || {}).await?;
            Ok::<_, tauri_plugin_updater::Error>(Some(Download { update, bytes }))
        };
        if !updates.pending.check(asked, find).await.map_err(failed)? {
            return Err(failed("automatic updates were turned off"));
        }
    }
    Ok(update_status(app.clone(), updates))
}

#[tauri::command]
pub fn update_auto(on: bool, updates: State<'_, Updates>) {
    updates.pending.set_auto(on);
}

#[tauri::command(async)]
pub fn update_restart(app: AppHandle, updates: State<'_, Updates>) -> Result<()> {
    if !updates.window.is_only() {
        return Err(failed("another Tandra window is open"));
    }
    let Some(ready) = updates.pending.take() else { return Ok(()) };
    #[cfg(windows)]
    if let Err(e) = try_installer(&ready.bytes) {
        updates.pending.put_back(ready);
        return Err(failed(e));
    }
    if let Err(e) = ready.update.install(&ready.bytes) {
        updates.pending.put_back(ready);
        return Err(failed(e));
    }
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tauri::async_runtime::{block_on, spawn};

    async fn found() -> std::result::Result<Option<u8>, ()> {
        Ok(Some(2))
    }

    #[test]
    fn two_checks_download_once() {
        let pending = Arc::new(Pending::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let check = || {
            let (pending, calls) = (pending.clone(), calls.clone());
            spawn(async move {
                pending
                    .check(false, async || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        // Time for the other check to come in between.
                        tauri::async_runtime::spawn_blocking(|| {
                            std::thread::sleep(Duration::from_millis(50))
                        })
                        .await
                        .unwrap();
                        found().await
                    })
                    .await
            })
        };
        let (one, two) = (check(), check());
        block_on(async {
            one.await.unwrap().unwrap();
            two.await.unwrap().unwrap();
        });
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(pending.take(), Some(2));
    }

    #[test]
    fn a_failed_check_can_be_repeated() {
        let pending = Pending::<u8>::default();
        block_on(async {
            assert_eq!(pending.check(false, async || Err("offline")).await, Err("offline"));
            assert_eq!(pending.check(false, found).await, Ok(true));
        });
        assert_eq!(pending.take(), Some(2));
    }

    #[test]
    fn turning_it_off_stops_only_what_the_user_did_not_ask_for() {
        for asked in [false, true] {
            let pending = Pending::default();
            pending.set_auto(true);
            let find = async || {
                pending.set_auto(false);
                // Time for the check to stop in the middle of the download.
                spawn(async { std::thread::sleep(Duration::from_millis(50)) }).await.unwrap();
                found().await
            };
            assert_eq!(block_on(pending.check(asked, find)), Ok(asked));
            assert_eq!(pending.take(), asked.then_some(2));
            // The next check is not in the way of the stopped one.
            assert_eq!(block_on(pending.check(true, found)), Ok(true));
        }
    }

    #[test]
    fn turning_it_on_does_not_stop_a_check() {
        let pending = Pending::default();
        let find = async || {
            pending.set_auto(true);
            spawn(async { std::thread::sleep(Duration::from_millis(50)) }).await.unwrap();
            found().await
        };
        assert_eq!(block_on(pending.check(false, find)), Ok(true));
        assert_eq!(pending.take(), Some(2));
    }

    #[cfg(windows)]
    #[test]
    fn knows_whether_the_installer_can_start() {
        let program = fs::read(std::env::current_exe().unwrap()).unwrap();
        try_installer(&program).unwrap();
        assert!(try_installer(b"not a program").is_err());
    }

    #[test]
    fn exit_installs_only_when_automatic() {
        let pending = Pending::default();
        block_on(pending.check(false, found)).unwrap();
        assert_eq!(pending.take_on_exit(), None);
        pending.set_auto(true);
        pending.set_auto(false);
        assert_eq!(pending.take_on_exit(), None);
        pending.set_auto(true);
        assert_eq!(pending.take_on_exit(), Some(2));
    }

    #[test]
    fn installs_only_once() {
        let pending = Pending::default();
        pending.set_auto(true);
        block_on(pending.check(false, found)).unwrap();
        assert_eq!(pending.take(), Some(2));
        assert_eq!(pending.take_on_exit(), None);
    }

    #[test]
    fn knows_whether_another_window_is_open() {
        let dir = tempfile::tempdir().unwrap();
        let one = OpenWindow::new(dir.path());
        assert!(one.is_only());
        let two = OpenWindow::new(dir.path());
        assert!(!one.is_only());
        assert!(!two.is_only());
        drop(two);
        assert!(one.is_only());
    }
}
