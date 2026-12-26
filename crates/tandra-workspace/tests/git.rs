use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use tandra_workspace::{
    ChangeKind, FileChange, Preview, find_repositories, git_diff, git_status, old_picture,
    repositories,
};
use tempfile::TempDir;

/// Brings its own identity, because not every computer has one set.
fn run_git(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .current_dir(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false"])
        .args(args)
        .output()
        .unwrap()
}

fn git(dir: &Path, args: &[&str]) {
    let out = run_git(dir, args);
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

fn repo() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q", "-b", "main"]);
    git(dir.path(), &["config", "core.autocrlf", "false"]);
    dir
}

fn commit_all(dir: &Path) {
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", "x"]);
}

fn change(path: &str, kind: ChangeKind) -> FileChange {
    FileChange { path: path.into(), old_path: None, kind }
}

#[test]
fn plain_folder_has_no_status() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(git_status(dir.path()).unwrap(), None);
}

#[test]
fn reports_every_kind_of_change() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("old name.txt"), "one\ntwo\nthree\nfour\n").unwrap();
    fs::write(p.join("修改.txt"), "a\n").unwrap();
    fs::write(p.join("gone.txt"), "a\n").unwrap();
    commit_all(p);
    git(p, &["mv", "old name.txt", "新 名稱.txt"]);
    fs::write(p.join("修改.txt"), "b\n").unwrap();
    fs::remove_file(p.join("gone.txt")).unwrap();
    fs::write(p.join("staged.txt"), "a\n").unwrap();
    git(p, &["add", "staged.txt"]);
    fs::create_dir(p.join("dir")).unwrap();
    fs::write(p.join("dir").join("new file.txt"), "a\n").unwrap();
    let status = git_status(p).unwrap().unwrap();
    assert_eq!(status.branch.as_deref(), Some("main"));
    let mut expected = vec![
        change("dir/new file.txt", ChangeKind::Untracked),
        change("gone.txt", ChangeKind::Deleted),
        change("staged.txt", ChangeKind::Added),
        change("修改.txt", ChangeKind::Modified),
        FileChange {
            path: "新 名稱.txt".into(),
            old_path: Some("old name.txt".into()),
            kind: ChangeKind::Renamed,
        },
    ];
    expected.sort_by(|a, b| a.path.cmp(&b.path));
    assert_eq!(status.changes, expected);
}

#[test]
fn reports_conflicts() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("a.txt"), "base\n").unwrap();
    commit_all(p);
    git(p, &["switch", "-q", "-c", "other"]);
    fs::write(p.join("a.txt"), "other\n").unwrap();
    commit_all(p);
    git(p, &["switch", "-q", "main"]);
    fs::write(p.join("a.txt"), "main\n").unwrap();
    commit_all(p);
    let merge = run_git(p, &["merge", "other"]);
    assert!(String::from_utf8_lossy(&merge.stdout).contains("CONFLICT"), "{merge:?}");
    assert_eq!(
        git_status(p).unwrap().unwrap().changes,
        vec![change("a.txt", ChangeKind::Conflicted)]
    );
}

#[test]
fn project_inside_a_larger_repo() {
    let dir = repo();
    let project = dir.path().join("apps").join("one");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("a.txt"), "a\n").unwrap();
    fs::write(dir.path().join("root.txt"), "a\n").unwrap();
    commit_all(dir.path());
    fs::write(project.join("a.txt"), "b\n").unwrap();
    fs::write(dir.path().join("root.txt"), "b\n").unwrap();
    let status = git_status(&project).unwrap().unwrap();
    assert_eq!(status.changes, vec![change("a.txt", ChangeKind::Modified)]);
    assert!(git_diff(&project, "a.txt", None).unwrap().text.contains("+b"));
}

#[test]
fn repo_without_commits() {
    let dir = repo();
    fs::write(dir.path().join("a.txt"), "one\n").unwrap();
    git(dir.path(), &["add", "a.txt"]);
    let status = git_status(dir.path()).unwrap().unwrap();
    assert_eq!(status.branch.as_deref(), Some("main"));
    assert_eq!(status.changes, vec![change("a.txt", ChangeKind::Added)]);
    assert!(git_diff(dir.path(), "a.txt", None).unwrap().text.contains("+one"));
}

