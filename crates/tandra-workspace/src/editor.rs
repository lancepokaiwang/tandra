use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::{Error, Result, resolve};

/// Everything that can open a project or a file. The window cannot name other
/// programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Opener {
    Vscode,
    VscodeInsiders,
    Vscodium,
    Cursor,
    Windsurf,
    Antigravity,
    Zed,
    Sublime,
    NotepadPlusPlus,
    VisualStudio,
    Intellij,
    Pycharm,
    Webstorm,
    Phpstorm,
    Goland,
    Clion,
    Rider,
    Rustrover,
    AndroidStudio,
    Xcode,
    GitBash,
    /// A terminal of the system, in the folder.
    Terminal,
    /// What the system uses for this kind of file.
    DefaultApp,
}

/// Where a program is on each system.
#[allow(dead_code, reason = "each system reads its own")]
struct Known {
    opener: Opener,
    /// Below one of the folders for programs. A `*` stands for the rest of a
    /// name, which can hold a version.
    windows: &'static [&'static str],
    mac: &'static str,
    linux: &'static [&'static str],
}

const fn known(
    opener: Opener,
    windows: &'static [&'static str],
    mac: &'static str,
    linux: &'static [&'static str],
) -> Known {
    Known { opener, windows, mac, linux }
}

#[rustfmt::skip]
const KNOWN: &[Known] = &[
    known(Opener::VscodeInsiders, &["Microsoft VS Code Insiders/Code - Insiders.exe"], "Visual Studio Code - Insiders", &["code-insiders"]),
    known(Opener::Vscodium, &["VSCodium/VSCodium.exe"], "VSCodium", &["codium"]),
    known(Opener::Cursor, &["cursor/Cursor.exe"], "Cursor", &["cursor"]),
    known(Opener::Windsurf, &["Windsurf/Windsurf.exe"], "Windsurf", &["windsurf"]),
    known(Opener::Antigravity, &["Antigravity/Antigravity.exe"], "Antigravity", &["antigravity"]),
    known(Opener::Zed, &["Zed/Zed.exe"], "Zed", &["zed", "zeditor"]),
    known(Opener::Sublime, &["Sublime Text*/sublime_text.exe"], "Sublime Text", &["subl"]),
    known(Opener::NotepadPlusPlus, &["Notepad++/notepad++.exe"], "", &[]),
    known(Opener::VisualStudio, &["Microsoft Visual Studio/*/*/Common7/IDE/devenv.exe"], "", &[]),
    known(Opener::Intellij, &["JetBrains/IntelliJ IDEA*/bin/idea64.exe", "IntelliJ IDEA*/bin/idea64.exe"], "IntelliJ IDEA", &["idea"]),
    known(Opener::Pycharm, &["JetBrains/PyCharm*/bin/pycharm64.exe", "PyCharm*/bin/pycharm64.exe"], "PyCharm", &["pycharm"]),
    known(Opener::Webstorm, &["JetBrains/WebStorm*/bin/webstorm64.exe", "WebStorm*/bin/webstorm64.exe"], "WebStorm", &["webstorm"]),
    known(Opener::Phpstorm, &["JetBrains/PhpStorm*/bin/phpstorm64.exe", "PhpStorm*/bin/phpstorm64.exe"], "PhpStorm", &["phpstorm"]),
    known(Opener::Goland, &["JetBrains/GoLand*/bin/goland64.exe", "GoLand*/bin/goland64.exe"], "GoLand", &["goland"]),
    known(Opener::Clion, &["JetBrains/CLion*/bin/clion64.exe", "CLion*/bin/clion64.exe"], "CLion", &["clion"]),
    known(Opener::Rider, &["JetBrains/JetBrains Rider*/bin/rider64.exe", "Rider*/bin/rider64.exe"], "Rider", &["rider"]),
    known(Opener::Rustrover, &["JetBrains/RustRover*/bin/rustrover64.exe", "RustRover*/bin/rustrover64.exe"], "RustRover", &["rustrover"]),
    known(Opener::AndroidStudio, &["Android/Android Studio*/bin/studio64.exe"], "Android Studio", &["studio.sh", "android-studio"]),
    known(Opener::Xcode, &[], "Xcode", &[]),
    known(Opener::GitBash, &["Git/git-bash.exe"], "", &[]),
];

