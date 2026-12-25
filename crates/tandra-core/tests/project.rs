use tandra_core::{Error, Store, normalize_path};

#[test]
fn normalizes_windows_variants() {
    let a = normalize_path(r"C:\Work\App\", true);
    let b = normalize_path("c:/work/app", true);
    assert_eq!(a, b);
}

#[test]
fn normalizes_dots_repeated_slashes_and_verbatim_prefix() {
    assert_eq!(normalize_path("/w//a/./b/../c/", false), "/w/a/c");
    assert_eq!(normalize_path(r"\\?\C:\Work", true), "c:/work");
    assert_eq!(normalize_path(r"\\?\UNC\srv\share\x", true), "//srv/share/x");
    assert_eq!(normalize_path(r"\\srv\share\", true), "//srv/share");
    assert_eq!(normalize_path("/", false), "/");
}

#[test]
fn keeps_case_when_case_sensitive() {
    assert_ne!(normalize_path("/W/a", false), normalize_path("/w/a", false));
}

#[test]
fn resolves_subfolder_to_longest_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("outer", "/w/a").unwrap();
    s.add_project("inner", "/w/a/sub").unwrap();
    assert_eq!(s.resolve_project("/w/a/sub/x").unwrap().name, "inner");
    assert_eq!(s.resolve_project("/w/a/y").unwrap().name, "outer");
}

#[test]
fn rejects_unknown_and_sibling_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("a", "/w/app").unwrap();
    let e = s.resolve_project("/w/app-old").unwrap_err();
    assert!(matches!(e, Error::UnknownProject(_)));
    assert!(e.to_string().contains("tandra project add"));
    assert!(s.list_projects().unwrap().len() == 1);
}

#[test]
fn rejects_duplicate_path() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("a", "/w/app").unwrap();
    assert!(matches!(s.add_project("b", "/w/app/"), Err(Error::DuplicateProject(_))));
}

#[test]
fn rejects_relative_path_and_blank_name() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    assert!(matches!(s.add_project("a", "app"), Err(Error::Invalid(_))));
    assert!(matches!(s.add_project("a", ""), Err(Error::Invalid(_))));
    assert!(matches!(s.add_project(" ", "/w/a"), Err(Error::Invalid(_))));
}

#[test]
fn records_survive_reopen_and_keep_the_path_as_entered() {
    let dir = tempfile::tempdir().unwrap();
    Store::open(dir.path()).unwrap().add_project("a", r"C:\Work\專案").unwrap();
    let s = Store::open(dir.path()).unwrap();
    assert_eq!(s.list_projects().unwrap()[0].path, r"C:\Work\專案");
}

/// Several agents may start their own server at once on a brand-new database.
#[test]
fn first_open_can_race() {
    for _ in 0..10 {
        let dir = tempfile::tempdir().unwrap();
        let barrier = std::sync::Barrier::new(8);
        std::thread::scope(|sc| {
            for _ in 0..8 {
                sc.spawn(|| {
                    barrier.wait();
                    Store::open(dir.path()).unwrap();
                });
            }
        });
    }
}

/// Git Bash prints `C:\w` as `/c/w`, and agents pass on what their shell shows.
#[cfg(windows)]
#[test]
fn git_bash_spelling_finds_the_project() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("a", r"C:\Work\App").unwrap();
    assert_eq!(s.resolve_project("/c/Work/App/src").unwrap().name, "a");
    assert!(matches!(s.add_project("b", "/c/work/app"), Err(Error::DuplicateProject(_))));
}

/// A symbolic link, or on Windows a junction, which needs no special rights.
fn link_dir(target: &std::path::Path, link: &std::path::Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([link, target])
            .output()
            .unwrap()
            .status
            .success()
    );
}

#[test]
fn linked_folder_is_the_same_project() {
    let dir = tempfile::tempdir().unwrap();
    let (real, link) = (dir.path().join("real"), dir.path().join("link"));
    std::fs::create_dir_all(real.join("src")).unwrap();
    link_dir(&real, &link);
    for (registered, other) in [(&real, &link), (&link, &real)] {
        let data = tempfile::tempdir().unwrap();
        let s = Store::open(data.path()).unwrap();
        s.add_project("a", registered.to_str().unwrap()).unwrap();
        assert_eq!(s.resolve_project(other.join("src").to_str().unwrap()).unwrap().name, "a");
        let again = s.add_project("b", other.to_str().unwrap());
        assert!(matches!(again, Err(Error::DuplicateProject(_))));
    }
}