#[test]
fn diff_shows_staged_and_unstaged_lines() {
    let dir = repo();
    let file = dir.path().join("[a] 檔.txt");
    fs::write(&file, "one\ntwo\n").unwrap();
    commit_all(dir.path());
    fs::write(&file, "ONE\ntwo\n").unwrap();
    git(dir.path(), &["add", "-A"]);
    fs::write(&file, "ONE\ntwo\nthree\n").unwrap();
    let diff = git_diff(dir.path(), "[a] 檔.txt", None).unwrap().text;
    for line in ["-one", "+ONE", " two", "+three"] {
        assert!(diff.lines().any(|l| l == line), "{line} in {diff}");
    }
}

#[test]
fn untracked_file_diff_is_all_added() {
    let dir = repo();
    fs::write(dir.path().join("a.txt"), "x\n").unwrap();
    commit_all(dir.path());
    fs::write(dir.path().join("new.txt"), "one\ntwo\n").unwrap();
    let diff = git_diff(dir.path(), "new.txt", None).unwrap().text;
    assert!(diff.contains("@@ -0,0 +1,2 @@\n+one\n+two\n"), "{diff}");
}

#[test]
fn diff_cannot_leave_the_project() {
    let dir = repo();
    let project = dir.path().join("p");
    fs::create_dir(&project).unwrap();
    fs::write(dir.path().join("secret.txt"), "secret\n").unwrap();
    let text = git_diff(&project, "../secret.txt", None).map_err(|e| e.code());
    assert_eq!(text, Err("outside"));
}

#[test]
fn renamed_file_diff_shows_only_what_changed() {
    let dir = repo();
    let body: String = (0..30).map(|i| format!("line {i}\n")).collect();
    fs::write(dir.path().join("old.txt"), &body).unwrap();
    commit_all(dir.path());
    git(dir.path(), &["mv", "old.txt", "new.txt"]);
    fs::write(dir.path().join("new.txt"), format!("{body}added\n")).unwrap();
    let diff = git_diff(dir.path(), "new.txt", Some("old.txt")).unwrap().text;
    let changed = |sign: char| {
        diff.lines()
            .filter(|l| l.starts_with(sign) && !l.starts_with("+++ ") && !l.starts_with("--- "))
            .count()
    };
    assert_eq!((changed('+'), changed('-')), (1, 0), "{diff}");
}

#[test]
fn huge_diff_is_cut() {
    let dir = repo();
    fs::write(dir.path().join("big.txt"), "中文內容\n".repeat(200_000)).unwrap();
    let diff = git_diff(dir.path(), "big.txt", None).unwrap();
    assert!(diff.truncated && diff.text.len() <= 1024 * 1024 && diff.text.ends_with('\n'));
}

/// Opening a project must not run programs that its git settings name.
#[test]
fn repo_settings_cannot_run_programs() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("a.txt"), "one\n").unwrap();
    fs::write(p.join(".gitattributes"), "*.txt diff=evil\n").unwrap();
    commit_all(p);
    fs::write(p.join("a.txt"), "two\n").unwrap();
    let marker = p.join("marker");
    let script = format!("touch '{}'", marker.to_str().unwrap().replace('\\', "/"));
    for key in ["core.fsmonitor", "diff.external", "diff.evil.command", "diff.evil.textconv"] {
        git(p, &["config", key, &format!("sh -c \"{script}\"")]);
    }
    git_status(p).unwrap();
    assert!(git_diff(p, "a.txt", None).unwrap().text.contains("+two"));
    assert!(!marker.exists());
}

