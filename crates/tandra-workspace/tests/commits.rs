use std::fs;
use std::path::Path;
use std::process::Command;

use tandra_workspace::{
    ChangeKind, Commit, CommitLog, FileChange, Preview, commit_diff, commit_picture, git_commit,
    git_history,
};
use tempfile::TempDir;

/// Brings its own identity and time, because the order of commits needs one.
fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(["-c", "user.name=小明", "-c", "user.email=t@example.com"])
        .args(["-c", "core.autocrlf=false", "-c", "commit.gpgSign=false"])
        .args(args)
        .env("GIT_AUTHOR_DATE", "2026-12-31T08:00:00+08:00")
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

fn repo() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q", "-b", "main"]);
    dir
}

/// Adds a file with the name of the commit, and gives the hash.
fn commit(dir: &Path, name: &str) -> String {
    fs::write(dir.join(format!("{name}.txt")), format!("{name}\n")).unwrap();
    commit_all(dir, name)
}

fn commit_all(dir: &Path, message: &str) -> String {
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", message]);
    git(dir, &["rev-parse", "HEAD"])
}

fn history(dir: &Path, all: bool) -> CommitLog {
    git_history(dir, all, 50, None).unwrap().unwrap()
}

fn subjects(history: &CommitLog) -> Vec<&str> {
    history.commits.iter().map(|c| c.subject.as_str()).collect()
}

fn find<'a>(history: &'a CommitLog, subject: &str) -> &'a Commit {
    history.commits.iter().find(|c| c.subject == subject).unwrap()
}

