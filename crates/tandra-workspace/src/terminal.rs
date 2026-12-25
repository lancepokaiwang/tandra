//! Terminals that run the official command line tools inside a project.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Deserialize;

use crate::{Error, Result};

/// How often a terminal checks whether its program has ended.
const POLL: Duration = Duration::from_millis(100);
/// How long to wait for the last output after the program has ended.
const DRAIN: Duration = Duration::from_secs(2);

/// Everything that a terminal may start. The UI cannot name other programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Program {
    Claude,
    Codex,
    Antigravity,
    Shell,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalEvent {
    Output(Vec<u8>),
    /// Comes once, after all output.
    Exit(Option<u32>),
}

struct Session {
    input: Sender<Vec<u8>>,
    close: Sender<()>,
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
struct Sessions {
    last_id: u32,
    open: HashMap<u32, Session>,
}

#[derive(Default)]
pub struct Terminals(Arc<Mutex<Sessions>>);

impl Terminals {
    pub fn open(
        &self,
        root: &Path,
        program: Program,
        cols: u16,
        rows: u16,
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32> {
        // Without this check the program would start in the home folder.
        if !root.is_dir() {
            return Err(Error::NotFound);
        }
        let mut command = command(program, root)?;
        command.cwd(root);
        let pty = native_pty_system().openpty(size(cols, rows)).map_err(failed)?;
        let child = pty.slave.spawn_command(command).map_err(failed)?;
        drop(pty.slave);
        let reader = pty.master.try_clone_reader().map_err(failed)?;
        let writer = pty.master.take_writer().map_err(failed)?;

        let output = read_all(reader);
        let input = write_all(writer);
        let (close, closing) = channel();
        let master = Arc::new(Mutex::new(Some(pty.master)));

        let mut sessions = lock(&self.0);
        sessions.last_id += 1;
        let id = sessions.last_id;
        let thread = thread::spawn({
            let (master, all) = (master.clone(), self.0.clone());
            move || {
                let code = follow(child, &closing, &output, &on_event);
                lock(&all).open.remove(&id);
                // Windows only ends the output once the terminal is gone.
                let gone = lock(&master).take();
                drop(gone);
                while let Ok(bytes) = output.recv_timeout(DRAIN) {
                    on_event(TerminalEvent::Output(bytes));
                }
                on_event(TerminalEvent::Exit(code));
            }
        });
        sessions.open.insert(id, Session { input, close, master, thread });
        Ok(id)
    }

    /// Returns at once: a program that does not read cannot block the caller.
    pub fn write(&self, id: u32, data: &[u8]) -> Result<()> {
        let sessions = lock(&self.0);
        let session = sessions.open.get(&id).ok_or_else(ended)?;
        session.input.send(data.to_vec()).map_err(|_| ended())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<()> {
        let master = lock(&self.0).open.get(&id).ok_or_else(ended)?.master.clone();
        match &*lock(&master) {
            Some(master) => master.resize(size(cols, rows)).map_err(failed),
            None => Err(ended()),
        }
    }

    /// Ends the program. Does nothing if it has already ended.
    pub fn close(&self, id: u32) {
        if let Some(session) = lock(&self.0).open.get(&id) {
            let _ = session.close.send(());
        }
    }

    /// Ends every program and waits until they are gone.
    pub fn close_all(&self) {
        let open: Vec<_> = lock(&self.0).open.drain().map(|(_, session)| session).collect();
        for session in &open {
            let _ = session.close.send(());
        }
        for session in open {
            let _ = session.thread.join();
        }
    }
}

impl Drop for Terminals {
    fn drop(&mut self) {
        self.close_all();
    }
}

/// Passes output on until the program ends, and returns its exit code.
fn follow(
    mut child: Box<dyn Child + Send + Sync>,
    closing: &Receiver<()>,
    output: &Receiver<Vec<u8>>,
    on_event: &impl Fn(TerminalEvent),
) -> Option<u32> {
    loop {
        match output.recv_timeout(POLL) {
            Ok(bytes) => on_event(TerminalEvent::Output(bytes)),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => thread::sleep(POLL),
        }
        if closing.try_recv().is_ok() {
            let _ = child.kill();
        }
        match child.try_wait() {
            Ok(None) => {}
            Ok(Some(status)) => return Some(status.exit_code()),
            Err(_) => return None,
        }
    }
}

fn read_all(mut reader: Box<dyn Read + Send>) -> Receiver<Vec<u8>> {
    let (tx, rx) = channel();
    thread::spawn(move || {
        let mut buffer = [0; 16 * 1024];
        while let Ok(n @ 1..) = reader.read(&mut buffer) {
            if tx.send(buffer[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    rx
}

fn write_all(mut writer: Box<dyn Write + Send>) -> Sender<Vec<u8>> {
    let (tx, rx) = channel::<Vec<u8>>();
    thread::spawn(move || {
        for bytes in rx {
            if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
                break;
            }
        }
    });
    tx
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(1), rows: rows.max(1), pixel_width: 0, pixel_height: 0 }
}

fn cli_name(program: Program) -> Option<&'static str> {
    match program {
        Program::Claude => Some("claude"),
        Program::Codex => Some("codex"),
        Program::Antigravity => Some("agy"),
        Program::Shell => None,
    }
}

#[cfg(windows)]
fn command(program: Program, root: &Path) -> Result<CommandBuilder> {
    let Some(name) = cli_name(program) else {
        let shell = crate::find_in_path("pwsh.exe").unwrap_or_else(|| "powershell.exe".into());
        let mut command = CommandBuilder::new(shell);
        command.arg("-NoLogo");
        return Ok(command);
    };
    // cmd would silently move to the Windows folder.
    if root.as_os_str().to_string_lossy().starts_with(r"\\") {
        return Err(Error::Terminal("network folders are not supported".into()));
    }
    // cmd finds both `.exe` files and the `.cmd` files that npm installs.
    let mut command = CommandBuilder::new("cmd.exe");
    command.args(["/D", "/C", name]);
    // Never pick a program with that name from the project itself.
    command.env("NoDefaultCurrentDirectoryInExePath", "1");
    Ok(command)
}

/// A login shell knows the user's PATH even if the app was started from the
/// Dock or a menu.
#[cfg(unix)]
fn command(program: Program, _root: &Path) -> Result<CommandBuilder> {
    let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into());
    let mut command = CommandBuilder::new(shell);
    command.args(["-l", "-i"]);
    if let Some(name) = cli_name(program) {
        command.args(["-c", &format!("exec {name}")]);
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    Ok(command)
}

fn ended() -> Error {
    Error::Terminal("the terminal has ended".into())
}

fn failed(e: impl std::fmt::Display) -> Error {
    Error::Terminal(e.to_string())
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
