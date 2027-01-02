use std::fs;
use std::path::Path;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use tandra_workspace::{Program, TerminalEvent, Terminals};

const LIMIT: Duration = Duration::from_secs(40);

struct Screen<'a> {
    terminals: &'a Terminals,
    id: u32,
    events: Receiver<TerminalEvent>,
    text: String,
}

impl<'a> Screen<'a> {
    fn open(terminals: &'a Terminals, root: &Path) -> Self {
        let (tx, events) = channel();
        let id = terminals
            .open(root, Program::Shell, None, (250, 30), move |e| {
                let _ = tx.send(e);
            })
            .unwrap();
        Self { terminals, id, events, text: String::new() }
    }

    fn next(&mut self, until: Instant) -> TerminalEvent {
        let left = until.saturating_duration_since(Instant::now());
        let event = self.events.recv_timeout(left).unwrap_or_else(|e| panic!("{e}: {}", self.text));
        if let TerminalEvent::Output(bytes) = &event {
            let new = String::from_utf8_lossy(bytes);
            // A terminal has to answer when it is asked where the cursor is.
            if new.contains("\x1b[6n") {
                let _ = self.terminals.write(self.id, b"\x1b[1;1R");
            }
            self.text.push_str(&new);
        }
        event
    }

    fn wait_for(&mut self, wanted: &str) {
        let until = Instant::now() + LIMIT;
        while !self.text.contains(wanted) {
            if let TerminalEvent::Exit(code) = self.next(until) {
                panic!("ended with {code:?}: {}", self.text)
            }
        }
    }

    fn type_line(&self, line: &str) {
        self.terminals.write(self.id, format!("{line}\r").as_bytes()).unwrap();
    }

    fn wait_for_exit(&mut self) -> Option<u32> {
        let until = Instant::now() + LIMIT;
        loop {
            if let TerminalEvent::Exit(code) = self.next(until) {
                // The sender is gone, so nothing can follow.
                assert!(self.events.recv_timeout(LIMIT).is_err());
                return code;
            }
        }
    }
}

#[test]
fn runs_in_the_project_folder_and_echoes_input() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("my project");
    fs::create_dir(&project).unwrap();
    let terminals = Terminals::default();
    let mut screen = Screen::open(&terminals, &project);
    // Typed with a gap, so that only the result contains the whole word.
    screen.type_line("echo hel''lo; ls ..");
    screen.wait_for("hello");
    screen.wait_for("my project");
}

#[test]
fn reports_exit_once_and_last() {
    let dir = tempfile::tempdir().unwrap();
    let terminals = Terminals::default();
    let mut screen = Screen::open(&terminals, dir.path());
    screen.type_line("echo by''e; exit 3");
    assert_eq!(screen.wait_for_exit(), Some(3));
    assert!(screen.text.contains("bye"), "{}", screen.text);
    assert_eq!(terminals.write(screen.id, b"x").map_err(|e| e.code()), Err("terminal"));
}

#[test]
fn closing_ends_the_program() {
    let dir = tempfile::tempdir().unwrap();
    let terminals = Terminals::default();
    let mut screen = Screen::open(&terminals, dir.path());
    screen.type_line("echo rea''dy; sleep 300");
    screen.wait_for("ready");
    terminals.close(screen.id);
    screen.wait_for_exit();
}

#[test]
fn sessions_are_independent() {
    let dir = tempfile::tempdir().unwrap();
    let terminals = Terminals::default();
    let mut one = Screen::open(&terminals, dir.path());
    let mut two = Screen::open(&terminals, dir.path());
    terminals.close(one.id);
    one.wait_for_exit();
    terminals.resize(two.id, 200, 40).unwrap();
    two.type_line("echo sti''ll");
    two.wait_for("still");
}

#[test]
fn unknown_session_is_an_error() {
    let terminals = Terminals::default();
    assert_eq!(terminals.write(9, b"x").map_err(|e| e.code()), Err("terminal"));
    assert_eq!(terminals.resize(9, 80, 24).map_err(|e| e.code()), Err("terminal"));
    terminals.close(9);
}

#[test]
fn a_missing_folder_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let opened =
        Terminals::default().open(&dir.path().join("gone"), Program::Shell, None, (80, 24), |_| {});
    assert_eq!(opened.map_err(|e| e.code()), Err("not_found"));
}

#[test]
fn a_shell_is_busy_only_while_it_runs_something() {
    let dir = tempfile::tempdir().unwrap();
    let terminals = Terminals::default();
    let mut screen = Screen::open(&terminals, dir.path());
    screen.type_line("echo rea''dy");
    screen.wait_for("ready");
    assert!(!terminals.is_busy(screen.id));
    assert_eq!(terminals.busy(), 0);
    // A program of its own, not a command of the shell.
    screen.type_line(if cfg!(windows) { "ping -n 300 127.0.0.1" } else { "sleep 300" });
    let until = Instant::now() + LIMIT;
    while !terminals.is_busy(screen.id) {
        assert!(Instant::now() < until, "never busy: {}", screen.text);
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(terminals.busy(), 1);
    terminals.close(screen.id);
    screen.wait_for_exit();
    assert!(!terminals.is_busy(screen.id));
}

/// What the program has started must not go on in the background.
#[test]
fn closing_also_ends_what_the_program_has_started() {
    let dir = tempfile::tempdir().unwrap();
    let terminals = Terminals::default();
    let mut screen = Screen::open(&terminals, dir.path());
    screen.type_line("echo rea''dy");
    screen.wait_for("ready");
    // It writes into the file as long as it lives.
    screen.type_line(if cfg!(windows) {
        "cmd /c \"for /l %i in (0,0,1) do @(echo x>>alive.txt & ping -n 2 127.0.0.1 >nul)\""
    } else {
        "sh -c 'while true; do echo x >> alive.txt; sleep 1; done'"
    });
    let file = dir.path().join("alive.txt");
    let size = || std::fs::metadata(&file).map_or(0, |about| about.len());
    let end = Instant::now() + Duration::from_secs(20);
    while size() == 0 {
        assert!(Instant::now() < end, "it has not started");
        std::thread::sleep(Duration::from_millis(50));
    }
    terminals.close(screen.id);
    screen.wait_for_exit();
    std::thread::sleep(Duration::from_secs(1));
    let before = size();
    std::thread::sleep(Duration::from_secs(4));
    assert_eq!(size(), before, "it still runs");
}