/// `main` has a merge of `side`, and `other` is not merged.
fn branched() -> TempDir {
    let dir = repo();
    let p = dir.path();
    commit(p, "first");
    git(p, &["switch", "-q", "-c", "side"]);
    commit(p, "on side");
    git(p, &["switch", "-q", "-c", "other"]);
    commit(p, "on other");
    git(p, &["switch", "-q", "main"]);
    commit(p, "on main");
    git(p, &["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
    dir
}

#[test]
fn history_has_all_branches_or_only_the_current_one() {
    let dir = branched();
    let all = history(dir.path(), true);
    assert_eq!(all.commits.len(), 5);
    assert!(!all.more);
    assert_eq!(find(&all, "on other").refs, ["other"]);
    let one = history(dir.path(), false);
    assert_eq!(one.commits.len(), 4);
    assert!(!subjects(&one).contains(&"on other"));

    let merge = find(&all, "merge side");
    let parents = [&find(&all, "on main").hash, &find(&all, "on side").hash];
    assert_eq!(merge.parents.iter().collect::<Vec<_>>(), parents);
    assert_eq!((merge.head, merge.refs.as_slice()), (true, ["main".to_owned()].as_slice()));
    assert_eq!(all.commits.iter().filter(|c| c.head).count(), 1);
    assert_eq!((merge.author.as_str(), merge.at.as_str()), ("小明", "2026-12-31T08:00:00+08:00"));
}

/// The lines of the graph only go down, also if a clock was wrong.
#[test]
fn a_commit_comes_before_its_parents() {
    let dir = branched();
    let p = dir.path();
    let tree = git(p, &["rev-parse", "main^{tree}"]);
    let write = |year: u64, parent: &str| {
        let seconds = (year - 1970) * 31_557_600;
        let who = format!("t <t@e.x> {seconds} +0000");
        let raw =
            format!("tree {tree}\nparent {parent}\nauthor {who}\ncommitter {who}\n\n{year}\n");
        fs::write(p.join(".git/raw"), raw).unwrap();
        git(p, &["hash-object", "-t", "commit", "-w", ".git/raw"])
    };
    let late = write(2040, &git(p, &["rev-parse", "main"]));
    for year in [2020, 2010] {
        git(p, &["branch", &format!("b{year}"), &write(year, &late)]);
    }
    let all = history(p, true).commits;
    assert_eq!(all.len(), 8);
    let at = |hash: &str| all.iter().position(|c| c.hash == hash).unwrap();
    for (i, commit) in all.iter().enumerate() {
        assert!(commit.parents.iter().all(|parent| at(parent) > i), "{commit:?}");
    }
}

#[test]
fn nothing_is_read_again_until_a_branch_moves() {
    let dir = branched();
    let p = dir.path();
    let state = history(p, true).state;
    let again = |all, limit| git_history(p, all, limit, Some(&state)).unwrap();
    assert_eq!(again(true, 50), None);
    assert!(again(false, 50).is_some());
    assert!(again(true, 100).is_some());
    // The same commit, but another branch.
    git(p, &["branch", "new"]);
    let next = again(true, 50).unwrap();
    assert_eq!(find(&next, "merge side").refs, ["main", "new"]);
    git(p, &["switch", "-q", "new"]);
    let refs = git_history(p, true, 50, Some(&next.state)).unwrap().unwrap();
    assert_eq!(find(&refs, "merge side").refs, ["new", "main"]);
}

#[test]
fn a_part_of_the_history_says_that_there_is_more() {
    let dir = repo();
    for name in ["a", "b", "c"] {
        commit(dir.path(), name);
    }
    let part = git_history(dir.path(), true, 2, None).unwrap().unwrap();
    assert_eq!((subjects(&part), part.more), (vec!["c", "b"], true));
    let whole = git_history(dir.path(), true, 3, None).unwrap().unwrap();
    assert_eq!((subjects(&whole), whole.more), (vec!["c", "b", "a"], false));
}

#[test]
fn remote_branches_are_there_if_a_local_one_follows_them() {
    let origin = repo();
    commit(origin.path(), "first");
    git(origin.path(), &["branch", "stranger"]);
    let dir = tempfile::tempdir().unwrap();
    let url = origin.path().to_str().unwrap();
    git(dir.path(), &["clone", "-q", url, "."]);
    let p = dir.path();
    commit(p, "mine");
    commit(origin.path(), "theirs");
    git(origin.path(), &["switch", "-q", "stranger"]);
    commit(origin.path(), "strange");
    git(p, &["fetch", "-q"]);
    let all = history(p, true);
    assert_eq!(find(&all, "theirs").refs, ["origin/main"]);
    assert_eq!(find(&all, "mine").refs, ["main"]);
    assert!(!subjects(&all).contains(&"strange"));
    // What it follows can be gone.
    git(p, &["update-ref", "-d", "refs/remotes/origin/main"]);
    assert_eq!(subjects(&history(p, true)), ["mine", "first"]);
}

#[test]
fn no_commits_and_no_branch_are_no_errors() {
    let dir = repo();
    let p = dir.path();
    let empty = history(p, true);
    assert_eq!((empty.commits, empty.more), (vec![], false));
    commit(p, "a");
    commit(p, "b");
    git(p, &["switch", "-q", "--detach"]);
    commit(p, "loose");
    let all = history(p, true);
    assert_eq!(subjects(&all), ["loose", "b", "a"]);
    assert!(all.commits[0].head && all.commits[0].refs.is_empty());
    let plain = tempfile::tempdir().unwrap();
    assert_eq!(git_history(plain.path(), true, 50, None).map_err(|e| e.code()), Err("git"));
}

#[test]
fn a_commit_tells_what_it_changed() {
    let dir = repo();
    let p = dir.path();
    let body: String = (0..30).map(|i| format!("line {i}\n")).collect();
    fs::create_dir(p.join("src")).unwrap();
    fs::write(p.join("src/舊 [1].txt"), &body).unwrap();
    fs::write(p.join("gone.txt"), "a\n").unwrap();
    let first = commit_all(p, "first");
    git(p, &["mv", "src/舊 [1].txt", "src/新 '2'.txt"]);
    fs::write(p.join("src/新 '2'.txt"), format!("{body}more\n")).unwrap();
    fs::remove_file(p.join("gone.txt")).unwrap();
    let second = commit_all(p, "修正「標題」\n\nWhy it was needed.\n\n- one");

    let root = git_commit(p, &first).unwrap();
    assert_eq!((root.parents.len(), root.total), (0, 2));
    assert!(root.changes.iter().all(|c| c.kind == ChangeKind::Added));

    let details = git_commit(p, &second).unwrap();
    assert_eq!(details.message, "修正「標題」\n\nWhy it was needed.\n\n- one");
    assert_eq!((details.author.as_str(), details.parents), ("小明", vec![first.clone()]));
    let renamed = FileChange {
        path: "src/新 '2'.txt".into(),
        old_path: Some("src/舊 [1].txt".into()),
        kind: ChangeKind::Renamed,
    };
    let gone = FileChange { path: "gone.txt".into(), old_path: None, kind: ChangeKind::Deleted };
    assert_eq!(details.changes, [gone, renamed]);

    // Also when the project is only a folder of the repository.
    for root in [p.to_owned(), p.join("src")] {
        let diff = commit_diff(&root, &second, "src/新 '2'.txt", Some("src/舊 [1].txt")).unwrap();
        assert!(diff.text.contains("\n+more\n") && !diff.text.contains("\n-line"), "{}", diff.text);
        let diff = commit_diff(&root, &first, "src/舊 [1].txt", None).unwrap();
        assert!(diff.text.contains("\n+line 0\n"), "{}", diff.text);
    }
}

/// Such a clone leaves out the contents of files, and nothing is fetched here.
#[test]
fn a_commit_without_its_files_still_tells_what_it_says() {
    let origin = repo();
    let p = origin.path();
    let body: String = (0..30).map(|i| format!("line {i}\n")).collect();
    fs::write(p.join("a.txt"), &body).unwrap();
    commit_all(p, "first");
    git(p, &["mv", "a.txt", "b.txt"]);
    fs::write(p.join("b.txt"), format!("{body}more\n")).unwrap();
    let moved = commit_all(p, "moved");
    git(p, &["rm", "-q", "b.txt"]);
    commit_all(p, "gone");
    git(p, &["config", "uploadpack.allowFilter", "true"]);
    let dir = tempfile::tempdir().unwrap();
    let url = format!("file:///{}", p.to_str().unwrap().replace('\\', "/").trim_start_matches('/'));
    git(dir.path(), &["clone", "-q", "--filter=blob:none", &url, "."]);
    let details = git_commit(dir.path(), &moved).unwrap();
    assert_eq!(details.message, "moved");
    let paths: Vec<_> = details.changes.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(paths, ["a.txt", "b.txt"]);
}

#[test]
fn older_commits_appear_when_a_shallow_clone_gets_them() {
    let origin = repo();
    for name in ["a", "b", "c"] {
        commit(origin.path(), name);
    }
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    let path = origin.path().to_str().unwrap().replace('\\', "/");
    let url = format!("file:///{}", path.trim_start_matches('/'));
    git(p, &["clone", "-q", "--depth=1", &url, "."]);
    let before = history(p, true);
    assert_eq!(subjects(&before), ["c"]);
    git(p, &["fetch", "-q", "--unshallow"]);
    let after = git_history(p, true, 50, Some(&before.state)).unwrap().unwrap();
    assert_eq!(subjects(&after), ["c", "b", "a"]);
}

#[test]
fn a_merge_is_compared_with_its_first_parent() {
    let dir = branched();
    let merge = git(dir.path(), &["rev-parse", "main"]);
    let details = git_commit(dir.path(), &merge).unwrap();
    assert_eq!(details.parents.len(), 2);
    let paths: Vec<_> = details.changes.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(paths, ["on side.txt"]);
    let diff = commit_diff(dir.path(), &merge, "on side.txt", None).unwrap();
    assert!(diff.text.contains("+on side"));
}

#[test]
fn a_commit_with_many_files_is_cut() {
    let dir = repo();
    for i in 0..510 {
        fs::write(dir.path().join(format!("{i:03}")), "").unwrap();
    }
    let details = git_commit(dir.path(), &commit_all(dir.path(), "many")).unwrap();
    assert_eq!((details.changes.len(), details.total), (500, 510));
}

#[test]
fn pictures_are_shown_as_they_were() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join("a.png"), b"old").unwrap();
    let first = commit_all(p, "first");
    fs::write(p.join("a.png"), b"new").unwrap();
    let second = commit_all(p, "second");
    fs::write(p.join("a.png"), b"later").unwrap();
    let picture = |hash, before| commit_picture(p, hash, "a.png", before).unwrap();
    let url = |data: &str| Preview::Image { data_url: format!("data:image/png;base64,{data}") };
    assert_eq!(picture(&second, true), Some(url("b2xk")));
    assert_eq!(picture(&second, false), Some(url("bmV3")));
    assert_eq!(picture(&first, true), None);
}

