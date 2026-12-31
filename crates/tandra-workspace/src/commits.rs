//! The history of a repository. Everything here only reads.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;

use serde::Serialize;

use crate::files::data_url;
use crate::git::{cut, empty_tree, ok, run, run_with, text};
use crate::{ChangeKind, Diff, Error, FileChange, Preview, Result};

/// More files than this make the window slow.
const MOST_CHANGES: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Commit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    /// When it was written, in ISO 8601.
    pub at: String,
    pub subject: String,
    /// The branches that are here: the current one, other local ones, and then
    /// those that they follow.
    pub refs: Vec<String>,
    /// Whether this one is checked out.
    pub head: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommitLog {
    /// Stays the same until a branch moves.
    pub state: String,
    /// Each one comes before its parents.
    pub commits: Vec<Commit>,
    pub more: bool,
}

struct Branch {
    hash: String,
    name: String,
    rank: u8,
}

/// The newest `limit` commits of the branch that is checked out, or of all local
/// ones and those that they follow. `None` if that is what `known` stands for.
/// The window asks every second, so the commits are only read when they change.
pub fn git_history(
    root: &Path,
    all: bool,
    limit: usize,
    known: Option<&str>,
) -> Result<Option<CommitLog>> {
    let format = "--format=%(HEAD)%00%(objectname)%00%(refname)%00%(upstream)";
    let refs = ok(run(root, &["for-each-ref", format, "refs/heads", "refs/remotes"])?)?;
    // Asked together, because each call takes time. Before the first commit
    // there is no hash.
    let places = text(&run(root, &["rev-parse", "--git-path", "shallow", "HEAD^{commit}"])?);
    let mut places = places.lines();
    // Where a shallow clone ends. It moves when older commits are fetched.
    let end = places.next().and_then(|path| std::fs::read(root.join(path)).ok());
    let head = places.next().filter(|hash| check_hash(hash).is_ok()).unwrap_or_default();
    let branches = branches(&refs);
    let state = {
        let mut hasher = DefaultHasher::new();
        (all, limit, head, end).hash(&mut hasher);
        for Branch { hash, name, rank } in &branches {
            (hash, name, rank).hash(&mut hasher);
        }
        format!("{:016x}", hasher.finish())
    };
    if known == Some(state.as_str()) {
        return Ok(None);
    }
    let mut tips: Vec<&str> = vec![head];
    if all {
        tips.extend(branches.iter().map(|branch| branch.hash.as_str()));
    }
    tips.retain(|tip| !tip.is_empty());
    if tips.is_empty() {
        return Ok(Some(CommitLog { state, commits: Vec::new(), more: false }));
    }
    let count = format!("--max-count={}", limit.saturating_add(1));
    let args = [
        "log",
        "--stdin",
        "--topo-order",
        &count,
        // The settings could ask for it, and it runs a program.
        "--no-show-signature",
        "--no-color",
        "--encoding=UTF-8",
        "-z",
        "--format=%H%x00%P%x00%an%x00%aI%x00%s",
    ];
    // There can be more branches than fit into a command line.
    let list = ok(run_with(root, &args, Some(&tips.join("\n")))?)?;
    let fields: Vec<&str> = list.split('\0').collect();
    let mut commits: Vec<Commit> = fields
        .as_chunks::<5>()
        .0
        .iter()
        .map(|f| Commit {
            hash: f[0].to_owned(),
            parents: f[1].split_whitespace().map(str::to_owned).collect(),
            author: f[2].to_owned(),
            at: f[3].to_owned(),
            subject: f[4].to_owned(),
            refs: branches.iter().filter(|b| b.hash == f[0]).map(|b| b.name.clone()).collect(),
            head: f[0] == head,
        })
        .collect();
    let more = commits.len() > limit;
    commits.truncate(limit);
    Ok(Some(CommitLog { state, commits, more }))
}

