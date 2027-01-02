//! Connects the agents to the shared records. The work is that of `tandra
//! setup`, so that the window and the command line never write different things.
//! MCP servers and skills are the work of the same program.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::commands::{App, CommandError, Result, in_background, to_recycle_bin};

/// How long the program may take with the files of this computer.
const LIMIT: Duration = Duration::from_secs(60);
/// It gives git three minutes to fetch a skill.
const FETCH_LIMIT: Duration = Duration::from_secs(240);

fn failed(e: impl ToString) -> CommandError {
    CommandError { code: "setup", detail: e.to_string() }
}

/// The copy that agents use, or the one of a build from source.
fn find(data_dir: Option<PathBuf>, exe: Option<PathBuf>) -> Option<PathBuf> {
    let name = |program: &str| format!("{program}{}", std::env::consts::EXE_SUFFIX);
    let folders = [data_dir.map(|dir| dir.join("bin")), exe.and_then(|e| Some(e.parent()?.into()))];
    let complete = |dir: &PathBuf| {
        dir.join(name("tandra")).is_file() && dir.join(name("tandra-mcp")).is_file()
    };
    folders.into_iter().flatten().find(complete).map(|dir| dir.join(name("tandra")))
}

fn program() -> Result<Command> {
    let program = find(tandra_core::default_data_dir().ok(), std::env::current_exe().ok())
        .ok_or(CommandError { code: "setup_missing", detail: String::new() })?;
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    tandra_workspace::leave_appimage(&mut command);
    Ok(command)
}

/// Like `Command::output`, but with an input and an end.
fn finish(mut command: Command, input: String, limit: Duration) -> io::Result<Output> {
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn()?;
    let (stdout, stderr) = (read(child.stdout.take()), read(child.stderr.take()));
    if let Some(mut pipe) = child.stdin.take() {
        // The input ends when the pipe is dropped. If the program does not want
        // it, its own message says more than this error.
        std::thread::spawn(move || pipe.write_all(input.as_bytes()));
    }
    let end = Instant::now() + limit;
    let late = || io::Error::new(io::ErrorKind::TimedOut, "no answer in time");
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= end {
            let _ = child.kill();
            let _ = child.wait();
            return Err(late());
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    // Something that it has started can keep these open.
    let rest = |pipe: Receiver<Vec<u8>>| pipe.recv_timeout(Duration::from_secs(5));
    match (rest(stdout), rest(stderr)) {
        (Ok(stdout), Ok(stderr)) => Ok(Output { status, stdout, stderr }),
        _ => Err(late()),
    }
}

/// Reads aside, so that a full pipe cannot stop the program.
fn read(pipe: Option<impl Read + Send + 'static>) -> Receiver<Vec<u8>> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        let _ = tx.send(bytes);
    });
    rx
}

