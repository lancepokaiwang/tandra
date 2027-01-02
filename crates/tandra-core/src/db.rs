use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, OpenFlags, Transaction, TransactionBehavior};

const BUSY_TIMEOUT: Duration = Duration::from_millis(5000);

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS projects (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    path     TEXT NOT NULL,
    path_key TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id),
    title       TEXT NOT NULL,
    description TEXT NOT NULL,
    status      TEXT NOT NULL,
    assignee    TEXT,
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_by_project ON tasks(project_id);
CREATE TABLE IF NOT EXISTS task_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id),
    from_status TEXT,
    to_status   TEXT NOT NULL,
    at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_events_by_task ON task_events(task_id);
CREATE TABLE IF NOT EXISTS handoffs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    task_id    INTEGER NOT NULL REFERENCES tasks(id),
    from_agent TEXT NOT NULL,
    to_agent   TEXT,
    done       TEXT NOT NULL,
    next       TEXT NOT NULL,
    at         TEXT NOT NULL,
    request    TEXT
);
CREATE INDEX IF NOT EXISTS handoffs_by_project ON handoffs(project_id);
CREATE TABLE IF NOT EXISTS decisions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    content    TEXT NOT NULL,
    reason     TEXT NOT NULL,
    at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS decisions_by_project ON decisions(project_id);
CREATE TABLE IF NOT EXISTS dispatches (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    task_id    INTEGER NOT NULL REFERENCES tasks(id),
    kind       TEXT NOT NULL,
    work_id    INTEGER REFERENCES dispatches(id),
    from_agent TEXT NOT NULL,
    to_agent   TEXT NOT NULL,
    status     TEXT NOT NULL,
    reason     TEXT,
    attempts   INTEGER NOT NULL DEFAULT 0,
    accepted   INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    runner     TEXT,
    seen_at    TEXT
);
CREATE INDEX IF NOT EXISTS dispatches_by_project ON dispatches(project_id);
CREATE INDEX IF NOT EXISTS dispatches_by_work ON dispatches(work_id);
CREATE UNIQUE INDEX IF NOT EXISTS dispatches_active ON dispatches(task_id)
WHERE status IN ('pending', 'queued', 'running', 'waiting');
CREATE TABLE IF NOT EXISTS dispatch_dependencies (
    dispatch_id INTEGER NOT NULL REFERENCES dispatches(id),
    task_id     INTEGER NOT NULL REFERENCES tasks(id),
    PRIMARY KEY (dispatch_id, task_id)
);
-- Without REFERENCES: programs of an earlier version delete projects and do not
-- know this table. Numbers of tasks are never used again.
CREATE TABLE IF NOT EXISTS task_order (
    task_id  INTEGER NOT NULL,
    after_id INTEGER NOT NULL,
    PRIMARY KEY (task_id, after_id)
);
CREATE TABLE IF NOT EXISTS dispatch_conversations (
    dispatch_id  INTEGER NOT NULL REFERENCES dispatches(id),
    attempt      INTEGER NOT NULL,
    conversation TEXT NOT NULL,
    PRIMARY KEY (dispatch_id, attempt)
);
-- Without REFERENCES for the same reason as task_order.
CREATE TABLE IF NOT EXISTS checklist (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    place   INTEGER NOT NULL,
    text    TEXT NOT NULL,
    done    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS checklist_by_task ON checklist(task_id);
-- A pause has a reason, and its end has none.
CREATE TABLE IF NOT EXISTS task_pauses (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL,
    reason  TEXT,
    at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_pauses_by_task ON task_pauses(task_id);
CREATE TABLE IF NOT EXISTS task_progress (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    INTEGER NOT NULL,
    from_agent TEXT NOT NULL,
    done       TEXT NOT NULL,
    next       TEXT NOT NULL,
    files      TEXT NOT NULL,
    at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_progress_by_task ON task_progress(task_id);
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    title      TEXT NOT NULL,
    content    TEXT NOT NULL,
    from_agent TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_by_project ON notes(project_id);
";

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no Tandra project contains `{0}`; register it with `tandra project add <path>`")]
    UnknownProject(String),
    #[error("a project is already registered at `{0}`")]
    DuplicateProject(String),
    #[error("task {0} was not found in this project")]
    NotFound(i64),
    /// Something would be lost that an agent still needs.
    #[error("{0}")]
    InUse(String),
    #[error("invalid input: {0}")]
    Invalid(String),
    /// Agents read this text. People resume a task in the window.
    #[error(
        "invalid input: task {id} is paused: {reason}. If the user wants it to go on, call \
         resume_task first"
    )]
    Paused { id: i64, reason: String },
    #[error(
        "cannot copy the old records from {}: {detail}; fix or move that file, then try again",
        path.display()
    )]
    OldRecords { path: PathBuf, detail: String },
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("file error: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

const FILE_NAME: &str = "tandra.db";

/// The per-user data folder, or `TANDRA_DATA_DIR` when it is set.
///
/// On Windows this is outside AppData. Windows gives packaged apps, such as
/// Claude Desktop, a private copy of new files there, so a server started by
/// such an app could miss the records of the others.
pub fn default_data_dir() -> Result<PathBuf> {
    if let Some(dir) = env_path("TANDRA_DATA_DIR") {
        return Ok(dir);
    }
    let dir = if cfg!(windows) {
        std::env::home_dir().map(|home| home.join(".tandra"))
    } else {
        directories::ProjectDirs::from("", "", "tandra").map(|dirs| dirs.data_dir().to_owned())
    };
    dir.ok_or_else(|| {
        Error::Invalid("no home folder found; set TANDRA_DATA_DIR to choose a data folder".into())
    })
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Looks for damage in a database without changing anything.
pub fn check_database(file: &Path) -> Result<()> {
    let conn = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    let found: String = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
    if found == "ok" { Ok(()) } else { Err(Error::Invalid(found)) }
}

/// The database of a version that kept it in AppData, if there is one.
fn old_database() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    // Some agents start servers without APPDATA. Missing the old records then
    // would be permanent, because an empty new database would be created.
    let appdata = env_path("APPDATA")
        .or_else(|| std::env::home_dir().map(|home| home.join("AppData").join("Roaming")))?;
    Some(appdata.join("tandra").join("data").join(FILE_NAME)).filter(|old| old.is_file())
}

/// Copies `old` into `dir`. Returns whether this call made the copy.
fn copy_records(old: &Path, dir: &Path) -> Result<bool> {
    std::fs::create_dir_all(dir)?;
    // Build the copy aside, so that nobody can open a half-finished one.
    let temp = tempfile::tempdir_in(dir)?;
    let copy = temp.path().join(FILE_NAME);
    let conn = Connection::open_with_flags(old, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(BUSY_TIMEOUT)?;
    // Unlike a file copy, this includes records that are only in the WAL file.
    conn.execute("VACUUM INTO ?1", [copy.to_string_lossy()])?;
    // A hard link never replaces an existing file: another process that got
    // here first may already have added records.
    match std::fs::hard_link(&copy, dir.join(FILE_NAME)) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e.into()),
    }
}

