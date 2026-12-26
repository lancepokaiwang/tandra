use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::{Error, Result, resolve};

/// Opens the project, and also the file at `rel` if there is one.
pub fn open_in_vscode(root: &Path, rel: &str) -> Result<()> {
    let path = existing(root, rel)?;
    let missing = "VS Code was not found";
    let mut command = command().ok_or_else(|| Error::Editor(missing.into()))?;
    command.arg(root);
    if path.is_file() {
        command.arg(path);
    }
    start(command, Error::Editor, missing)
}

/// Shows the project's folder, or the place of `rel` inside it.
pub fn show_in_file_manager(root: &Path, rel: &str) -> Result<()> {
    let path = existing(root, rel)?;
    start(reveal(&path, rel.is_empty()), Error::FileManager, "no file manager was found")
}

/// Checks the path like `resolve`, but keeps the form that other programs
/// understand: on Windows a resolved path starts with `\\?\`.
fn existing(root: &Path, rel: &str) -> Result<PathBuf> {
    resolve(root, rel)?;
    Ok(rel.split('/').filter(|part| !part.is_empty()).fold(root.to_owned(), |p, n| p.join(n)))
}

fn start(mut command: Command, error: fn(String) -> Error, not_found: &str) -> Result<()> {
    crate::appimage::leave_std(&mut command);
    let mut child =
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(
            |e| match e.kind() {
                std::io::ErrorKind::NotFound => error(not_found.into()),
                _ => error(e.to_string()),
            },
        )?;
    // `open` always starts, and only its result says whether it found the app.
    if cfg!(target_os = "macos") {
        return if child.wait()?.success() { Ok(()) } else { Err(error(not_found.into())) };
    }
    // Collects the process when it ends, so that none is left behind on Unix.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(windows)]
fn reveal(path: &Path, is_root: bool) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("explorer.exe");
    // Explorer splits at commas unless there are quotes, and wants them around
    // the path only.
    let mut argument = std::ffi::OsString::from(if is_root { "\"" } else { "/select,\"" });
    argument.push(path);
    argument.push("\"");
    command.raw_arg(argument);
    command
}

#[cfg(target_os = "macos")]
fn reveal(path: &Path, is_root: bool) -> Command {
    let mut command = Command::new("open");
    if !is_root {
        command.arg("-R");
    }
    command.arg(path);
    command
}

/// There is no common way to select a file here, so this opens its folder.
#[cfg(all(unix, not(target_os = "macos")))]
fn reveal(path: &Path, is_root: bool) -> Command {
    let mut command = Command::new("xdg-open");
    command.arg(if is_root { path } else { path.parent().unwrap_or(path) });
    command
}

/// Starts `Code.exe` itself instead of `code.cmd`, because a batch file would
/// interpret special characters in the folder's name.
#[cfg(windows)]
fn command() -> Option<Command> {
    let script = find_in(&std::env::var_os("PATH")?, &["code.cmd"])?;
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

/// The first of `names` in the folders of `path`, which has the form of PATH.
#[cfg(windows)]
pub(crate) fn find_in(path: &std::ffi::OsStr, names: &[&str]) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        // Programs from the Microsoft Store are links that cannot be followed.
        .find(|file| file.symlink_metadata().is_ok())
}
