//! Which copy of a tool is used here, and its version.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::terminal::cli_name;
use crate::usage::{hide_window, next_line, read_lines, stop};
use crate::{Error, Program, Result};

const LIMIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Installed {
    pub path: Option<String>,
    /// `None` if the tool gave no answer in time.
    pub version: Option<String>,
}

pub fn installed_tool(program: Program, folder: &Path) -> Result<Installed> {
    let name = cli_name(program).ok_or(Error::NotFound)?;
    #[cfg(windows)]
    {
        let names = [format!("{name}.exe"), format!("{name}.cmd")];
        let path = crate::terminal::search_path();
        let file =
            crate::find_in(&path, &[&names[0], &names[1]]).ok_or(Error::NotInstalled(name))?;
        let mut command = crate::terminal::std_command(&file);
        command.arg("--version").current_dir(folder);
        let (_, lines) = ask(command, LIMIT)?;
        let path = Some(file.to_string_lossy().into_owned());
        Ok(Installed { path, version: version(&lines) })
    }
    #[cfg(unix)]
    {
        let mut command = Command::new(crate::terminal::line_shell());
        crate::appimage::leave_std(&mut command);
        let line = format!("command -v {name} && exec {name} --version");
        command.args(["-l", "-i", "-c", &line]).current_dir(folder);
        let (code, lines) = ask(command, LIMIT)?;
        // Without the tool, `command` fails and says nothing. A slow shell has
        // no code, because it was stopped.
        let found = Installed {
            path: lines.iter().find(|line| line.starts_with('/')).cloned(),
            version: version(&lines).filter(|line| !line.starts_with('/')),
        };
        let missing = found.path.is_none() && code.is_some_and(|code| code != 0);
        if missing { Err(Error::NotInstalled(name)) } else { Ok(found) }
    }
}

/// The exit code and the lines that say something.
fn ask(mut command: Command, limit: Duration) -> Result<(Option<i32>, Vec<String>)> {
    hide_window(&mut command);
    let mut child =
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let lines = read_lines(&mut child);
    let end = Instant::now() + limit;
    let mut said = Vec::new();
    while let Some(line) = next_line(&lines, end) {
        let line = line.trim();
        if !line.is_empty() {
            said.push(line.to_owned());
        }
    }
    Ok((stop(child).and_then(|status| status.code()), said))
}

/// A tool may print something else before, but hardly a whole page.
fn version(lines: &[String]) -> Option<String> {
    const LONGEST: usize = 80;
    let line = lines.last().filter(|line| line.contains(|c: char| c.is_ascii_digit()))?;
    Some(line.chars().take(LONGEST).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::tests::tool;

    #[test]
    fn the_version_is_the_last_thing_that_a_tool_says() {
        let dir = tempfile::tempdir().unwrap();
        let script = "echo Welcome\necho 2.1.5 (Made up)\necho.";
        let script = if cfg!(windows) { script } else { "echo Welcome; echo '2.1.5 (Made up)'" };
        let (code, lines) = ask(tool(dir.path(), script), Duration::from_secs(20)).unwrap();
        assert_eq!((code, version(&lines).as_deref()), (Some(0), Some("2.1.5 (Made up)")));
        assert_eq!(version(&["No such option".into()]), None);
        assert_eq!(version(&[]), None);
    }

    #[test]
    fn a_tool_that_says_nothing_is_given_up() {
        let dir = tempfile::tempdir().unwrap();
        let start = Instant::now();
        let script = if cfg!(windows) { "ping -n 30 127.0.0.1 >nul" } else { "exec sleep 30" };
        let (_, lines) = ask(tool(dir.path(), script), Duration::from_millis(500)).unwrap();
        assert_eq!(version(&lines), None);
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_shell_has_no_version() {
        assert!(installed_tool(Program::Shell, Path::new(".")).is_err());
    }
}
