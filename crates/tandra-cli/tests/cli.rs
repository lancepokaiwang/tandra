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

/// What agents read of it is cut, but people have no other command for it.
#[test]
fn the_context_shows_all_of_a_long_description() {
    let e = Env::new();
    e.ok(&["project", "add", "."]);
    let long = format!("{} the last condition", "word ".repeat(600));
    e.ok(&["task", "add", "a", "--desc", &long]);
    assert!(e.ok(&["context"]).contains(&long));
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
mod old_records {
    use super::*;
    use std::path::PathBuf;
    use tandra_core::Store;

    struct Profile {
        home: TempDir,
        work: TempDir,
    }

    impl Profile {
        fn new() -> Profile {
            Profile { home: tempfile::tempdir().unwrap(), work: tempfile::tempdir().unwrap() }
        }

        fn appdata(&self) -> PathBuf {
            self.home.path().join("AppData").join("Roaming")
        }

        fn old_dir(&self) -> PathBuf {
            self.appdata().join("tandra").join("data")
        }

        fn old_store(&self) -> (Store, i64) {
            let old = Store::open(&self.old_dir()).unwrap();
            let id = old.add_project("demo", self.work.path().to_str().unwrap()).unwrap().id;
            old.create_task(id, "from before", "", None).unwrap();
            (old, id)
        }

        fn command(&self, args: &[&str]) -> Command {
            let mut c = Command::new(env!("CARGO_BIN_EXE_tandra"));
            c.args(args)
                .current_dir(self.work.path())
                .env_remove("TANDRA_DATA_DIR")
                .env("USERPROFILE", self.home.path())
                .env("APPDATA", self.appdata())
                .env("TANDRA_LANG", "en");
            c
        }
    }

    #[test]
    fn are_copied_once_with_a_notice() {
        let p = Profile::new();
        let (old, project) = p.old_store();
        let list = || p.command(&["task", "list"]).output().unwrap();
        // `old` is still open, so its newest records are only in the WAL file.
        let first = list();
        assert!(stdout(&first).contains("#1 [to do] from before"), "{}", stderr(&first));
        assert!(stderr(&first).contains(p.old_dir().to_str().unwrap()));
        assert!(stderr(&first).contains("Restart"));
        assert!(p.home.path().join(".tandra").join("tandra.db").is_file());
        // Later changes to the old file must not replace the new records.
        old.create_task(project, "too late", "", None).unwrap();
        assert!(p.command(&["task", "add", "new"]).status().unwrap().success());
        let second = list();
        let text = stdout(&second);
        assert!(text.contains("#2 [to do] new") && !text.contains("too late"), "{text}");
        assert_eq!(stderr(&second), "");
        assert_eq!(old.list_tasks(project, true).unwrap().len(), 2);
        let files = std::fs::read_dir(p.home.path().join(".tandra")).unwrap();
        let names: Vec<_> = files.map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        assert!(names.iter().all(|n| n.starts_with("tandra.db")), "{names:?}");
    }

    /// Some agents start servers with only a few environment variables.
    #[test]
    fn are_found_without_the_appdata_variable() {
        let p = Profile::new();
        p.old_store();
        let o = p.command(&["task", "list"]).env_remove("APPDATA").output().unwrap();
        assert!(stdout(&o).contains("from before"), "{}", stderr(&o));
    }

    /// Starting empty would hide the problem, so the command stops instead.
    #[test]
    fn that_cannot_be_read_are_named_in_the_error() {
        let p = Profile::new();
        std::fs::create_dir_all(p.old_dir()).unwrap();
        std::fs::write(p.old_dir().join("tandra.db"), "this is not a database ".repeat(50))
            .unwrap();
        let o = p.command(&["project", "list"]).output().unwrap();
        assert!(!o.status.success());
        assert!(stderr(&o).contains(p.old_dir().to_str().unwrap()), "{}", stderr(&o));
        assert!(!p.home.path().join(".tandra").join("tandra.db").exists());
    }
}
