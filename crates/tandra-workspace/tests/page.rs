use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use tandra_workspace::{Error, Pages};

fn write(root: &Path, file: &str, text: &str) {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn load(pages: &Pages, page: &str, path: &str) -> String {
    String::from_utf8(pages.load(page, path).unwrap().data).unwrap()
}

#[test]
fn a_page_gets_its_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "site/dist/index.html", "<!-- x -->\n<!DOCTYPE html>\n<p>hello");
    write(root, "site/dist/assets/app.js", "1");
    write(root, "site/dist/both.css", "near");
    write(root, "both.css", "far");
    write(root, "index.html", "the top");
    write(root, "site/shared.css", "2");
    write(root, "site/dist/about/index.html", "about");
    write(root, "top.css", "3");
    let pages = Pages::default();
    let (page, version) = pages.open(root, "site/dist/index.html").unwrap();
    assert_eq!(version, 0);
    let html = load(&pages, &page, "/~/site/dist/index.html");
    let start = "<!-- x -->\n<!DOCTYPE html><script>";
    assert!(html.starts_with(start) && html.ends_with("\n<p>hello"), "{html}");
    // Paths that start from the page itself.
    assert_eq!(load(&pages, &page, "/~/site/dist/assets/app.js"), "1");
    assert_eq!(load(&pages, &page, "/~/both.css"), "far");
    assert_eq!(load(&pages, &page, "/~/site/shared.css"), "2");
    assert!(load(&pages, &page, "/~/site/dist/about/").ends_with("about"));
    // Paths that start with `/`, as on a web site.
    assert_eq!(load(&pages, &page, "/assets/app.js"), "1");
    assert_eq!(load(&pages, &page, "/both.css"), "near");
    assert_eq!(load(&pages, &page, "/shared.css"), "2");
    assert_eq!(load(&pages, &page, "/top.css"), "3");
    assert!(load(&pages, &page, "/").ends_with("hello"));
    assert!(matches!(pages.load(&page, "/missing.js"), Err(Error::NotFound)));
    // The same one again has the same key, and no other one can be guessed.
    assert_eq!(pages.open(root, "site/dist/index.html").unwrap().0, page);
    let (other, _) = pages.open(root, "site/dist/about/index.html").unwrap();
    assert!(other != page && other.len() == 32 && page.len() == 32);
    assert!(matches!(pages.load("0", "/top.css"), Err(Error::NotFound)));
}

#[test]
fn only_a_real_doctype_counts() {
    let dir = tempfile::tempdir().unwrap();
    let pages = Pages::default();
    let html = "<script>const x='<!doctype html><p>'</script>";
    write(dir.path(), "a.html", html);
    let (page, _) = pages.open(dir.path(), "a.html").unwrap();
    assert!(load(&pages, &page, "/~/a.html").ends_with(html));
    let old = "<?xml version=\"1.0\"?>\n<!DOCTYPE html PUBLIC \"x\">";
    write(dir.path(), "b.html", old);
    let (page, _) = pages.open(dir.path(), "b.html").unwrap();
    assert!(load(&pages, &page, "/~/b.html").starts_with(&format!("{old}<script>")));
}

#[test]
fn a_page_gets_nothing_from_elsewhere_and_no_hidden_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = &dir.path().join("project");
    write(dir.path(), "secret.txt", "s");
    write(root, "site/index.html", "");
    write(root, ".env", "KEY=1");
    write(root, "site/.env", "KEY=2");
    write(root, ".git/config", "x");
    write(root, "data.json", "{}");
    write(root, "a.js", "");
    write(root, ".drafts/one/index.html", "draft");
    write(root, ".drafts/one/a.css", "css");
    write(root, ".drafts/shared.css", "shared");
    write(root, ".drafts/.env", "KEY=3");
    let pages = Pages::default();
    let (page, _) = pages.open(root, "site/index.html").unwrap();
    for path in [
        "../secret.txt",
        "site/../../secret.txt",
        ".env",
        "site/.env",
        ".git/config",
        ".drafts/shared.css",
    ] {
        for start in ["/", "/~/"] {
            assert!(pages.load(&page, &format!("{start}{path}")).is_err(), "{start}{path}");
        }
    }
    let absolute = dir.path().join("secret.txt");
    assert!(pages.load(&page, absolute.to_str().unwrap()).is_err());
    // A page can show other files, but its scripts read only what pages are made of.
    assert!(!pages.load(&page, "/data.json").unwrap().readable);
    assert!(pages.load(&page, "/a.js").unwrap().readable);
    // One that is in such a folder itself still gets its own files.
    let (draft, _) = pages.open(root, ".drafts/one/index.html").unwrap();
    assert!(load(&pages, &draft, "/~/.drafts/one/index.html").ends_with("draft"));
    assert_eq!(load(&pages, &draft, "/~/.drafts/one/a.css"), "css");
    assert_eq!(load(&pages, &draft, "/~/.drafts/shared.css"), "shared");
    assert!(pages.load(&draft, "/~/.env").is_err());
    assert!(pages.load(&draft, "/~/.drafts/.env").is_err());
    assert!(pages.open(root, "missing.html").is_err());
    assert!(matches!(pages.open(root, "../secret.txt"), Err(Error::Outside)));
}

#[test]
fn a_page_is_new_when_something_that_it_has_asked_for_changes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for file in ["index.html", "a.css", "other.css"] {
        write(root, file, "");
    }
    let pages = Pages::default();
    let version = || pages.open(root, "index.html").unwrap().1;
    let (page, _) = pages.open(root, "index.html").unwrap();
    let show = || {
        for path in ["index.html", "a.css", "late.js"] {
            _ = pages.load(&page, &format!("/~/{path}"));
        }
    };
    show();
    assert_eq!(version(), 0);
    let later = |file: &str, seconds: u64| {
        let file = fs::File::options().write(true).open(root.join(file)).unwrap();
        file.set_modified(SystemTime::now() + Duration::from_secs(seconds)).unwrap();
    };
    later("other.css", 5);
    assert_eq!(version(), 0);
    later("a.css", 5);
    assert_eq!((version(), version()), (1, 1));
    show();
    assert_eq!(version(), 1);
    fs::remove_file(root.join("a.css")).unwrap();
    assert_eq!(version(), 2);
    show();
    assert_eq!(version(), 2);
    // An agent writes the page first, and the rest of it afterwards.
    write(root, "a.css", "");
    assert_eq!(version(), 3);
    show();
    write(root, "late.js", "");
    assert_eq!(version(), 4);
}
