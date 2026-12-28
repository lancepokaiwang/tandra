use std::fs;
use std::path::Path;

use tandra_workspace::{find_icon, forget_icon, keep_drawing, keep_icon, own_icon};

fn put(root: &Path, rel: &str, content: &[u8]) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

#[test]
fn finds_the_icon_at_the_usual_places() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert_eq!(find_icon(root), None);
    put(root, "docs/screenshot.png", b"no");
    put(root, "node_modules/x/logo.png", b"no");
    assert_eq!(find_icon(root), None);
    put(root, "apps/web/public/favicon.ico", b"a");
    assert_eq!(find_icon(root).unwrap(), "data:image/x-icon;base64,YQ==");
    // One of the whole project says more than one of a part.
    put(root, "public/favicon.ico", b"b");
    put(root, "public/Logo.svg", b"c");
    assert_eq!(find_icon(root).unwrap(), "data:image/svg+xml;base64,Yw==");
    put(root, "icon.png", b"d");
    assert_eq!(find_icon(root).unwrap(), "data:image/png;base64,ZA==");
}

#[test]
fn an_icon_that_is_empty_or_too_large_is_left_out() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "icon.png", b"");
    put(dir.path(), "logo.png", &vec![0; 600 * 1024]);
    assert_eq!(find_icon(dir.path()), None);
    put(dir.path(), "favicon.png", b"a");
    assert!(find_icon(dir.path()).is_some());
}

#[test]
fn a_link_does_not_lead_out_of_the_project() {
    let (inside, outside) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put(outside.path(), "logo.png", b"secret");
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), inside.path().join("assets")).unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([&inside.path().join("assets"), outside.path()])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(find_icon(inside.path()), None);
}

#[test]
fn an_own_icon_is_a_copy_that_can_be_replaced_and_forgotten() {
    let (data, pictures) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let folder = data.path().join("icons");
    put(pictures.path(), "a.png", b"a");
    put(pictures.path(), "b.JPG", b"b");
    put(pictures.path(), "c.txt", b"c");
    assert_eq!(own_icon(&folder, 1), None);
    keep_icon(&folder, 1, &pictures.path().join("a.png")).unwrap();
    keep_icon(&folder, 11, &pictures.path().join("a.png")).unwrap();
    fs::remove_file(pictures.path().join("a.png")).unwrap();
    assert_eq!(own_icon(&folder, 1).unwrap(), "data:image/png;base64,YQ==");
    // A failure leaves the old one.
    assert!(keep_icon(&folder, 1, &pictures.path().join("c.txt")).is_err());
    assert!(keep_icon(&folder, 1, &pictures.path().join("gone.png")).is_err());
    assert!(own_icon(&folder, 1).is_some());
    keep_icon(&folder, 1, &pictures.path().join("b.JPG")).unwrap();
    assert_eq!(own_icon(&folder, 1).unwrap(), "data:image/jpeg;base64,Yg==");
    forget_icon(&folder, 1).unwrap();
    forget_icon(&folder, 1).unwrap();
    assert_eq!(own_icon(&folder, 1), None);
    assert!(own_icon(&folder, 11).is_some());
}

#[test]
fn a_drawing_takes_the_place_of_the_earlier_icon() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("icons");
    let picture = dir.path().join("a.png");
    fs::write(&picture, "png").unwrap();
    keep_icon(&folder, 7, &picture).unwrap();
    assert!(keep_drawing(&folder, 7, "<html>").is_err());
    assert!(own_icon(&folder, 7).unwrap().starts_with("data:image/png"));
    keep_drawing(&folder, 7, "<svg></svg>").unwrap();
    assert!(own_icon(&folder, 7).unwrap().starts_with("data:image/svg+xml"));
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
}
