//! Which sessions of Claude Code run on this computer, in a terminal, an editor
//! or its app. The output is documented:
//! <https://code.claude.com/docs/en/agent-view#list-sessions-as-json>

use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::usage::{hide_window, next_line, read_lines, stop, tool};
use crate::{Error, Program, Result};

const LIMIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSession {
    #[serde(rename = "sessionId")]
    pub id: String,
    #[serde(rename = "cwd")]
    pub folder: String,
    /// `busy`, `waiting` or `idle`, while the process is alive.
    status: Option<String>,
    /// Of sessions in the background.
    state: Option<String>,
    /// In milliseconds since 1970.
    pub started_at: i64,
}

impl ClaudeSession {
    /// It cannot go on without the user.
    pub fn is_waiting(&self) -> bool {
        self.status.as_deref() == Some("waiting") || self.state.as_deref() == Some("blocked")
    }

    pub fn is_busy(&self) -> bool {
        let says = |said: &Option<String>, word| said.as_deref() == Some(word);
        !self.is_waiting() && (says(&self.status, "busy") || says(&self.state, "working"))
    }
}

pub fn claude_sessions() -> Result<Vec<ClaudeSession>> {
    let mut command = tool(Program::Claude, &["agents", "--json"])?;
    hide_window(&mut command);
    let failed = |e: String| Error::Usage(e);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| failed(e.to_string()))?;
    let lines = read_lines(&mut child);
    let end = Instant::now() + LIMIT;
    let mut output = String::new();
    while let Some(line) = next_line(&lines, end) {
        output += &line;
        output.push('\n');
    }
    stop(child);
    sessions(&output).ok_or_else(|| failed("no list of sessions in the answer".into()))
}

/// Entries of a kind that is not known are left out. A login shell may print
/// something else before.
fn sessions(output: &str) -> Option<Vec<ClaudeSession>> {
    let start = output.lines().position(|line| line.trim_start().starts_with('['))?;
    let json: String = output.lines().skip(start).collect();
    let all: Vec<serde_json::Value> = serde_json::from_str(&json).ok()?;
    Some(all.into_iter().filter_map(|one| serde_json::from_value(one).ok()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_list_of_sessions() {
        let found = sessions(
            r#"Welcome
[
  {"pid": 1, "cwd": "C:\\web", "kind": "interactive", "startedAt": 5, "sessionId": "a", "status": "waiting", "waitingFor": "permission prompt"},
  {"pid": 2, "cwd": "C:\\web", "kind": "interactive", "startedAt": 5, "sessionId": "b", "status": "busy"},
  {"pid": 3, "cwd": "C:\\web", "kind": "interactive", "startedAt": 5, "sessionId": "c", "status": "idle"},
  {"id": "x", "cwd": "C:\\web", "kind": "background", "startedAt": 5, "sessionId": "d", "state": "blocked"},
  {"cwd": "C:\\web", "kind": "of another kind"}
]"#,
        )
        .unwrap();
        let states: Vec<_> =
            found.iter().map(|s| (s.id.as_str(), s.is_waiting(), s.is_busy())).collect();
        assert_eq!(
            states,
            [("a", true, false), ("b", false, true), ("c", false, false), ("d", true, false)]
        );
        assert_eq!((found[0].folder.as_str(), found[0].started_at), (r"C:\web", 5));
        assert_eq!(sessions("[]"), Some(vec![]));
        assert_eq!(sessions("error: unknown option '--json'"), None);
    }
}