/// A partial clone fetches missing objects, with a command from its settings.
#[test]
fn missing_objects_are_not_fetched() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("a.txt"), "one\n").unwrap();
    commit_all(p);
    let out = Command::new("git").current_dir(p).args(["rev-parse", "HEAD:a.txt"]).output();
    let hash = String::from_utf8(out.unwrap().stdout).unwrap();
    let object = p.join(".git/objects").join(&hash[..2]).join(hash[2..].trim());
    // Git makes objects read-only, and Windows does not delete such files.
    fs::rename(object, p.join(".git/moved-away")).unwrap();
    fs::write(p.join("a.txt"), "two\n").unwrap();
    let marker = p.join("marker");
    let script = format!("touch '{}' #", marker.to_str().unwrap().replace('\\', "/"));
    git(p, &["config", "core.repositoryFormatVersion", "1"]);
    git(p, &["config", "extensions.partialClone", "origin"]);
    git(p, &["config", "remote.origin.url", "ssh://example.invalid/x"]);
    git(p, &["config", "remote.origin.promisor", "true"]);
    git(p, &["config", "core.sshCommand", &script]);
    git_status(p).unwrap();
    assert_eq!(git_diff(p, "a.txt", None).map_err(|e| e.code()), Err("git"));
    assert!(!marker.exists());
}

#[test]
fn a_nested_repo_is_not_a_changed_file() {
    let dir = repo();
    let nested = dir.path().join("trees").join("foo");
    fs::create_dir_all(&nested).unwrap();
    git(&nested, &["init", "-q"]);
    fs::write(nested.join("a.txt"), "a\n").unwrap();
    commit_all(&nested);
    let changes = git_status(dir.path()).unwrap().unwrap().changes;
    assert_eq!(changes, vec![change("trees/foo", ChangeKind::Repository)]);
    assert_eq!(git_diff(dir.path(), "trees/foo", None).map_err(|e| e.code()), Err("git"));
}

/// The window asks for the diff again and again, so a huge log must stay cheap.
#[test]
fn a_huge_file_is_not_compared_line_by_line() {
    let dir = repo();
    fs::write(dir.path().join("big.log"), "a line\n".repeat(2_000_000)).unwrap();
    let diff = git_diff(dir.path(), "big.log", None).unwrap();
    assert!(diff.text.contains("Binary files") && !diff.text.contains("+a line"));
}

#[test]
fn a_plain_folder_shows_the_repositories_inside_of_it() {
    let dir = tempfile::tempdir().unwrap();
    for path in ["api", "apps/web", ".cache/tool", "node_modules/x"] {
        let folder = dir.path().join(path);
        fs::create_dir_all(&folder).unwrap();
        git(&folder, &["init", "-q", "-b", "main"]);
        fs::write(folder.join("new.txt"), "a\n").unwrap();
    }
    let inner = find_repositories(dir.path());
    assert_eq!(inner, ["api", "apps/web"]);
    let all = repositories(dir.path(), &inner).unwrap();
    let seen: Vec<_> = all.iter().map(|r| (r.path.as_str(), r.changes[0].path.as_str())).collect();
    assert_eq!(seen, [("api", "api/new.txt"), ("apps/web", "apps/web/new.txt")]);
    assert_eq!(repositories(tempfile::tempdir().unwrap().path(), &[]).unwrap(), []);
}

#[test]
fn a_repository_inside_of_another_one_is_listed_once() {
    let dir = repo();
    let inside = dir.path().join("lib");
    fs::create_dir(&inside).unwrap();
    git(&inside, &["init", "-q", "-b", "main"]);
    fs::write(inside.join("a.txt"), "a\n").unwrap();
    let all = repositories(dir.path(), &find_repositories(dir.path())).unwrap();
    assert_eq!(all.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["", "lib"]);
    assert_eq!(all[0].changes, []);
    assert_eq!(all[1].changes, [change("lib/a.txt", ChangeKind::Untracked)]);
}

#[test]
fn a_changed_picture_can_be_seen_as_it_was() {
    let dir = repo();
    let below = dir.path().join("art");
    fs::create_dir(&below).unwrap();
    fs::write(below.join("a.png"), b"old").unwrap();
    commit_all(dir.path());
    fs::write(below.join("a.png"), b"new").unwrap();
    fs::write(below.join("b.png"), b"new").unwrap();
    let old = old_picture(&below, "a.png").unwrap();
    let expected = Preview::Image { data_url: "data:image/png;base64,b2xk".into() };
    assert_eq!(old, Some(expected));
    assert_eq!(old_picture(&below, "b.png").unwrap(), None);
}
