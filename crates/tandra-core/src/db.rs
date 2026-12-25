use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, Transaction, TransactionBehavior};

const BUSY_TIMEOUT: Duration = Duration::from_millis(5000);

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS projects (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    path     TEXT NOT NULL,
    path_key TEXT NOT NULL UNIQUE
);
";

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no Tandra project contains `{0}`; register it with `tandra project add <path>`")]
    UnknownProject(String),
    #[error("a project is already registered at `{0}`")]
    DuplicateProject(String),
    #[error("task {0} was not found in this project")]
    NotFound(i64),
    #[error("invalid input: {0}")]
    Invalid(String),
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("file error: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

/// A connection to the shared database. Each process opens its own.
pub struct Store {
    pub(crate) conn: Connection,
}

impl Store {
    pub fn open(data_dir: &Path) -> Result<Store> {
        std::fs::create_dir_all(data_dir)?;
        let conn = Connection::open(data_dir.join("tandra.db"))?;
        conn.busy_timeout(BUSY_TIMEOUT)?;
        enable_wal(&conn)?;
        conn.pragma_update(None, "foreign_keys", true)?;
        let store = Store { conn };
        let tx = store.write_tx()?;
        tx.execute_batch(SCHEMA)?;
        tx.commit()?;
        Ok(store)
    }

    /// Takes the write lock up front. A deferred transaction that reads first
    /// and then writes can fail with `SQLITE_BUSY` without waiting.
    pub(crate) fn write_tx(&self) -> Result<Transaction<'_>> {
        Ok(Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?)
    }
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