/// The local branches, and the remote ones that they follow, in the order in
/// which they are shown.
fn branches(refs: &str) -> Vec<Branch> {
    let lines: Vec<Vec<&str>> = refs
        .lines()
        .map(|line| line.split('\0').collect())
        .filter(|f: &Vec<_>| f.len() == 4)
        .collect();
    let mut found: Vec<Branch> = lines
        .iter()
        .filter_map(|f| {
            let (name, rank) = if let Some(name) = f[2].strip_prefix("refs/heads/") {
                (name, u8::from(f[0] != "*"))
            } else {
                let followed = lines.iter().any(|other| other[3] == f[2]);
                (f[2].strip_prefix("refs/remotes/").filter(|_| followed)?, 2)
            };
            Some(Branch { hash: f[1].to_owned(), name: name.to_owned(), rank })
        })
        .collect();
    found.sort_by(|a, b| (a.rank, &a.name).cmp(&(b.rank, &b.name)));
    found
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommitDetails {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub at: String,
    /// All of it, with the subject.
    pub message: String,
    /// Compared with the first parent. Their paths start at the repository.
    pub changes: Vec<FileChange>,
    /// How many there are, because `changes` has a limit.
    pub total: usize,
}

pub fn git_commit(root: &Path, hash: &str) -> Result<CommitDetails> {
    check_hash(hash)?;
    let args = [
        "log",
        "--max-count=1",
        "--no-show-signature",
        "--no-color",
        "--encoding=UTF-8",
        "--format=%H%x00%P%x00%an%x00%aI%x00%B",
        hash,
        "--",
    ];
    let out = ok(run(root, &args)?)?;
    let fields: Vec<&str> = out.splitn(5, '\0').collect();
    let [hash, parents, author, at, message] = fields[..] else {
        return Err(Error::NotFound);
    };
    let base = base(root, hash)?;
    let compare =
        |renames| run(root, &["diff-tree", "-r", "-z", renames, "--name-status", &base, hash]);
    // Finding renames needs the files, which a partial clone may not have.
    let list = ok(compare("-M")?).or_else(|_| ok(compare("--no-renames")?))?;
    let mut changes = parse_changes(&list);
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    let total = changes.len();
    changes.truncate(MOST_CHANGES);
    Ok(CommitDetails {
        hash: hash.to_owned(),
        parents: parents.split_whitespace().map(str::to_owned).collect(),
        author: author.to_owned(),
        at: at.to_owned(),
        message: message.trim_end().to_owned(),
        changes,
        total,
    })
}

/// What a commit has changed in one file. The paths start at the repository.
pub fn commit_diff(root: &Path, hash: &str, path: &str, old_path: Option<&str>) -> Result<Diff> {
    check_hash(hash)?;
    let base = base(root, hash)?;
    let specs: Vec<String> = [Some(path), old_path]
        .into_iter()
        .flatten()
        .map(|p| format!(":(top,literal){p}"))
        .collect();
    let mut args =
        vec!["diff-tree", "-p", "-M", "--no-ext-diff", "--no-textconv", "--no-color", &base, hash];
    args.push("--");
    args.extend(specs.iter().map(String::as_str));
    Ok(cut(ok(run(root, &args)?)?))
}

/// A picture as a commit has left it, or as it was before. `None` if it was not
/// there.
pub fn commit_picture(
    root: &Path,
    hash: &str,
    path: &str,
    before: bool,
) -> Result<Option<Preview>> {
    check_hash(hash)?;
    let at = if before { base(root, hash)? } else { hash.to_owned() };
    let out = run(root, &["cat-file", "blob", &format!("{at}:{path}")])?;
    Ok(if out.status.success() { data_url(path, &out.stdout) } else { None })
}

/// Anything else could be an option for git.
fn check_hash(hash: &str) -> Result<()> {
    let whole = matches!(hash.len(), 40 | 64) && hash.bytes().all(|b| b.is_ascii_hexdigit());
    if whole { Ok(()) } else { Err(Error::NotFound) }
}

/// What a commit is compared with: its first parent, or nothing at all.
fn base(root: &Path, hash: &str) -> Result<String> {
    let args = ["rev-list", "--parents", "--max-count=1", hash, "--"];
    let line = ok(run(root, &args)?)?;
    match line.split_whitespace().nth(1) {
        Some(parent) => Ok(parent.to_owned()),
        None => empty_tree(root),
    }
}

/// Entries are a letter and a path, and a rename has its old path first.
fn parse_changes(list: &str) -> Vec<FileChange> {
    let mut changes = Vec::new();
    let mut fields = list.split('\0');
    while let (Some(code), Some(path)) = (fields.next(), fields.next()) {
        let change =
            |path: &str, old_path, kind| FileChange { path: path.to_owned(), old_path, kind };
        changes.push(match code.chars().next() {
            Some('R') => {
                let Some(new) = fields.next() else { break };
                change(new, Some(path.to_owned()), ChangeKind::Renamed)
            }
            Some('A') => change(path, None, ChangeKind::Added),
            Some('D') => change(path, None, ChangeKind::Deleted),
            _ => change(path, None, ChangeKind::Modified),
        });
    }
    changes
}
