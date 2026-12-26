//! How much of each subscription is used, as the official tools report it.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Value, json};

use crate::terminal::cli_name;
use crate::{Error, Program, Result};

/// The tools ask their own servers, so they need some time.
const LIMIT: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Window {
    FiveHours,
    Week,
    /// Paid usage beyond the subscription, per month.
    Extra,
    Other,
}

/// Each tool has its own way to write a time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Reset {
    Epoch(i64),
    Iso(String),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Limit {
    pub window: Window,
    /// The models that share this limit, unless it is for all of them.
    pub name: Option<String>,
    /// From 0 to 100. `None` if the tool did not say.
    pub used: Option<f64>,
    pub resets_at: Option<Reset>,
}

/// Asks the official tool, which uses its own sign-in. This costs no quota and
/// leaves no conversation behind. `folder` should be an empty one, so that no
/// project's settings are loaded.
pub fn usage(program: Program, folder: &Path) -> Result<Vec<Limit>> {
    let args: &[&str] = match program {
        Program::Claude => &[
            "-p",
            "/usage",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--safe-mode",
        ],
        Program::Codex => &["app-server"],
        Program::Antigravity => &["usage", "--json"],
        Program::Shell => return Err(Error::Usage("a shell has no usage".into())),
    };
    let mut command = tool(program, args)?;
    command.current_dir(folder);
    ask(command, program, LIMIT)
}

pub(crate) fn tool(program: Program, args: &[&str]) -> Result<Command> {
    installed(cli_name(program).unwrap_or_default(), args)
}

#[cfg(windows)]
pub(crate) fn installed(name: &'static str, args: &[&str]) -> Result<Command> {
    let path = crate::terminal::search_path();
    let file = crate::find_in(&path, &[&format!("{name}.exe"), &format!("{name}.cmd")])
        .ok_or(Error::NotInstalled(name))?;
    let mut command = crate::terminal::std_command(&file);
    command.args(args);
    Ok(command)
}

/// Uses a login shell for the same reason as the terminals do.
#[cfg(unix)]
pub(crate) fn installed(name: &'static str, args: &[&str]) -> Result<Command> {
    let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/sh".into());
    let mut command = Command::new(shell);
    crate::appimage::leave_std(&mut command);
    command.args(["-l", "-i", "-c", &format!("exec {name} {}", args.join(" "))]);
    Ok(command)
}

fn ask(mut command: Command, program: Program, limit: Duration) -> Result<Vec<Limit>> {
    hide_window(&mut command);
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| Error::Usage(e.to_string()))?;
    let lines = read_lines(&mut child);
    let end = Instant::now() + limit;
    let limits = match program {
        Program::Codex => ask_codex(&mut child, &lines, end),
        _ => {
            drop(child.stdin.take());
            let mut output = Vec::new();
            while let Some(line) = next_line(&lines, end) {
                output.push(line);
            }
            if program == Program::Claude { claude(&output) } else { antigravity(&output) }
        }
    };
    let late = Instant::now() >= end;
    let status = stop(child);
    // What a login shell answers if it does not find the tool.
    if cfg!(unix) && status.is_some_and(|status| status.code() == Some(127)) {
        return Err(Error::NotInstalled(cli_name(program).unwrap_or_default()));
    }
    match limits {
        Some(limits) if !limits.is_empty() => Ok(limits),
        _ if late => Err(Error::Usage("no answer in time".into())),
        _ => Err(Error::Usage("no limits in the answer".into())),
    }
}

pub(crate) fn read_lines(child: &mut Child) -> Receiver<String> {
    let (tx, rx) = channel();
    if let Some(output) = child.stdout.take() {
        thread::spawn(move || {
            let mut output = BufReader::new(output);
            let mut line = Vec::new();
            while let Ok(1..) = output.read_until(b'\n', &mut line) {
                if tx.send(String::from_utf8_lossy(&line).into_owned()).is_err() {
                    break;
                }
                line.clear();
            }
        });
    }
    rx
}

