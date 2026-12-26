//! Whether the user is signed in to each tool, as the tool itself says.

use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::usage::{hide_window, next_line, read_lines, stop, tool};
use crate::{Error, Program, Result};

const LIMIT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Account {
    NotInstalled,
    SignedOut,
    SignedIn,
    /// The tool has not given an answer that is understood.
    Unknown,
}

/// The words that let the tool sign the user in or out.
pub(crate) fn sign_args(program: Program, sign_in: bool) -> Result<&'static [&'static str]> {
    Ok(match (program, sign_in) {
        (Program::Claude, true) => &["auth", "login"],
        (Program::Claude, false) => &["auth", "logout"],
        (Program::Codex | Program::Antigravity, true) => &["login"],
        (Program::Codex | Program::Antigravity, false) => &["logout"],
        (Program::Shell, _) => return Err(Error::Terminal("a shell has no account".into())),
    })
}

/// Antigravity has no command that only says this, but it lists its models only
/// for those who are signed in. `folder` should be an empty one.
pub fn account(program: Program, folder: &Path) -> Account {
    let args: &[&str] = match program {
        Program::Claude => &["auth", "status"],
        Program::Codex => &["login", "status"],
        Program::Antigravity => &["models"],
        Program::Shell => return Account::Unknown,
    };
    match run(program, args, folder) {
        Err(Error::NotInstalled(_)) => Account::NotInstalled,
        Err(_) => Account::Unknown,
        Ok((code, output)) => read(program, code, &output),
    }
}

fn run(program: Program, args: &[&str], folder: &Path) -> Result<(Option<i32>, String)> {
    let mut command = tool(program, args)?;
    hide_window(&mut command);
    let mut child = command
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let lines = read_lines(&mut child);
    let end = Instant::now() + LIMIT;
    let mut output = String::new();
    while let Some(line) = next_line(&lines, end) {
        output += &line;
    }
    Ok((stop(child).and_then(|status| status.code()), output))
}

fn read(program: Program, code: Option<i32>, output: &str) -> Account {
    // What a login shell answers if it does not find the tool.
    if cfg!(unix) && code == Some(127) {
        return Account::NotInstalled;
    }
    if program == Program::Claude {
        // A login shell may print something first.
        let answer = output.find('{').and_then(|at| {
            let mut values = serde_json::Deserializer::from_str(&output[at..]).into_iter::<Value>();
            values.next()?.ok()
        });
        return match answer.and_then(|answer| answer["loggedIn"].as_bool()) {
            Some(true) => Account::SignedIn,
            Some(false) => Account::SignedOut,
            None => Account::Unknown,
        };
    }
    match code {
        Some(0) => Account::SignedIn,
        Some(_) => Account::SignedOut,
        None => Account::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_says_it_in_json_and_the_others_with_their_exit_code() {
        let claude = |output| read(Program::Claude, Some(0), output);
        assert_eq!(claude("Welcome\n{\"loggedIn\": true}\n"), Account::SignedIn);
        assert_eq!(claude("{\"loggedIn\": false}"), Account::SignedOut);
        assert_eq!(claude("error: unknown command"), Account::Unknown);
        assert_eq!(read(Program::Codex, Some(0), ""), Account::SignedIn);
        assert_eq!(read(Program::Codex, Some(1), ""), Account::SignedOut);
        assert_eq!(read(Program::Antigravity, None, ""), Account::Unknown);
    }

    #[test]
    fn a_shell_has_no_account() {
        assert!(sign_args(Program::Shell, true).is_err());
        assert_eq!(sign_args(Program::Claude, true).unwrap(), ["auth", "login"]);
    }
}
