use std::path::Path;

/// Case-insensitive file systems are the default on Windows and macOS.
const CASE_INSENSITIVE: bool = cfg!(any(windows, target_os = "macos"));

/// Turns the different spellings of one folder into a single comparable key.
/// Works on the text only; it does not touch the file system.
pub fn normalize_path(raw: &str, case_insensitive: bool) -> String {
    let mut path = raw.trim().replace('\\', "/");
    if let Some(rest) = path.strip_prefix("//?/UNC/") {
        path = format!("//{rest}");
    } else if let Some(rest) = path.strip_prefix("//?/") {
        path = rest.to_owned();
    }
    let root = if path.starts_with("//") {
        "//"
    } else if path.starts_with('/') {
        "/"
    } else {
        ""
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    let key = format!("{root}{}", parts.join("/"));
    if case_insensitive { key.to_lowercase() } else { key }
}

/// Whether a normalized path starts at a root or a drive letter.
pub(crate) fn is_absolute(key: &str) -> bool {
    let b = key.as_bytes();
    key.starts_with('/')
        || (b.len() >= 2
            && b[0].is_ascii_alphabetic()
            && b[1] == b':'
            && b.get(2).is_none_or(|c| *c == b'/'))
}

/// Whether `path` is `ancestor` or lies inside it, comparing whole segments.
pub(crate) fn contains(ancestor: &str, path: &str) -> bool {
    path.strip_prefix(ancestor)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/') || ancestor.ends_with('/'))
}

/// The path as text the operating system understands. Git Bash on Windows
/// spells `C:\work` as `/c/work`.
fn native(raw: &str) -> String {
    let path = normalize_path(raw, false);
    let b = path.as_bytes();
    let git_bash = cfg!(windows)
        && b.first() == Some(&b'/')
        && b.get(1).is_some_and(u8::is_ascii_alphabetic)
        && b.get(2).is_none_or(|c| *c == b'/');
    if git_bash { format!("{}:{}", &path[1..2], &path[2..]) } else { path }
}

/// The key that identifies a folder on this system.
pub(crate) fn path_key(raw: &str) -> String {
    normalize_path(&native(raw), CASE_INSENSITIVE)
}

/// Like `path_key`, but with links resolved. Parts that do not exist are kept
/// as written. `None` if nothing on disk matches.
pub(crate) fn real_key(raw: &str) -> Option<String> {
    let path = native(raw);
    if !is_absolute(&path) {
        return None;
    }
    let path = Path::new(&path);
    path.ancestors().find_map(|dir| {
        // `C:` alone would mean the current folder on that drive.
        let real = std::fs::canonicalize(dir.join("")).ok()?;
        let full = real.join(path.strip_prefix(dir).ok()?);
        Some(path_key(&full.to_string_lossy()))
    })
}
