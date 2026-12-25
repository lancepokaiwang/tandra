use std::cell::RefCell;

use tandra_core::Store;
use tempfile::TempDir;

thread_local! {
    /// Each test runs on its own thread, so its folder lives until the test ends.
    static DIRS: RefCell<Vec<TempDir>> = const { RefCell::new(Vec::new()) };
}

pub fn store_with_project() -> (Store, i64) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    DIRS.with_borrow_mut(|dirs| dirs.push(dir));
    let project = store.add_project("p", "/w/p").unwrap().id;
    (store, project)
}