/// Those that are installed, without the ones that every system has.
pub fn openers() -> Vec<Opener> {
    let vscode = command().filter(|_| !cfg!(target_os = "macos") || has_app("Visual Studio Code"));
    let mut found: Vec<_> = vscode.map(|_| Opener::Vscode).into_iter().collect();
    found.extend(KNOWN.iter().filter(|known| program(known).is_some()).map(|known| known.opener));
    found
}

/// Opens the project, and the file at `rel` if there is one.
pub fn open_in(opener: Opener, root: &Path, rel: &str) -> Result<()> {
    let path = existing(root, rel)?;
    let is_file = path.is_file();
    let missing = "the program was not found";
    let mut command = match opener {
        Opener::Vscode => return open_in_vscode(root, rel),
        Opener::DefaultApp if could_run(&path) => return Err(Error::Runs),
        Opener::DefaultApp => return start(system_open(&path), Error::Editor, missing),
        Opener::Terminal => terminal(if is_file { path.parent().unwrap_or(root) } else { &path }),
        _ => {
            let known = KNOWN.iter().find(|known| known.opener == opener);
            known.and_then(program).ok_or_else(|| Error::Editor(missing.into()))?
        }
    };
    match opener {
        Opener::Terminal => {}
        Opener::GitBash => {
            let folder = if is_file { path.parent().unwrap_or(root) } else { &path };
            let mut argument = std::ffi::OsString::from("--cd=");
            argument.push(folder);
            command.arg(argument);
        }
        // It would replace the solution that is open by the folder.
        Opener::VisualStudio if is_file => {
            command.arg("/Edit").arg(path);
        }
        Opener::NotepadPlusPlus if !is_file => {
            command.arg("-openFoldersAsWorkspace").arg(path);
        }
        Opener::NotepadPlusPlus => {
            command.arg(path);
        }
        _ => {
            command.arg(root);
            if is_file {
                command.arg(path);
            }
        }
    }
    start(command, Error::Editor, missing)
}

/// Whether the system could start this file instead of showing it.
fn could_run(path: &Path) -> bool {
    #[rustfmt::skip]
    const PROGRAMS: &[&str] = &[
        "app", "appimage", "appinstaller", "application", "appref-ms", "appx", "appxbundle", "bat",
        "chm", "cmd", "com", "command", "cpl", "desktop", "dmg", "exe", "gadget", "hta", "jar",
        "jnlp", "js", "jse", "lnk", "msc", "msi", "msix", "msixbundle", "msp", "pif", "pkg", "pl",
        "ps1", "py", "pyw", "pyz", "rb", "reg", "scpt", "scr", "sct", "settingcontent-ms", "sh",
        "url", "vbe", "vbs", "workflow", "wsc", "wsf", "wsh",
    ];
    // A link has the ending of its own name, and the file behind it has another.
    let real = std::fs::canonicalize(path).ok();
    let known = [Some(path), real.as_deref()].into_iter().flatten().any(|path| {
        // Windows leaves out dots and spaces at the end.
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        let ending = name.trim_end_matches(['.', ' ']).rsplit_once('.');
        ending.is_some_and(|(_, ending)| PROGRAMS.contains(&ending))
    });
    #[cfg(unix)]
    let known = known || {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|about| about.is_file() && about.permissions().mode() & 0o111 != 0)
    };
    known
}

/// Opens a file anywhere on this computer with the program of the system. An
/// agent can have written the link to it, so only documents and media open.
/// Everything else, which could be a program, is only shown in its folder.
pub fn open_file(path: &Path) -> Result<()> {
    const HARMLESS: &[&str] = &[
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "heic", "tif", "tiff", "txt",
        "md", "log", "csv", "json", "pdf", "docx", "xlsx", "pptx", "mp4", "mov", "webm", "mkv",
        "avi", "mp3", "wav", "m4a", "flac", "ogg",
    ];
    let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase());
    if path.is_file() && extension.is_some_and(|e| HARMLESS.contains(&e.as_str())) {
        absolute(path)?;
        return start(system_open(path), Error::FileManager, "no program was found");
    }
    reveal_file(path)
}

