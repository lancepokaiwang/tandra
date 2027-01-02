//! Only the refusals: a successful call would open windows on the screen.
use std::fs;

use tandra_workspace::{Opener, open_in, open_in_vscode, show_in_file_manager};

#[test]
fn refuses_paths_that_are_missing_or_outside() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    fs::create_dir(&project).unwrap();
    fs::write(dir.path().join("secret.txt"), "").unwrap();
    for open in [open_in_vscode, show_in_file_manager] {
        for (path, code) in [("../secret.txt", "outside"), ("gone.txt", "not_found")] {
            assert_eq!(open(&project, path).map_err(|e| e.code()), Err(code), "{path}");
        }
        assert_eq!(open(&dir.path().join("gone"), "").map_err(|e| e.code()), Err("not_found"));
    }
}

#[test]
fn a_file_that_would_run_is_not_opened_by_its_default_program() {
    let dir = tempfile::tempdir().unwrap();
    for name in [
        "a.bat",
        "b.CMD",
        "c.js",
        "d.exe",
        "e.sh",
        "f.lnk",
        "g.py",
        "h.desktop",
        "i.msix",
        "j.ps1",
        "k.jnlp",
        "l.chm",
    ] {
        fs::write(dir.path().join(name), "").unwrap();
        let opened = open_in(Opener::DefaultApp, dir.path(), name);
        assert_eq!(opened.map_err(|e| e.code()), Err("runs"), "{name}");
    }
}

#[cfg(unix)]
#[test]
fn a_file_with_the_right_to_run_is_not_opened_by_its_default_program() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("build");
    fs::write(&file, "").unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    let opened = open_in(Opener::DefaultApp, dir.path(), "build");
    assert_eq!(opened.map_err(|e| e.code()), Err("runs"));
}