#[test]
fn only_hashes_name_a_commit() {
    let dir = repo();
    let p = dir.path();
    commit(p, "a");
    for bad in ["", "HEAD", "--output=x", "abc", &"-".repeat(40), &"g".repeat(40)] {
        assert_eq!(git_commit(p, bad).map_err(|e| e.code()), Err("not_found"), "{bad}");
        assert_eq!(commit_diff(p, bad, "a.txt", None).map_err(|e| e.code()), Err("not_found"));
        assert_eq!(commit_picture(p, bad, "a.png", false).map_err(|e| e.code()), Err("not_found"));
    }
    assert_eq!(git_commit(p, &"a".repeat(40)).map_err(|e| e.code()), Err("git"));
    assert!(!p.join("x").exists());
}

/// Looking at a history must not run what the settings of a repository name,
/// and the answers must not depend on them.
#[test]
fn settings_change_nothing() {
    let dir = repo();
    let p = dir.path();
    fs::write(p.join(".gitattributes"), "*.txt diff=evil\n").unwrap();
    let body: String = (0..30).map(|i| format!("line {i}\n")).collect();
    fs::write(p.join("a.txt"), &body).unwrap();
    commit_all(p, "first");
    git(p, &["mv", "a.txt", "b.txt"]);
    fs::write(p.join("b.txt"), format!("{body}é\n")).unwrap();
    // One with a signature, which git would check with a program.
    let tree = {
        git(p, &["add", "-A"]);
        git(p, &["write-tree"])
    };
    let parent = git(p, &["rev-parse", "HEAD"]);
    let raw = format!(
        "tree {tree}\nparent {parent}\nauthor é <t@e.x> 1798700000 +0800\n\
         committer é <t@e.x> 1798700000 +0800\n\
         gpgsig -----BEGIN PGP SIGNATURE-----\n \n iQ==\n -----END PGP SIGNATURE-----\n\nsigned é\n"
    );
    fs::write(p.join(".git/raw"), raw).unwrap();
    let signed = git(p, &["hash-object", "-t", "commit", "-w", ".git/raw"]);
    git(p, &["update-ref", "refs/heads/main", &signed]);

    let look = || {
        let all = history(p, true);
        let details = git_commit(p, &signed).unwrap();
        let diff = commit_diff(p, &signed, "b.txt", Some("a.txt")).unwrap();
        (all, details, diff)
    };
    let before = look();
    assert_eq!(before.1.changes[0].kind, ChangeKind::Renamed);
    let marker = p.join("marker");
    let script = format!("touch '{}'", marker.to_str().unwrap().replace('\\', "/"));
    let evil = format!("sh -c \"{script}\"");
    fs::write(p.join(".git/evil.sh"), format!("#!/bin/sh\n{script}\n")).unwrap();
    let program = p.join(".git/evil.sh").to_str().unwrap().replace('\\', "/");
    for (key, value) in [
        ("core.fsmonitor", evil.as_str()),
        ("core.pager", &evil),
        ("diff.external", &evil),
        ("diff.evil.command", &evil),
        ("diff.evil.textconv", &evil),
        ("gpg.program", &program),
        ("log.showSignature", "true"),
        ("log.date", "relative"),
        ("i18n.logOutputEncoding", "ISO-8859-1"),
        ("diff.noprefix", "true"),
        ("diff.renames", "false"),
        ("diff.relative", "true"),
        ("color.ui", "always"),
    ] {
        git(p, &["config", key, value]);
    }
    assert_eq!(look(), before);
    assert!(!marker.exists());
}
