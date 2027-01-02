//! Terminals that run the official command line tools inside a project.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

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

/// What Claude can do with its sessions in the cloud, in its own way.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "act", rename_all = "snake_case")]
pub enum CloudJob {
    /// Lets the user choose one to go on with here.
    Choose,
    TakeBack {
        id: String,
    },
    /// Starts a new one with this text.
    Send {
        text: String,
    },
}

/// The most characters for a new session. Windows has a limit for all arguments.
const CLOUD_TEXT: usize = 8000;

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
    /// The number of the process, if the system says so.
    process: Option<u32>,
    /// Without other programs, a shell only waits for the user.
    is_shell: bool,
}

impl Session {
    fn is_busy(&self) -> bool {
        !self.is_shell || self.process.is_some_and(|process| self.has_program(process))
    }

    /// Whether the shell runs another program in front.
    #[cfg(unix)]
    fn has_program(&self, process: u32) -> bool {
        let front = lock(&self.master).as_ref().and_then(|master| master.process_group_leader());
        front.is_some_and(|front| front as u32 != process)
    }

    #[cfg(windows)]
    fn has_program(&self, process: u32) -> bool {
        has_child(process)
    }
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
        resume: Option<&str>,
        (cols, rows): (u16, u16),
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32> {
        // Without this check the program would start in the home folder.
        if !root.is_dir() {
            return Err(Error::NotFound);
        }
        let args = match resume {
            Some(id) => resume_args(program, id)?,
            None => Vec::new(),
        };
        let is_shell = program == Program::Shell;
        self.start(command(program, &args, root)?, is_shell, root, (cols, rows), on_event)
    }

