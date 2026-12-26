//! Reads the state of a repository through the installed `git`.

use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde::Serialize;

use crate::files::{check_relative, resolve};
use crate::{Error, Result};

const DIFF_LIMIT: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
    /// A repository or worktree of its own that lies inside this one.
    Repository,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileChange {
    /// Relative to the project, with `/` between the parts.
    pub path: String,
    pub old_path: Option<String>,
    pub kind: ChangeKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GitStatus {
    /// `None` when no branch is checked out.
    pub branch: Option<String>,
    pub changes: Vec<FileChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Diff {
    pub text: String,
    pub truncated: bool,
}

/// Changes since the last commit, or `None` if the project is not in a
/// repository. In a larger repository, only this folder counts.
pub fn git_status(root: &Path) -> Result<Option<GitStatus>> {
    let out = run(root, &["rev-parse", "--show-prefix"])?;
    if !out.status.success() {
        let message = String::from_utf8_lossy(&out.stderr);
        if message.contains("not a git repository") {
            return Ok(None);
        }
        return Err(Error::Git(message.trim().to_owned()));
    }
    let prefix = text(&out).trim_end_matches(['\r', '\n']).to_owned();
    let branch = text(&run(root, &["symbolic-ref", "--short", "-q", "HEAD"])?).trim().to_owned();
    let list = ok(run(
        root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--renames", "--", "."],
    )?)?;
    let mut changes = parse_status(&list, &prefix);
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Some(GitStatus { branch: Some(branch).filter(|b| !b.is_empty()), changes }))
}

/// Entries are `XY path`, and a rename is followed by its old path. Paths start
/// at the top of the repository.
fn parse_status(list: &str, prefix: &str) -> Vec<FileChange> {
    let inside = |path: &str| path.strip_prefix(prefix).map(|p| p.trim_end_matches('/').to_owned());
    let mut changes = Vec::new();
    let mut fields = list.split('\0');
    while let Some(entry) = fields.next() {
        let Some((code, path)) = entry.split_at_checked(3) else { continue };
        let code = &code[..2];
        let old = if code.contains(['R', 'C']) { fields.next() } else { None };
        let kind = match code {
            // Files are listed one by one, except in another repository.
            "??" if path.ends_with('/') => ChangeKind::Repository,
            "??" => ChangeKind::Untracked,
            "DD" | "AA" => ChangeKind::Conflicted,
            c if c.contains('U') => ChangeKind::Conflicted,
            c if c.contains('R') => ChangeKind::Renamed,
            c if c.contains('D') => ChangeKind::Deleted,
            c if c.contains(['A', 'C']) => ChangeKind::Added,
            _ => ChangeKind::Modified,
        };
        if let Some(path) = inside(path) {
            let old_path = old.filter(|_| kind == ChangeKind::Renamed).and_then(inside);
            changes.push(FileChange { path, old_path, kind });
        }
    }
    changes
}

/// What changed in one file since the last commit, staged or not. A file that
/// git does not know yet counts as entirely new.
pub fn git_diff(root: &Path, path: &str, old_path: Option<&str>) -> Result<Diff> {
    for p in [Some(path), old_path].into_iter().flatten() {
        check_relative(p)?;
        // A deleted file cannot be resolved, and that is fine.
        match resolve(root, p) {
            Err(Error::NotFound) | Ok(_) => {}
            Err(e) => return Err(e),
        }
    }
    let literal = |p: &str| format!(":(literal){p}");
    let spec = literal(path);
    let known = ok(run(root, &["ls-files", "-z", "--", &spec])?)?;
    let head = run(root, &["rev-parse", "-q", "--verify", "HEAD"])?;
    let base = if head.status.success() {
        "HEAD".to_owned()
    } else {
        // Before the first commit, compare with the empty tree.
        ok(run(root, &["hash-object", "-t", "tree", "--stdin"])?)?.trim().to_owned()
    };
    let mut args = vec!["diff", "--no-ext-diff", "--no-textconv", "--no-color"];
    let old = old_path.map(literal);
    let tracked = !known.is_empty()
        || (base == "HEAD" && !ok(run(root, &["ls-tree", "-z", "HEAD", "--", path])?)?.is_empty());
    let out = if tracked {
        args.extend(["-M", &base, "--", &spec]);
        args.extend(old.as_deref());
        ok(run(root, &args)?)?
    } else {
        args.extend(["--no-index", "--", "/dev/null", path]);
        let out = run(root, &args)?;
        // Here 1 means differences, but also a path that cannot be read.
        if out.status.code() == Some(1) && !out.stdout.is_empty() { text(&out) } else { ok(out)? }
    };
    Ok(cut(out))
}

fn cut(mut text: String) -> Diff {
    let truncated = text.len() > DIFF_LIMIT;
    if truncated {
        let end = text.as_bytes()[..DIFF_LIMIT].iter().rposition(|b| *b == b'\n');
        text.truncate(end.map_or(0, |i| i + 1));
    }
    Diff { text, truncated }
}

/// Whether the project is in a repository that is connected to another one.
pub(crate) fn has_remote(root: &Path) -> Result<bool> {
    let out = run(root, &["remote"])?;
    if String::from_utf8_lossy(&out.stderr).contains("not a git repository") {
        return Ok(false);
    }
    Ok(!ok(out)?.trim().is_empty())
}

/// Settings in a repository can name programs to run. The flags here and in
/// `git_diff` switch off the monitor and the diff programs, because looking at
/// a project should not start them. Content filters such as Git LFS still run:
/// without them git would report wrong changes. `--no-optional-locks` keeps out of the way of an agent's own git.
fn run(root: &Path, args: &[&str]) -> Result<Output> {
    let mut command = Command::new("git");
    crate::appimage::leave_std(&mut command);
    command
        .current_dir(root)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"])
        // Larger files count as binary, so git does not compare their lines.
        .args(["-c", "core.bigFileThreshold=10m"])
        .args(args)
        .env("LC_ALL", "C")
        // A partial clone would fetch missing objects, through a command from
        // its settings. Older versions of git only know the second variable.
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "none")
        .stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.output().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound if root.is_dir() => Error::Git("git is not installed".into()),
        _ => e.into(),
    })
}

fn text(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn ok(out: Output) -> Result<String> {
    if out.status.success() {
        return Ok(text(&out));
    }
    Err(Error::Git(String::from_utf8_lossy(&out.stderr).trim().to_owned()))
}