/// Shows any file or folder of this computer in its place.
pub fn reveal_file(path: &Path) -> Result<()> {
    absolute(path)?;
    let path = path.components().collect::<PathBuf>();
    start(reveal(&path, path.is_dir()), Error::FileManager, "no file manager was found")
}

fn absolute(path: &Path) -> Result<()> {
    let text = path.to_string_lossy();
    if !path.is_absolute() || crate::files::is_network(path) || text.contains('"') {
        return Err(Error::Outside);
    }
    if path.exists() { Ok(()) } else { Err(Error::NotFound) }
}

#[cfg(windows)]
fn program(known: &Known) -> Option<Command> {
    let folder = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let local = folder("LOCALAPPDATA");
    let places = [
        local.as_ref().map(|local| local.join("Programs")),
        folder("ProgramFiles"),
        folder("ProgramFiles(x86)"),
        local,
    ];
    let files = places.into_iter().flatten().flat_map(|place| {
        known.windows.iter().filter_map(move |pattern| find_program(&place, pattern))
    });
    files.into_iter().next().map(Command::new)
}

/// Of several versions, the last one by name.
#[cfg(windows)]
fn find_program(place: &Path, pattern: &str) -> Option<PathBuf> {
    let Some((part, rest)) = pattern.split_once('/') else {
        return Some(place.join(pattern)).filter(|file| file.is_file());
    };
    let Some(start) = part.strip_suffix('*') else {
        return find_program(&place.join(part), rest);
    };
    let mut names: Vec<_> = std::fs::read_dir(place)
        .ok()?
        .flatten()
        .map(|entry| entry.file_name())
        .filter(|name| name.to_string_lossy().starts_with(start))
        .collect();
    names.sort();
    names.iter().rev().find_map(|name| find_program(&place.join(name), rest))
}

#[cfg(windows)]
fn has_app(_name: &str) -> bool {
    true
}

#[cfg(target_os = "macos")]
fn has_app(name: &str) -> bool {
    let app = format!("{name}.app");
    let own = std::env::home_dir().map(|home| home.join("Applications"));
    let places = [Some(PathBuf::from("/Applications")), own];
    places.into_iter().flatten().any(|place| place.join(&app).exists())
}

#[cfg(target_os = "macos")]
fn program(known: &Known) -> Option<Command> {
    (!known.mac.is_empty() && has_app(known.mac)).then(|| {
        let mut command = Command::new("open");
        command.args(["-a", known.mac]);
        command
    })
}

#[cfg(all(unix, not(target_os = "macos")))]
fn has_app(_name: &str) -> bool {
    true
}

#[cfg(all(unix, not(target_os = "macos")))]
fn program(known: &Known) -> Option<Command> {
    first_of(&std::env::var_os("PATH")?, known.linux).map(Command::new)
}

/// The first of these programs that is in one of the folders of `path`.
#[cfg(all(unix, not(target_os = "macos")))]
fn first_of<'a>(path: &std::ffi::OsStr, names: &[&'a str]) -> Option<&'a str> {
    use std::os::unix::fs::PermissionsExt;
    let folders: Vec<_> = std::env::split_paths(path).collect();
    let runs = |file: PathBuf| {
        file.metadata()
            .is_ok_and(|about| about.is_file() && about.permissions().mode() & 0o111 != 0)
    };
    names.iter().copied().find(|name| folders.iter().any(|folder| runs(folder.join(name))))
}

#[cfg(windows)]
fn terminal(folder: &Path) -> Command {
    let path = crate::terminal::search_path();
    if let Some(windows_terminal) = find_in(&path, &["wt.exe"]) {
        let mut command = Command::new(windows_terminal);
        // It splits its arguments at semicolons.
        command.arg("-d").arg(folder.to_string_lossy().replace(';', r"\;"));
        return command;
    }
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    let mut command = Command::new("powershell.exe");
    command.arg("-NoLogo").current_dir(folder).creation_flags(CREATE_NEW_CONSOLE);
    command
}

