//! Deletes a conversation with the tool that it belongs to.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread;
use std::time::{Duration, Instant};

use crate::terminal::{check_id, cli_name};
use crate::usage::{end, hide_window, tool};
use crate::{Error, Program, Result};

const LIMIT: Duration = Duration::from_secs(30);

/// Asks Codex or Antigravity to delete one conversation. This cannot be undone.
pub fn delete_conversation(program: Program, id: &str, folder: &Path) -> Result<()> {
    check_id(id)?;
    let args: &[&str] = match program {
        Program::Codex => &["delete", "--force", id],
        Program::Antigravity => &["conversations", "clean", "--yes", id],
        Program::Claude | Program::Shell => {
            return Err(Error::Delete("this tool has no command for it".into()));
        }
    };
    let mut command = tool(program, args)?;
    command.current_dir(folder);
    run(command, program, LIMIT)
}

fn run(mut command: Command, program: Program, limit: Duration) -> Result<()> {
    hide_window(&mut command);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::Delete(e.to_string()))?;
    let (output, errors) = (read(child.stdout.take()), read(child.stderr.take()));
    let give_up = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < give_up => thread::sleep(Duration::from_millis(30)),
            _ => {
                end(child);
                return Err(Error::Delete("no answer in time".into()));
            }
        }
    };
    if status.success() {
        return Ok(());
    }
    // What a login shell answers if it does not find the tool.
    if cfg!(unix) && status.code() == Some(127) {
        return Err(Error::NotInstalled(cli_name(program).unwrap_or_default()));
    }
    // The reason comes last, after any warnings.
    let reason = [errors, output].into_iter().find_map(|text| {
        let text = text.recv_timeout(Duration::from_secs(1)).ok()?;
        Some(text.lines().rev().find(|line| !line.trim().is_empty())?.trim().to_owned())
    });
    Err(Error::Delete(reason.unwrap_or_else(|| "the tool gave no reason".into())))
}

/// Reads aside, so that a full pipe cannot stop the tool.
fn read(pipe: Option<impl Read + Send + 'static>) -> Receiver<String> {
    let (tx, rx) = channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    rx
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;
    use crate::usage::tests::tool;

    fn answer(script: &str, limit: Duration) -> Result<()> {
        let folder = tempfile::tempdir().unwrap();
        run(tool(folder.path(), script), Program::Codex, limit)
    }

    #[test]
    fn only_a_tool_that_reports_success_has_deleted_something() {
        let limit = Duration::from_secs(20);
        assert!(answer("exit 0", limit).is_ok());
        let script = "echo Deleting...&& echo Error: not found>&2&& exit 1";
        let Err(Error::Delete(message)) = answer(script, limit) else { panic!("no error") };
        assert_eq!(message, "Error: not found");
    }

    #[test]
    fn a_tool_that_hangs_is_stopped() {
        let start = Instant::now();
        let script = if cfg!(windows) { "ping -n 30 127.0.0.1" } else { "exec sleep 30" };
        assert!(matches!(answer(script, Duration::from_secs(1)), Err(Error::Delete(_))));
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn other_programs_and_strange_ids_are_refused() {
        let here = Path::new(".");
        for (program, id) in [
            (Program::Shell, "a"),
            (Program::Claude, "a"),
            (Program::Codex, "--all"),
            (Program::Antigravity, "a & b"),
            (Program::Antigravity, ""),
        ] {
            assert!(delete_conversation(program, id, here).is_err(), "{program:?} {id}");
        }
    }
}