fn run(project: Option<&Path>, args: &[&str], language: &str) -> Result<Vec<u8>> {
    let mut command = program()?;
    command.args(["--lang", language, "setup"]).args(project).args(args);
    let out = finish(command, String::new(), LIMIT).map_err(failed)?;
    if !out.status.success() {
        return Err(failed(String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(out.stdout)
}

/// The codes that the program gives, as the window knows them.
fn extension_code(code: &str) -> &'static str {
    match code {
        "malformed" => "ext_malformed",
        "changed" => "ext_changed",
        "name" => "ext_name",
        "exists" => "ext_exists",
        "not_found" => "ext_not_found",
        "managed" => "ext_managed",
        "hidden" => "ext_hidden",
        "empty" => "ext_empty",
        "not_github" => "ext_not_github",
        "git" => "ext_git",
        "too_big" => "ext_too_big",
        _ => "ext_io",
    }
}

fn ask(request: &Value) -> Result<Value> {
    let failed = |detail: String| CommandError { code: "ext_io", detail };
    let mut command = program()?;
    command.arg("extensions");
    let out =
        finish(command, request.to_string(), FETCH_LIMIT).map_err(|e| failed(e.to_string()))?;
    if out.status.success() {
        return serde_json::from_slice(&out.stdout).map_err(|e| failed(e.to_string()));
    }
    let text = String::from_utf8_lossy(&out.stderr);
    let error: Value = serde_json::from_str(text.trim()).unwrap_or_default();
    let Some(code) = error["code"].as_str() else { return Err(failed(text.trim().to_owned())) };
    let detail = error["detail"].as_str().unwrap_or_default().to_owned();
    Err(CommandError { code: extension_code(code), detail })
}

/// Reads and changes MCP servers and skills. What is asked is in the program.
#[tauri::command]
pub async fn extensions(request: Value) -> Result<Value> {
    in_background(move || ask(&request)).await
}

/// Moves a skill to the recycle bin.
#[tauri::command]
pub async fn skill_delete(place: String, id: String) -> Result<()> {
    in_background(move || {
        let about = |what: &str| json!({ "do": what, "place": place, "id": id });
        if let Some(path) = ask(&about("skill_remove"))?["trash"].as_str() {
            to_recycle_bin(Path::new(path))?;
        }
        ask(&about("skill_forget")).map(drop)
    })
    .await
}

fn root(handle: &AppHandle, project_id: Option<i64>) -> Result<Option<PathBuf>> {
    project_id.map(|id| handle.state::<App>().root(id)).transpose()
}

pub fn plan(project: Option<&Path>, language: &str) -> Result<Value> {
    serde_json::from_slice(&run(project, &["--json"], language)?).map_err(failed)
}

/// What would be written, and which agents are connected already.
#[tauri::command]
pub async fn setup_plan(
    handle: AppHandle,
    project_id: Option<i64>,
    language: String,
) -> Result<Value> {
    in_background(move || plan(root(&handle, project_id)?.as_deref(), &language)).await
}

/// Writes the plan with this digest, and nothing if another one would be needed now.
#[tauri::command]
pub async fn setup_apply(
    handle: AppHandle,
    project_id: Option<i64>,
    digest: String,
    language: String,
) -> Result<()> {
    in_background(move || {
        run(root(&handle, project_id)?.as_deref(), &["--apply", &digest], &language).map(drop)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    fn script(text: &str) -> Command {
        let mut command = Command::new("cmd.exe");
        command.args(["/D", "/C", text]);
        command
    }

    #[cfg(unix)]
    fn script(text: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", text]);
        command
    }

    #[test]
    fn a_program_that_hangs_is_given_up() {
        let start = std::time::Instant::now();
        let hang = if cfg!(windows) { "ping -n 30 127.0.0.1" } else { "exec sleep 30" };
        let limit = Duration::from_millis(500);
        // Nobody reads this, and it is more than a pipe can hold.
        let input = "x".repeat(1 << 20);
        let ended = finish(script(hang), input, limit).map_err(|e| e.to_string());
        assert_eq!(ended.unwrap_err(), "no answer in time");
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn everything_that_a_program_says_is_read() {
        let text = if cfg!(windows) {
            "echo bad>&2& (for /l %i in (1,1,9000) do @echo 0123456789)& exit 3"
        } else {
            "echo bad >&2; yes 012345678 | head -n 9000; exit 3"
        };
        let out = finish(script(text), String::new(), Duration::from_secs(60)).unwrap();
        assert_eq!(out.status.code(), Some(3));
        assert!(out.stdout.len() >= 90_000);
        assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "bad");
    }

    #[test]
    fn the_program_needs_its_server_next_to_it() {
        let dir = tempfile::tempdir().unwrap();
        let suffix = std::env::consts::EXE_SUFFIX;
        let (data, build) = (dir.path().join("data"), dir.path().join("build"));
        for folder in [data.join("bin"), build.clone()] {
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join(format!("tandra{suffix}")), "").unwrap();
        }
        let found = || find(Some(data.clone()), Some(build.join("tandra-desktop")));
        assert_eq!(found(), None);
        std::fs::write(build.join(format!("tandra-mcp{suffix}")), "").unwrap();
        assert_eq!(found(), Some(build.join(format!("tandra{suffix}"))));
        std::fs::write(data.join("bin").join(format!("tandra-mcp{suffix}")), "").unwrap();
        assert_eq!(found(), Some(data.join("bin").join(format!("tandra{suffix}"))));
    }
}