/// A connection to the shared database. Each process opens its own.
pub struct Store {
    pub(crate) conn: Connection,
}

impl Store {
    /// Opens the database that all agents and the command line share. Also
    /// returns the old database if its records were copied just now.
    pub fn open_default() -> Result<(Store, Option<PathBuf>)> {
        let dir = default_data_dir()?;
        let mut copied = None;
        if env_path("TANDRA_DATA_DIR").is_none()
            && !dir.join(FILE_NAME).exists()
            && let Some(old) = old_database()
        {
            match copy_records(&old, &dir) {
                Ok(true) => copied = Some(old),
                Ok(false) => {}
                Err(e) => return Err(Error::OldRecords { path: old, detail: e.to_string() }),
            }
        }
        Ok((Store::open(&dir)?, copied))
    }

    pub fn open(data_dir: &Path) -> Result<Store> {
        std::fs::create_dir_all(data_dir)?;
        let conn = Connection::open(data_dir.join(FILE_NAME))?;
        conn.busy_timeout(BUSY_TIMEOUT)?;
        enable_wal(&conn)?;
        conn.pragma_update(None, "foreign_keys", true)?;
        let store = Store { conn };
        let tx = store.write_tx()?;
        tx.execute_batch(SCHEMA)?;
        add_column(&tx, "handoffs", "request", "TEXT")?;
        add_column(&tx, "projects", "auto_dispatch", "INTEGER NOT NULL DEFAULT 0")?;
        add_column(&tx, "tasks", "parent_id", "INTEGER")?;
        // Not a status: programs of an earlier version cannot read one that they do not know.
        add_column(&tx, "tasks", "paused", "TEXT")?;
        add_column(&tx, "tasks", "paused_by_user", "INTEGER NOT NULL DEFAULT 0")?;
        // Programs of an earlier version delete tasks and projects without these.
        for table in ["checklist", "task_pauses", "task_progress"] {
            tx.execute(
                &format!("DELETE FROM {table} WHERE task_id NOT IN (SELECT id FROM tasks)"),
                [],
            )?;
        }
        tx.execute("DELETE FROM notes WHERE project_id NOT IN (SELECT id FROM projects)", [])?;
        tx.commit()?;
        Ok(store)
    }

    /// Takes the write lock up front. A deferred transaction that reads first
    /// and then writes can fail with `SQLITE_BUSY` without waiting.
    pub(crate) fn write_tx(&self) -> Result<Transaction<'_>> {
        Ok(Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?)
    }
}

/// For a table of an earlier version. Programs of that version still work with
/// it, because they name the columns that they write.
fn add_column(conn: &Connection, table: &str, column: &str, kind: &str) -> Result<()> {
    let known = "SELECT count(*) FROM pragma_table_info(?1) WHERE name = ?2";
    if conn.query_row(known, [table, column], |r| r.get::<_, i64>(0))? == 0 {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {kind}"))?;
    }
    Ok(())
}

/// The current UTC time in RFC 3339 format with milliseconds.
pub(crate) fn now(conn: &Connection) -> Result<String> {
    Ok(conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |r| r.get(0))?)
}

/// SQLite does not apply the busy timeout to every lock taken while switching
/// a new database to WAL, so processes that start together must retry.
fn enable_wal(conn: &Connection) -> Result<()> {
    let deadline = Instant::now() + BUSY_TIMEOUT;
    loop {
        match conn.pragma_update(None, "journal_mode", "WAL") {
            Err(e)
                if e.sqlite_error_code() == Some(ErrorCode::DatabaseBusy)
                    && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            other => return Ok(other?),
        }
    }
}
