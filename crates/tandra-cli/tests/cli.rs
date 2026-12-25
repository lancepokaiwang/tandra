use std::path::Path;
use std::process::{Command, Output};

use tempfile::TempDir;

struct Env {
    data: TempDir,
    work: TempDir,
}

impl Env {
    fn new() -> Env {
        Env { data: tempfile::tempdir().unwrap(), work: tempfile::tempdir().unwrap() }
    }

    /// Runs `tandra` inside `cwd` with a throwaway database.
    fn run(&self, cwd: &Path, lang: &str, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_tandra"))
            .args(args)
            .current_dir(cwd)
            .env("TANDRA_DATA_DIR", self.data.path())
            .env("TANDRA_LANG", lang)
            .output()
            .unwrap()
    }

    fn ok(&self, args: &[&str]) -> String {
        let o = self.run(self.work.path(), "en", args);
        assert!(o.status.success(), "{args:?}: {}", stderr(&o));
        stdout(&o)
    }
}

fn stdout(o: &Output) -> String {
    String::from_utf8(o.stdout.clone()).unwrap()
}

fn stderr(o: &Output) -> String {
    String::from_utf8(o.stderr.clone()).unwrap()
}

#[test]
fn add_then_list() {
    let e = Env::new();
    let folder = e.work.path().join("我的專案");
    std::fs::create_dir(&folder).unwrap();
    e.ok(&["project", "add", folder.to_str().unwrap()]);
    assert!(e.ok(&["project", "list"]).contains("我的專案"));
}

#[test]
fn relative_paths_are_resolved_from_the_current_folder() {
    let e = Env::new();
    let sub = e.work.path().join("app").join("src");
    std::fs::create_dir_all(&sub).unwrap();
    let o = e.run(&sub, "en", &["project", "add", ".."]);
    assert!(o.status.success(), "{}", stderr(&o));
    let list = e.ok(&["project", "list"]);
    assert!(list.contains("app") && !list.contains(".."), "{list}");
    assert!(e.run(&sub, "en", &["context"]).status.success());
}

#[test]
fn missing_folder_is_rejected() {
    let e = Env::new();
    let o = e.run(e.work.path(), "en", &["project", "add", "no-such-folder"]);
    assert!(!o.status.success());
    assert!(stderr(&o).contains("no-such-folder"));
}

#[test]
fn unknown_project_hints_add() {
    let e = Env::new();
    for lang in ["en", "zh-TW"] {
        let o = e.run(e.work.path(), lang, &["context"]);
        assert!(!o.status.success());
        assert!(stderr(&o).contains("tandra project add"));
    }
}

#[test]
fn task_lifecycle() {
    let e = Env::new();
    e.ok(&["project", "add", ".", "--name", "demo"]);
    e.ok(&["task", "add", "修 bug", "--desc", "說明"]);
    e.ok(&["task", "update", "1", "--title", "修好 bug", "--status", "waiting"]);
    assert!(e.ok(&["task", "list"]).contains("修好 bug"));
    let context = e.ok(&["context"]);
    assert!(context.contains("demo") && context.contains("說明"), "{context}");
    e.ok(&["task", "update", "1", "--status", "done"]);
    assert!(!e.ok(&["task", "list"]).contains("修好 bug"));
    assert!(e.ok(&["task", "list", "--all"]).contains("修好 bug"));
}

#[test]
fn update_without_changes_is_an_error() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    e.ok(&["task", "add", "x"]);
    assert!(!e.run(e.work.path(), "en", &["task", "update", "1"]).status.success());
}

#[test]
fn output_and_help_follow_the_language() {
    let e = Env::new();
    let zh = e.run(e.work.path(), "zh-TW", &["project", "list"]);
    assert!(stdout(&zh).contains("專案"));
    let flag = e.run(e.work.path(), "zh-TW", &["--lang", "en", "project", "list"]);
    assert!(stdout(&flag).is_ascii());
    let help = e.run(e.work.path(), "en", &["--lang=zh-TW", "project", "add", "--help"]);
    assert!(stdout(&help).contains("專案"));
}

/// Windows keeps a private copy of new AppData files for packaged apps, so the
/// default folder is elsewhere and older records are copied over once.
#[cfg(windows)]
#[test]
fn records_move_out_of_appdata() {
    let home = tempfile::tempdir().unwrap();
    let work = tempfile::tempdir().unwrap();
    let appdata = home.path().join("AppData").join("Roaming");
    let old = tandra_core::Store::open(&appdata.join("tandra").join("data")).unwrap();
    let project = old.add_project("demo", work.path().to_str().unwrap()).unwrap().id;
    old.create_task(project, "from before", "", None).unwrap();
    let run = |args: &[&str]| {
        let o = Command::new(env!("CARGO_BIN_EXE_tandra"))
            .args(args)
            .current_dir(work.path())
            .env_remove("TANDRA_DATA_DIR")
            .env("USERPROFILE", home.path())
            .env("APPDATA", &appdata)
            .env("TANDRA_LANG", "en")
            .output()
            .unwrap();
        assert!(o.status.success(), "{}", stderr(&o));
        stdout(&o)
    };
    // `old` is still open, so its newest records are only in the WAL file.
    assert!(run(&["task", "list"]).contains("#1 [to do] from before"));
    assert!(home.path().join(".tandra").join("tandra.db").is_file());
    // Later changes to the old file must not replace the new records.
    old.create_task(project, "too late", "", None).unwrap();
    run(&["task", "add", "new"]);
    let list = run(&["task", "list"]);
    assert!(list.contains("#2 [to do] new") && !list.contains("too late"), "{list}");
    assert_eq!(old.list_tasks(project, true).unwrap().len(), 2);
    let files = std::fs::read_dir(home.path().join(".tandra")).unwrap();
    let names: Vec<_> = files.map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
    assert!(names.iter().all(|n| n.starts_with("tandra.db") && !n.contains("copy")), "{names:?}");
}