/// `None` once the output has ended or the time is over.
pub(crate) fn next_line(lines: &Receiver<String>, end: Instant) -> Option<String> {
    // Without this check, lines that keep coming would never let it end.
    let left = end.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())?;
    lines.recv_timeout(left).ok()
}

/// Gives the program a moment to end by itself, then ends it.
pub(crate) fn stop(mut child: Child) -> Option<ExitStatus> {
    drop(child.stdin.take());
    let give_up = Instant::now() + Duration::from_secs(2);
    while Instant::now() < give_up {
        match child.try_wait() {
            Ok(None) => {}
            ended => return ended.ok().flatten(),
        }
        thread::sleep(Duration::from_millis(20));
    }
    end(child);
    None
}

/// Without this, a console window would flash up.
pub(crate) fn hide_window(_command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        _command.creation_flags(CREATE_NO_WINDOW);
    }
}

pub(crate) fn end(mut child: Child) {
    // A `.cmd` file starts the real program as its child.
    if cfg!(windows) {
        let mut command = Command::new("taskkill.exe");
        command.args(["/T", "/F", "/PID", &child.id().to_string()]);
        hide_window(&mut command);
        let _ = command.stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(Into::into)
}

fn claude(lines: &[String]) -> Option<Vec<Limit>> {
    let report = lines.iter().find_map(|line| {
        let message: Value = serde_json::from_str(line).ok()?;
        let report = message.get("usage_report")?.get("rate_limits")?;
        Some(report.clone())
    })?;
    let mut limits: Vec<_> = report["limits"]
        .as_array()?
        .iter()
        .map(|limit| Limit {
            window: match limit["kind"].as_str() {
                Some("session") => Window::FiveHours,
                Some(kind) if kind.starts_with("weekly") => Window::Week,
                _ => Window::Other,
            },
            name: text(&limit["scope"]["model"]["display_name"]),
            used: limit["percent"].as_f64(),
            resets_at: text(&limit["resets_at"]).map(Reset::Iso),
        })
        .collect();
    let extra = &report["extra_usage"];
    if extra["is_enabled"] == true {
        limits.push(Limit {
            window: Window::Extra,
            name: None,
            used: extra["utilization"].as_f64(),
            resets_at: None,
        });
    }
    Some(limits)
}

fn ask_codex(child: &mut Child, lines: &Receiver<String>, end: Instant) -> Option<Vec<Limit>> {
    let mut input = child.stdin.take()?;
    let mut send = |message: Value| writeln!(input, "{message}").and_then(|()| input.flush()).ok();
    let answer = |id: i64| {
        while let Some(line) = next_line(lines, end) {
            if let Ok(message) = serde_json::from_str::<Value>(&line)
                && message["id"] == id
            {
                return message.get("result").cloned();
            }
        }
        None
    };
    let client = json!({"name": "tandra", "title": "Tandra", "version": env!("CARGO_PKG_VERSION")});
    send(json!({"id": 1, "method": "initialize", "params": {"clientInfo": client}}))?;
    answer(1)?;
    send(json!({"method": "initialized"}))?;
    send(json!({"id": 2, "method": "account/rateLimits/read"}))?;
    let result = answer(2)?;
    let all: Vec<&Value> = match result["rateLimitsByLimitId"].as_object() {
        Some(by_id) => by_id.values().collect(),
        None => vec![&result["rateLimits"]],
    };
    let limits = all.into_iter().flat_map(|group| {
        let windows = [&group["primary"], &group["secondary"]];
        windows.into_iter().filter(|w| w.is_object()).map(|window| Limit {
            window: match window["windowDurationMins"].as_i64() {
                Some(300) => Window::FiveHours,
                Some(10_080) => Window::Week,
                _ => Window::Other,
            },
            name: text(&group["limitName"]),
            used: window["usedPercent"].as_f64(),
            resets_at: window["resetsAt"].as_i64().map(Reset::Epoch),
        })
    });
    Some(limits.collect())
}

fn antigravity(lines: &[String]) -> Option<Vec<Limit>> {
    // A login shell may print something first.
    let start = lines.iter().position(|line| line.starts_with('{'))?;
    let answer: Value = serde_json::from_str(&lines[start..].concat()).ok()?;
    let groups = answer["command"]["data"]["groups"].as_array()?;
    let limits = groups.iter().flat_map(|group| {
        let buckets = group["buckets"].as_array().into_iter().flatten();
        buckets.map(|bucket| Limit {
            window: match bucket["window"].as_str() {
                Some("5h") => Window::FiveHours,
                Some("weekly") => Window::Week,
                _ => Window::Other,
            },
            name: text(&group["name"]),
            used: bucket["remaining_fraction"].as_f64().map(|left| (1.0 - left) * 100.0),
            resets_at: text(&bucket["reset_time"]).map(Reset::Iso),
        })
    });
    Some(limits.collect())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::fs;
    use std::time::Instant;

    use super::*;

    #[cfg(windows)]
    pub(crate) fn tool(folder: &Path, script: &str) -> Command {
        let file = folder.join("tool & co.cmd");
        fs::write(&file, format!("@echo off\r\n{script}\r\n")).unwrap();
        crate::terminal::std_command(&file)
    }

    #[cfg(unix)]
    pub(crate) fn tool(folder: &Path, script: &str) -> Command {
        let file = folder.join("tool");
        fs::write(&file, script).unwrap();
        let mut command = Command::new("sh");
        command.arg(file);
        command
    }

    fn answer(program: Program, output: &str) -> Result<Vec<Limit>> {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("answer"), output).unwrap();
        let script = if cfg!(windows) { "type answer" } else { "cat answer" };
        let mut command = tool(folder.path(), script);
        command.current_dir(folder.path());
        ask(command, program, Duration::from_secs(20))
    }

    fn limit(window: Window, name: Option<&str>, used: f64, resets_at: Option<Reset>) -> Limit {
        Limit { window, name: name.map(Into::into), used: Some(used), resets_at }
    }

    fn iso(at: &str) -> Option<Reset> {
        Some(Reset::Iso(at.into()))
    }

    #[test]
    fn claude_reports_each_limit_and_extra_usage() {
        let output = r#"{"type":"system","subtype":"init"}
{"type":"assistant","usage_report":{"session":{},"rate_limits":{"limits":[{"kind":"session","percent":12,"resets_at":"2030-01-01T05:00:00+00:00","scope":null},{"kind":"weekly_all","percent":34.5,"resets_at":"2030-01-05T00:00:00+00:00","scope":null},{"kind":"weekly_scoped","percent":0,"resets_at":null,"scope":{"model":{"display_name":"Big"},"surface":null}}],"extra_usage":{"is_enabled":true,"utilization":7.5}}}}
{"type":"result","is_error":false}
"#;
        let expected = [
            limit(Window::FiveHours, None, 12.0, iso("2030-01-01T05:00:00+00:00")),
            limit(Window::Week, None, 34.5, iso("2030-01-05T00:00:00+00:00")),
            limit(Window::Week, Some("Big"), 0.0, None),
            limit(Window::Extra, None, 7.5, None),
        ];
        assert_eq!(answer(Program::Claude, output).unwrap(), expected);
    }

    #[test]
    fn extra_usage_that_is_off_is_left_out() {
        let output = r#"{"usage_report":{"rate_limits":{"limits":[{"kind":"weekly_all","percent":1}],"extra_usage":{"is_enabled":false,"utilization":null}}}}"#;
        let limits = answer(Program::Claude, output).unwrap();
        assert_eq!(limits, [limit(Window::Week, None, 1.0, None)]);
    }

    #[test]
    fn antigravity_reports_what_is_left_per_group() {
        let output = r#"Welcome
{
  "status": "SUCCESS",
  "command": {"data": {"groups": [
    {"name": "Gemini Models", "buckets": [
      {"window": "weekly", "remaining_fraction": 0.75, "reset_time": "2030-01-05T00:00:00Z"},
      {"window": "5h", "remaining_fraction": 1}
    ]},
    {"name": "Others", "buckets": [{"window": "weekly"}]}
  ]}}
}
"#;
        let limits = answer(Program::Antigravity, output).unwrap();
        let gemini = Some("Gemini Models");
        assert_eq!(limits[0], limit(Window::Week, gemini, 25.0, iso("2030-01-05T00:00:00Z")));
        assert_eq!(limits[1], limit(Window::FiveHours, gemini, 0.0, None));
        // Not the same as unused: the tool may leave out a zero.
        assert_eq!(limits[2].used, None);
    }

    #[test]
    fn codex_is_asked_step_by_step() {
        let folder = tempfile::tempdir().unwrap();
        let first = r#"{"id":1,"result":{}}"#;
        let note = r#"{"method":"something/changed"}"#;
        let second = r#"{"id":2,"result":{"rateLimits":{"limitId":"codex","primary":{"usedPercent":1}},"rateLimitsByLimitId":{"codex":{"limitId":"codex","limitName":null,"primary":{"usedPercent":40,"windowDurationMins":300,"resetsAt":1900000000},"secondary":{"usedPercent":83,"windowDurationMins":10080,"resetsAt":1900000001}},"extra":{"limitId":"extra","limitName":"Small","primary":{"usedPercent":5,"windowDurationMins":60,"resetsAt":null},"secondary":null}}}}"#;
        for (name, text) in [("1", first), ("2", note), ("3", second)] {
            fs::write(folder.path().join(name), format!("{text}\n")).unwrap();
        }
        let script = if cfg!(windows) {
            // `set /p` of cmd can take more than one line from a pipe.
            "powershell -NoProfile -Command \"$in = [Console]::In; $null = $in.ReadLine(); Get-Content 1; $null = $in.ReadLine(); $null = $in.ReadLine(); Get-Content 2, 3\""
        } else {
            "read a; cat 1; read a; read a; cat 2 3"
        };
        let mut command = tool(folder.path(), script);
        command.current_dir(folder.path());
        let limits = ask(command, Program::Codex, Duration::from_secs(20)).unwrap();
        let expected = [
            limit(Window::FiveHours, None, 40.0, Some(Reset::Epoch(1_900_000_000))),
            limit(Window::Week, None, 83.0, Some(Reset::Epoch(1_900_000_001))),
            limit(Window::Other, Some("Small"), 5.0, None),
        ];
        assert_eq!(limits, expected);
    }

    #[test]
    fn an_answer_without_limits_is_an_error() {
        for program in [Program::Claude, Program::Codex, Program::Antigravity] {
            for output in ["", "Please sign in\n", "{\"id\":1,\"error\":{}}\n", "{\"a\":"] {
                let result = answer(program, output);
                assert!(matches!(result, Err(Error::Usage(_))), "{program:?} {output}: {result:?}");
            }
        }
    }

    #[test]
    fn a_tool_that_hangs_is_stopped() {
        let folder = tempfile::tempdir().unwrap();
        let script = if cfg!(windows) { "ping -n 30 127.0.0.1" } else { "exec sleep 30" };
        for program in [Program::Claude, Program::Codex] {
            let start = Instant::now();
            let result = ask(tool(folder.path(), script), program, Duration::from_secs(1));
            assert!(matches!(result, Err(Error::Usage(_))));
            assert!(start.elapsed() < Duration::from_secs(10));
        }
    }

    #[test]
    fn a_tool_that_never_stops_printing_is_stopped() {
        let (tx, rx) = channel();
        for _ in 0..3 {
            tx.send(String::new()).unwrap();
        }
        assert_eq!(next_line(&rx, Instant::now()), None);
    }

    /// The login shell answers this if it does not find the tool.
    #[cfg(unix)]
    #[test]
    fn a_missing_tool_is_reported_as_such() {
        let folder = tempfile::tempdir().unwrap();
        for program in [Program::Claude, Program::Codex] {
            let result = ask(tool(folder.path(), "exit 127"), program, Duration::from_secs(20));
            assert!(matches!(result, Err(Error::NotInstalled(_))), "{result:?}");
        }
    }

    #[test]
    fn a_shell_has_no_usage() {
        assert!(matches!(usage(Program::Shell, Path::new(".")), Err(Error::Usage(_))));
    }
}
