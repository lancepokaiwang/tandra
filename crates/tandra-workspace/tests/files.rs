use std::fs;
use std::path::Path;

use tandra_workspace::{
    Error, Preview, create_folder, list_dir, list_files, picture, preview, write_file,
};

fn link_dir(target: &Path, link: &Path) {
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
fn lists_folders_first_and_hides_git() {
    let dir = tempfile::tempdir().unwrap();
    for folder in [".git", "src", "Docs"] {
        fs::create_dir(dir.path().join(folder)).unwrap();
    }
    for file in ["b.txt", "A.txt", ".env"] {
        fs::write(dir.path().join(file), "").unwrap();
    }
    fs::write(dir.path().join("src").join("主程式.rs"), "").unwrap();
    let names: Vec<_> = list_dir(dir.path(), "").unwrap().into_iter().map(|e| e.name).collect();
    assert_eq!(names, ["Docs", "src", ".env", "A.txt", "b.txt"]);
    let inner = list_dir(dir.path(), "src").unwrap();
    assert_eq!((inner[0].path.as_str(), inner[0].is_dir), ("src/主程式.rs", false));
}

#[test]
fn rejects_paths_outside_the_project() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("project");
    let secret = dir.path().join("secret");
    fs::create_dir_all(project.join("a")).unwrap();
    fs::create_dir_all(&secret).unwrap();
    fs::write(secret.join("key.txt"), "secret").unwrap();
    link_dir(&secret, &project.join("link"));
    let absolute = secret.join("key.txt");
    for path in ["../secret/key.txt", "a/../../secret/key.txt", "link/key.txt"]
        .into_iter()
        .chain([absolute.to_str().unwrap()])
    {
        assert!(matches!(preview(&project, path), Err(Error::Outside)), "{path}");
    }
    assert!(matches!(list_dir(&project, ".."), Err(Error::Outside)));
    assert!(matches!(list_dir(&project, "link"), Err(Error::Outside)));
}

#[test]
fn previews_text_with_limit() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("small.md"), "# 標題\r\n").unwrap();
    assert_eq!(
        preview(dir.path(), "small.md").unwrap(),
        Preview::Text { text: "# 標題\r\n".into(), truncated: false, editable: true }
    );
    // The limit falls inside a character that takes three bytes.
    let big = "中".repeat(1024 * 1024 / 3 + 1);
    fs::write(dir.path().join("big.txt"), &big).unwrap();
    let Preview::Text { text, truncated, editable } = preview(dir.path(), "big.txt").unwrap()
    else {
        panic!("not text")
    };
    assert!(!editable);
    assert!(truncated && big.starts_with(&text) && text.len() > 1024 * 1024 - 4);
}

#[test]
fn shows_text_in_other_encodings_without_failing() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("big5.txt"), b"ok \xa4\xa4\xa4\xe5 end").unwrap();
    let Preview::Text { text, .. } = preview(dir.path(), "big5.txt").unwrap() else {
        panic!("not text")
    };
    assert!(text.starts_with("ok ") && text.ends_with(" end"));
}

#[test]
fn detects_binary_and_images() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("a.exe"), b"MZ\0\0").unwrap();
    assert_eq!(preview(dir.path(), "a.exe").unwrap(), Preview::Binary { size: 4 });
    fs::write(dir.path().join("a.PNG"), b"\x89PNG").unwrap();
    assert_eq!(
        preview(dir.path(), "a.PNG").unwrap(),
        Preview::Image { data_url: "data:image/png;base64,iVBORw==".into() }
    );
    let size = 5 * 1024 * 1024 + 1;
    fs::write(dir.path().join("big.jpg"), vec![1; size]).unwrap();
    assert_eq!(preview(dir.path(), "big.jpg").unwrap(), Preview::TooLarge { size: size as u64 });
}

#[test]
fn missing_file_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(preview(dir.path(), "gone.txt"), Err(Error::NotFound)));
    assert!(matches!(list_dir(&dir.path().join("gone"), ""), Err(Error::NotFound)));
}

#[test]
fn preview_is_tagged_for_the_frontend() {
    let v = serde_json::to_value(Preview::TooLarge { size: 9 }).unwrap();
    assert_eq!(v, serde_json::json!({ "kind": "too_large", "size": 9 }));
}

#[test]
fn a_file_is_saved_only_if_nobody_else_has_changed_it() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.txt");
    fs::write(&file, "one\r\n").unwrap();
    write_file(dir.path(), "a.txt", "two\r\n", "one\r\n").unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"two\r\n");
    let late = write_file(dir.path(), "a.txt", "three", "one\r\n");
    assert!(matches!(late, Err(Error::Changed)));
    assert_eq!(fs::read(&file).unwrap(), b"two\r\n");
    assert!(matches!(write_file(dir.path(), "../a.txt", "", ""), Err(Error::Outside)));
    assert!(matches!(write_file(dir.path(), "new.txt", "", ""), Err(Error::NotFound)));
}

#[test]
fn text_that_would_lose_something_cannot_be_edited() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("big5.txt"), b"\xa4\xa4\xa4\xe5").unwrap();
    fs::write(dir.path().join("utf8.txt"), "中文").unwrap();
    let editable = |name| match preview(dir.path(), name).unwrap() {
        Preview::Text { editable, .. } => editable,
        other => panic!("{other:?}"),
    };
    assert!(!editable("big5.txt"));
    assert!(editable("utf8.txt"));
}

#[test]
fn files_to_choose_from_leave_out_what_git_ignores() {
    let dir = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let file = dir.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    };
    write(".gitignore", "out/\n");
    write("out/big.bin", "");
    write(".git/config", "");
    write("node_modules/x/index.js", "");
    write(".github/ci.yml", "");
    write("src/Main.rs", "");
    assert_eq!(list_files(dir.path()).unwrap(), [".github/ci.yml", ".gitignore", "src/Main.rs"]);
}

#[test]
fn only_pictures_are_read_outside_of_a_project() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("a.png"), b"png").unwrap();
    fs::write(dir.path().join("secret.txt"), "x").unwrap();
    assert!(matches!(picture(&dir.path().join("a.png")), Ok(Preview::Image { .. })));
    assert!(matches!(picture(&dir.path().join("secret.txt")), Err(Error::Outside)));
    assert!(matches!(picture(Path::new("a.png")), Err(Error::Outside)));
}

#[test]
fn a_new_project_gets_a_folder_that_says_what_it_is_for() {
    let dir = tempfile::tempdir().unwrap();
    let folder = create_folder(dir.path(), " 新專案 ", "記帳").unwrap();
    assert_eq!(folder, dir.path().join("新專案"));
    assert_eq!(fs::read_to_string(folder.join("README.md")).unwrap(), "# 新專案\n\n記帳\n");
    assert!(matches!(create_folder(dir.path(), "新專案", ""), Err(Error::Exists)));
    fs::create_dir(dir.path().join("empty")).unwrap();
    create_folder(dir.path(), "empty", "").unwrap();
    for bad in ["", "..", "a/b", "a\\b", "nul", "COM1.txt", "a:", "a."] {
        assert!(matches!(create_folder(dir.path(), bad, ""), Err(Error::Name)), "{bad}");
    }
}
