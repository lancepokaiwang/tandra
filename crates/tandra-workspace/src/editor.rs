use std::path::Path;
use std::process::{Command, Stdio};

use crate::{Error, Result};

pub fn open_in_vscode(root: &Path) -> Result<()> {
    if !root.is_dir() {
        return Err(Error::NotFound);
    }
    let missing = || Error::Editor("VS Code was not found".into());
    let mut child = command()
        .ok_or_else(missing)?
        .arg(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => missing(),
            _ => Error::Editor(e.to_string()),
        })?;
    // Collects the process when it ends, so that none is left behind on Unix.
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// Starts `Code.exe` itself instead of `code.cmd`, because a batch file would
/// interpret special characters in the folder's name.
#[cfg(windows)]
fn command() -> Option<Command> {
    let script = crate::find_in_path("code.cmd")?;
    let program = script.parent()?.parent()?.join("Code.exe");
    program.is_file().then(|| Command::new(program))
}

#[cfg(target_os = "macos")]
fn command() -> Option<Command> {
    let mut command = Command::new("open");
    command.args(["-a", "Visual Studio Code"]);
    Some(command)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn command() -> Option<Command> {
    Some(Command::new("code"))
}

#[cfg(windows)]
pub(crate) fn find_in_path(name: &str) -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        // Programs from the Microsoft Store are links that cannot be followed.
        .find(|file| file.symlink_metadata().is_ok())
}
