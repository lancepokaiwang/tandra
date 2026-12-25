//! Only the refusals: a successful call would open windows on the screen.
use std::fs;

use tandra_workspace::{open_in_vscode, show_in_file_manager};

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
