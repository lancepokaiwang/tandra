use std::fs;
use std::path::Path;

use tandra_workspace::{Error, Preview, list_dir, preview};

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
        Preview::Text { text: "# 標題\r\n".into(), truncated: false }
    );
    // The limit falls inside a character that takes three bytes.
    let big = "中".repeat(1024 * 1024 / 3 + 1);
    fs::write(dir.path().join("big.txt"), &big).unwrap();
    let Preview::Text { text, truncated } = preview(dir.path(), "big.txt").unwrap() else {
        panic!("not text")
    };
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