    /// Lets the user sign in to a tool, or out of it, in the way of that tool.
    pub fn open_account(
        &self,
        folder: &Path,
        program: Program,
        sign_in: bool,
        (cols, rows): (u16, u16),
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32> {
        let args = crate::account::sign_args(program, sign_in)?;
        self.start(command(program, args, folder)?, false, folder, (cols, rows), on_event)
    }

    /// Runs the sign-in of the GitHub CLI, or signs the user out of it.
    pub fn open_github(
        &self,
        folder: &Path,
        sign_in: bool,
        (cols, rows): (u16, u16),
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32> {
        let args: &[&str] = if sign_in {
            &["auth", "login", "--hostname", "github.com", "--web"]
        } else {
            &["auth", "logout", "--hostname", "github.com"]
        };
        self.start(cli("gh", args, folder)?, false, folder, (cols, rows), on_event)
    }

    /// Runs what Claude offers for its sessions in the cloud.
    pub fn open_cloud(
        &self,
        root: &Path,
        job: &CloudJob,
        (cols, rows): (u16, u16),
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32> {
        if !root.is_dir() {
            return Err(Error::NotFound);
        }
        let args = cloud_args(job)?;
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        // Only a text needs more care than the script of npm gives it.
        let command = match job {
            CloudJob::Send { .. } => cloud_command(&args, root)?,
            _ => command(Program::Claude, &args, root)?,
        };
        self.start(command, false, root, (cols, rows), on_event)
    }

    fn start(
        &self,
        mut command: CommandBuilder,
        is_shell: bool,
        root: &Path,
        (cols, rows): (u16, u16),
        on_event: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u32> {
        command.cwd(root);
        let pty = native_pty_system().openpty(size(cols, rows)).map_err(failed)?;
        let child = pty.slave.spawn_command(command).map_err(failed)?;
        let process = child.process_id();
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
                drain(&output, DRAIN, &on_event);
                on_event(TerminalEvent::Exit(code));
            }
        });
        sessions.open.insert(id, Session { input, close, master, thread, process, is_shell });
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

    /// Whether something would be lost if it were closed now.
    pub fn is_busy(&self, id: u32) -> bool {
        lock(&self.0).open.get(&id).is_some_and(Session::is_busy)
    }

    /// How many are busy.
    pub fn busy(&self) -> usize {
        lock(&self.0).open.values().filter(|session| session.is_busy()).count()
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

#[cfg(windows)]
fn has_child(process: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    // SAFETY: the snapshot is closed once, and the entry says how large it is.
    unsafe {
        let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if all == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = false;
        let mut more = Process32FirstW(all, &mut entry) != 0;
        while more && !found {
            found = entry.th32ParentProcessID == process;
            more = Process32NextW(all, &mut entry) != 0;
        }
        CloseHandle(all);
        found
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
            end_all(&mut *child);
        }
        match child.try_wait() {
            Ok(None) => {}
            Ok(Some(status)) => return Some(status.exit_code()),
            Err(_) => return None,
        }
    }
}

/// On Windows, all that runs in the terminal ends together with it. A program
/// with a window of its own, like an editor, stays open.
#[cfg(windows)]
fn end_all(child: &mut (dyn Child + Send + Sync)) {
    let _ = child.kill();
}

/// Also ends what the program has started itself. The jobs of a shell have
/// groups of their own, and hear of the end from the shell and the system.
#[cfg(unix)]
fn end_all(child: &mut (dyn Child + Send + Sync)) {
    let group = child.process_id().and_then(|id| i32::try_from(id).ok()).filter(|id| *id > 1);
    // SAFETY: it only sends a signal. The program leads the group, whose number
    // is not given to another one as long as somebody is left in it.
    let signal = |signal| group.is_some_and(|id| unsafe { libc::killpg(id, signal) } == 0);
    signal(libc::SIGHUP);
    let _ = child.kill();
    for _ in 0..10 {
        // Those that are left get a moment to finish.
        if !signal(0) {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
    signal(libc::SIGKILL);
}

/// Passes on what is left. A job that outlives the program may keep printing,
/// so this stops after `limit`.
fn drain(output: &Receiver<Vec<u8>>, limit: Duration, on_event: &impl Fn(TerminalEvent)) {
    let end = Instant::now() + limit;
    while let Ok(bytes) = output.recv_timeout(end.saturating_duration_since(Instant::now())) {
        on_event(TerminalEvent::Output(bytes));
        if Instant::now() >= end {
            break;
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

pub(crate) fn cli_name(program: Program) -> Option<&'static str> {
    match program {
        Program::Claude => Some("claude"),
        Program::Codex => Some("codex"),
        Program::Antigravity => Some("agy"),
        Program::Shell => None,
    }
}

/// Includes changes to PATH since this app was started.
#[cfg(windows)]
pub(crate) fn search_path() -> std::ffi::OsString {
    CommandBuilder::new("").get_env("PATH").map(ToOwned::to_owned).unwrap_or_default()
}

#[cfg(windows)]
fn command(program: Program, args: &[&str], root: &Path) -> Result<CommandBuilder> {
    let path = search_path();
    let Some(name) = cli_name(program) else {
        let shell = crate::find_in(&path, &["pwsh.exe"]);
        let mut command = CommandBuilder::new(shell.unwrap_or_else(|| "powershell.exe".into()));
        command.arg("-NoLogo");
        return Ok(command);
    };
    cli(name, args, root)
}

#[cfg(windows)]
fn cli(name: &str, args: &[&str], root: &Path) -> Result<CommandBuilder> {
    let mut command = cli_command(&search_path(), name, root)?;
    command.args(args);
    Ok(command)
}

#[cfg(windows)]
fn cli_command(path: &std::ffi::OsStr, name: &str, root: &Path) -> Result<CommandBuilder> {
    // Starts the full path, so that a program with this name inside the project
    // is never used. npm installs `.cmd` files.
    let file = crate::find_in(path, &[&format!("{name}.exe"), &format!("{name}.cmd")])
        .ok_or_else(|| Error::Terminal(format!("`{name}` was not found in PATH")))?;
    if file.extension().is_none_or(|e| e != "cmd") {
        return Ok(CommandBuilder::new(file));
    }
    // cmd would silently move to the Windows folder.
    if root.as_os_str().to_string_lossy().starts_with(r"\\") {
        return Err(Error::Terminal("network folders are not supported".into()));
    }
    let mut command = CommandBuilder::new("cmd.exe");
    command.args(["/D", "/C", "%TANDRA_CLI%"]);
    command.env("TANDRA_CLI", quoted(&file));
    Ok(command)
}

/// cmd drops quotes from its own command line if the path contains `&` or
/// brackets, but it keeps those that come from a variable.
#[cfg(windows)]
fn quoted(file: &Path) -> std::ffi::OsString {
    let mut quoted = std::ffi::OsString::from("\"");
    quoted.push(file);
    quoted.push("\"");
    quoted
}

/// Starts Claude with any text as an argument.
#[cfg(windows)]
fn cloud_command(args: &[&str], _root: &Path) -> Result<CommandBuilder> {
    let file = crate::find_in(&search_path(), &["claude.exe", "claude.cmd"])
        .ok_or_else(|| Error::Terminal("`claude` was not found in PATH".into()))?;
    let mut command = CommandBuilder::new(without_script(file)?);
    command.args(args);
    Ok(command)
}

/// The program that the script of npm starts, because cmd would read the text
/// of the user as a part of the command.
#[cfg(windows)]
fn without_script(file: std::path::PathBuf) -> Result<std::path::PathBuf> {
    if file.extension().is_none_or(|e| e != "cmd") {
        return Ok(file);
    }
    let real = file.with_file_name(r"node_modules\@anthropic-ai\claude-code\bin\claude.exe");
    if real.is_file() {
        return Ok(real);
    }
    Err(Error::Terminal("`claude.exe` was not found beside this script, please install Claude Code in the official way".into()))
}

/// Like [`cli_command`], for a tool that runs without a terminal.
#[cfg(windows)]
pub(crate) fn std_command(file: &Path) -> std::process::Command {
    if file.extension().is_none_or(|e| e != "cmd") {
        return std::process::Command::new(file);
    }
    let mut command = std::process::Command::new("cmd.exe");
    command.args(["/D", "/C", "%TANDRA_CLI%"]).env("TANDRA_CLI", quoted(file));
    command
}

/// A login shell knows the user's PATH even if the app was started from the
/// Dock or a menu.
#[cfg(unix)]
fn command(program: Program, args: &[&str], root: &Path) -> Result<CommandBuilder> {
    match cli_name(program) {
        Some(name) => cli(name, args, root),
        None => {
            let shell = user_shell();
            // This is the only argument that csh takes beside it.
            let args: &[&str] = if is_csh(&shell) { &["-l"] } else { &["-l", "-i"] };
            Ok(login_shell(shell, args))
        }
    }
}

#[cfg(unix)]
fn cli(name: &str, args: &[&str], _root: &Path) -> Result<CommandBuilder> {
    let (line, vars) = shell_line(name, args);
    let mut command = login_shell(line_shell(), &["-l", "-i", "-c", &line]);
    for (name, value) in vars {
        command.env(name, value);
    }
    Ok(command)
}

#[cfg(unix)]
fn cloud_command(args: &[&str], root: &Path) -> Result<CommandBuilder> {
    cli("claude", args, root)
}

/// A line that starts a program, and the variables that it needs. The arguments
/// go around the shell, which would read them as commands.
#[cfg(unix)]
pub(crate) fn shell_line(name: &str, args: &[&str]) -> (String, Vec<(String, String)>) {
    let mut line = format!("exec {name}");
    let mut vars = Vec::new();
    for (i, arg) in args.iter().enumerate() {
        let var = format!("TANDRA_ARG_{i}");
        line += &format!(" \"${var}\"");
        vars.push((var, (*arg).to_owned()));
    }
    (line, vars)
}

#[cfg(unix)]
fn user_shell() -> std::ffi::OsString {
    std::env::var_os("SHELL").filter(|shell| !shell.is_empty()).unwrap_or_else(|| "/bin/sh".into())
}

#[cfg(unix)]
fn is_csh(shell: &std::ffi::OsStr) -> bool {
    Path::new(shell).file_name().is_some_and(|name| name == "csh" || name == "tcsh")
}

/// The shell of the user if it understands [`shell_line`]. Nushell, csh and
/// others do not.
#[cfg(unix)]
pub(crate) fn line_shell() -> std::ffi::OsString {
    let shell = user_shell();
    if understands_lines(&shell) { shell } else { "/bin/sh".into() }
}

#[cfg(unix)]
fn understands_lines(shell: &std::ffi::OsStr) -> bool {
    const KNOWN: &[&str] = &["sh", "bash", "zsh", "dash", "ash", "ksh", "mksh", "yash", "fish"];
    let name = Path::new(shell).file_name().unwrap_or_default().to_string_lossy();
    KNOWN.contains(&&*name)
}

#[cfg(unix)]
fn login_shell(shell: std::ffi::OsString, args: &[&str]) -> CommandBuilder {
    let mut command = CommandBuilder::new(shell);
    crate::appimage::leave(|name, value| match value {
        Some(value) => command.env(name, value),
        None => command.env_remove(name),
    });
    command.args(args);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

/// The id reaches a shell, so it may only hold harmless characters.
pub(crate) fn check_id(id: &str) -> Result<()> {
    let harmless = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    if id.is_empty() || id.starts_with('-') || !id.chars().all(harmless) {
        return Err(Error::Terminal("this conversation has an unknown kind of id".into()));
    }
    Ok(())
}

fn is_cloud_id(id: &str) -> bool {
    check_id(id).is_ok() && (id.starts_with("session_") || id.starts_with("cse_"))
}

fn cloud_args(job: &CloudJob) -> Result<Vec<String>> {
    let refused = |why: &str| Err(Error::Terminal(why.into()));
    match job {
        CloudJob::Choose => Ok(vec!["--teleport".into()]),
        CloudJob::TakeBack { id } if is_cloud_id(id) => Ok(vec!["--teleport".into(), id.clone()]),
        CloudJob::TakeBack { .. } => refused("this is not a session in the cloud"),
        CloudJob::Send { text } => {
            let text = text.trim();
            if text.is_empty() || text.contains('\0') || text.chars().count() > CLOUD_TEXT {
                return refused("this text is empty or too long");
            }
            // Claude would open that session instead of a new one.
            let one = !text.contains(char::is_whitespace);
            if one && (is_cloud_id(text) || text.contains("claude.ai/code/")) {
                return refused("this is a link and not a text");
            }
            // It would be an option otherwise.
            let space = if text.starts_with('-') { " " } else { "" };
            Ok(vec!["--cloud".into(), format!("{space}{text}")])
        }
    }
}

/// How each tool goes on with an earlier conversation.
fn resume_args(program: Program, id: &str) -> Result<Vec<&str>> {
    check_id(id)?;
    match program {
        Program::Claude => Ok(vec!["--resume", id]),
        Program::Codex => Ok(vec!["resume", id]),
        Program::Antigravity => Ok(vec!["--conversation", id]),
        Program::Shell => Err(Error::Terminal("a shell has no conversations".into())),
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_cannot_add_other_arguments_or_commands() {
        assert_eq!(resume_args(Program::Codex, "0a-B_1").unwrap(), ["resume", "0a-B_1"]);
        for id in ["", "-p", "a b", "a&calc", "a;b", "$(x)", "%PATH%", "a\nb", "\"a"] {
            assert!(resume_args(Program::Claude, id).is_err(), "{id}");
        }
        assert!(resume_args(Program::Shell, "a").is_err());
    }

    #[test]
    fn jobs_in_the_cloud_get_the_official_arguments() {
        let take = |id: &str| CloudJob::TakeBack { id: id.into() };
        let send = |text: &str| CloudJob::Send { text: text.into() };
        assert_eq!(cloud_args(&CloudJob::Choose).unwrap(), ["--teleport"]);
        assert_eq!(cloud_args(&take("session_01Ab")).unwrap(), ["--teleport", "session_01Ab"]);
        for id in ["", "-p", "abc", "session_a b", "session_a&calc", "https://claude.ai/code/x"] {
            assert!(cloud_args(&take(id)).is_err(), "{id}");
        }
        let text = "Fix \"it\" & %PATH%\n$(x) `y`";
        assert_eq!(cloud_args(&send(text)).unwrap(), ["--cloud", text]);
        // It would be an option of the program.
        assert_eq!(cloud_args(&send("--help me\n")).unwrap(), ["--cloud", " --help me"]);
        let long = "x".repeat(CLOUD_TEXT + 1);
        // One link alone would open that session instead of a new one.
        for text in ["  ", "a\0b", &long, "cse_1", "https://claude.ai/code/session_1?m=0"] {
            assert!(cloud_args(&send(text)).is_err(), "{text}");
        }
        assert!(cloud_args(&send("Go on with https://claude.ai/code/session_1")).is_ok());
    }

    /// cmd would read the text of the user as a part of the command.
    #[cfg(windows)]
    #[test]
    fn a_text_never_goes_through_a_script() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("claude.cmd");
        std::fs::write(&script, "").unwrap();
        assert!(without_script(script.clone()).is_err());
        let real = dir.path().join(r"node_modules\@anthropic-ai\claude-code\bin\claude.exe");
        std::fs::create_dir_all(real.parent().unwrap()).unwrap();
        std::fs::write(&real, "").unwrap();
        assert_eq!(without_script(script).unwrap(), real);
        assert_eq!(without_script(real.clone()).unwrap(), real);
    }

    #[cfg(unix)]
    #[test]
    fn a_text_is_never_a_part_of_the_line_of_the_shell() {
        let command = cloud_command(&["--cloud", "a; $(b)"], Path::new("/")).unwrap();
        let line = command.get_argv().last().unwrap().to_str().unwrap();
        assert_eq!(line, r#"exec claude "$TANDRA_ARG_0" "$TANDRA_ARG_1""#);
        assert_eq!(command.get_env("TANDRA_ARG_1").unwrap(), "a; $(b)");
    }

    #[cfg(unix)]
    #[test]
    fn only_a_shell_that_understands_the_line_gets_it() {
        for (shell, fine) in [
            ("/bin/zsh", true),
            ("/opt/homebrew/bin/fish", true),
            ("/usr/bin/nu", false),
            ("/bin/tcsh", false),
            ("", false),
        ] {
            assert_eq!(understands_lines(shell.as_ref()), fine, "{shell}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_passes_every_argument_on_as_it_is() {
        let args = ["%s|", "a b", "", "$(x) `y` \"'", "-l"];
        let (line, vars) = shell_line("printf", &args);
        let mut command = std::process::Command::new("/bin/sh");
        let out = command.args(["-c", &line]).envs(vars).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "a b||$(x) `y` \"'|-l|");
    }

    #[test]
    fn a_job_that_never_stops_printing_cannot_hold_the_end_back() {
        let (tx, rx) = channel();
        thread::spawn(move || {
            while tx.send(vec![b'x']).is_ok() {
                thread::sleep(Duration::from_millis(5));
            }
        });
        let start = Instant::now();
        drain(&rx, Duration::from_millis(100), &|_| {
            assert!(start.elapsed() < Duration::from_secs(5), "still waiting")
        });
        assert!(start.elapsed() >= Duration::from_millis(100));
    }

    /// Uses a made-up name, because PATH also comes from the registry and a test
    /// must never start the real tools.
    #[cfg(windows)]
    #[test]
    fn starts_the_installed_script_and_not_one_from_the_project() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let (tools, root) = (dir.path().join("my tools (x) & more"), dir.path().join("project"));
        fs::create_dir(&tools).unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(tools.join("made-up.cmd"), "@echo installed\r\n@call build.bat\r\n").unwrap();
        fs::write(root.join("made-up.cmd"), "@echo planted\r\n").unwrap();
        fs::write(root.join("build.bat"), "@echo built\r\n").unwrap();

        let mut command = cli_command(tools.as_os_str(), "made-up", &root).unwrap();
        // The shell that runs the tests may have set this.
        command.env_remove("NoDefaultCurrentDirectoryInExePath");
        let terminals = Terminals::default();
        let (tx, rx) = channel();
        let id =
            terminals.start(command, false, &root, (200, 30), move |e| drop(tx.send(e))).unwrap();
        let mut text = String::new();
        while let TerminalEvent::Output(bytes) =
            rx.recv_timeout(Duration::from_secs(20)).expect("no end")
        {
            text.push_str(&String::from_utf8_lossy(&bytes));
            let _ = terminals.write(id, b"\x1b[1;1R");
        }
        assert!(text.contains("installed") && text.contains("built"), "{text}");
        assert!(!text.contains("planted"), "{text}");

        let missing = cli_command(tools.as_os_str(), "other", &root);
        assert_eq!(missing.map(|_| ()).map_err(|e| e.code()), Err("terminal"));
    }
}