#[cfg(target_os = "macos")]
fn terminal(folder: &Path) -> Command {
    let mut command = Command::new("open");
    command.args(["-a", "Terminal"]).arg(folder);
    command
}

#[cfg(all(unix, not(target_os = "macos")))]
fn terminal(folder: &Path) -> Command {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let own = std::env::var("TERMINAL").unwrap_or_default();
    let mut command = Command::new(terminal_name(&path, &own));
    command.current_dir(folder);
    command
}

/// What the user has chosen, or else the first one that is there.
#[cfg(all(unix, not(target_os = "macos")))]
fn terminal_name<'a>(path: &std::ffi::OsStr, own: &'a str) -> &'a str {
    const COMMON: &[&str] = &[
        "x-terminal-emulator",
        "gnome-terminal",
        "kgx",
        "ptyxis",
        "konsole",
        "xfce4-terminal",
        "mate-terminal",
        "tilix",
        "kitty",
        "alacritty",
        "ghostty",
        "foot",
        "xterm",
    ];
    let own = (!own.is_empty() && first_of(path, &[own]).is_some()).then_some(own);
    own.or_else(|| first_of(path, COMMON)).unwrap_or("x-terminal-emulator")
}

#[cfg(windows)]
fn system_open(path: &Path) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("explorer.exe");
    let mut argument = std::ffi::OsString::from("\"");
    argument.push(path.components().collect::<PathBuf>());
    argument.push("\"");
    command.raw_arg(argument);
    command
}

#[cfg(target_os = "macos")]
fn system_open(path: &Path) -> Command {
    let mut command = Command::new("open");
    command.arg(path);
    command
}

#[cfg(all(unix, not(target_os = "macos")))]
fn system_open(path: &Path) -> Command {
    let mut command = Command::new("xdg-open");
    command.arg(path);
    command
}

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
    first_of(&std::env::var_os("PATH")?, &["code"]).map(Command::new)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_program_is_found_whatever_its_version() {
        let dir = tempfile::tempdir().unwrap();
        let bin = |version: &str| dir.path().join("JetBrains").join(version).join("bin");
        for version in ["PyCharm 2025.1", "PyCharm 2026.2", "WebStorm 2026.1"] {
            std::fs::create_dir_all(bin(version)).unwrap();
        }
        let old = bin("PyCharm 2025.1").join("pycharm64.exe");
        std::fs::write(&old, "").unwrap();
        let pattern = "JetBrains/PyCharm*/bin/pycharm64.exe";
        assert_eq!(find_program(dir.path(), pattern), Some(old));
        let new = bin("PyCharm 2026.2").join("pycharm64.exe");
        std::fs::write(&new, "").unwrap();
        assert_eq!(find_program(dir.path(), pattern), Some(new));
        assert_eq!(find_program(dir.path(), "JetBrains/GoLand*/bin/goland64.exe"), None);
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn only_programs_that_are_there_are_offered() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().as_os_str();
        assert_eq!(first_of(path, &["code"]), None);
        std::fs::write(dir.path().join("code"), "").unwrap();
        assert_eq!(first_of(path, &["code"]), None, "it cannot run");
        for name in ["code", "konsole", "mine"] {
            std::fs::write(dir.path().join(name), "").unwrap();
            let rights = std::fs::Permissions::from_mode(0o755);
            std::fs::set_permissions(dir.path().join(name), rights).unwrap();
        }
        assert_eq!(first_of(path, &["code"]), Some("code"));
        assert_eq!(terminal_name(path, ""), "konsole");
        assert_eq!(terminal_name(path, "mine"), "mine");
        assert_eq!(terminal_name(path, "gone"), "konsole");
    }

    #[test]
    fn only_full_paths_of_this_computer_are_opened() {
        assert!(matches!(open_file(Path::new("a.txt")), Err(Error::Outside)));
        assert!(matches!(reveal_file(Path::new("//server/share/a.txt")), Err(Error::Outside)));
        let gone = std::env::temp_dir().join("tandra-has-no-such-file.txt");
        assert!(matches!(open_file(&gone), Err(Error::NotFound)));
    }
}
