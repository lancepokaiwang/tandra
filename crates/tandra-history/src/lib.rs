//! Finds past conversations in the files that each tool keeps on this
//! computer. None of these formats is documented, so each tool has its own
//! reader, and one that fails does not affect the others. Nothing is written.

mod antigravity;
mod claude;
mod codex;
mod paths;

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tool {
    Claude,
    Codex,
    Antigravity,
}

/// Where a conversation was started.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Terminal,
    Vscode,
    Desktop,
    /// Codex does not tell its app and its editor extension apart.
    AppOrEditor,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Conversation {
    pub tool: Tool,
    pub id: String,
    pub title: Option<String>,
    /// The last activity, in milliseconds since 1970.
    pub at: i64,
    pub origin: Origin,
    /// Whether the command line tool can go on with it.
    pub resumable: bool,
}

/// The folders where the tools keep their data.
#[derive(Debug, Clone, Default)]
pub struct Homes {
    pub claude: PathBuf,
    pub codex: PathBuf,
    pub gemini: PathBuf,
}

impl Homes {
    pub fn of_user() -> Self {
        let home = std::env::home_dir().unwrap_or_default();
        let folder = |variable: &str, name: &str| {
            let set = std::env::var_os(variable).filter(|value| !value.is_empty());
            set.map_or_else(|| home.join(name), PathBuf::from)
        };
        Self {
            claude: folder("CLAUDE_CONFIG_DIR", ".claude"),
            codex: folder("CODEX_HOME", ".codex"),
            gemini: home.join(".gemini"),
        }
    }
}

pub struct History {
    homes: Homes,
    claude: claude::Cache,
}

impl History {
    pub fn new(homes: Homes) -> Self {
        Self { homes, claude: claude::Cache::default() }
    }

    /// The conversations held in `project` or a folder inside it, newest first.
    /// A tool that was never used has none.
    pub fn list(&self, tool: Tool, project: &Path) -> Result<Vec<Conversation>, String> {
        let mut all = match tool {
            Tool::Claude => claude::list(&self.homes.claude, project, &self.claude),
            Tool::Codex => codex::list(&self.homes.codex, project),
            Tool::Antigravity => antigravity::list(&self.homes.gemini, project),
        }?;
        all.sort_by_key(|c| std::cmp::Reverse(c.at));
        Ok(all)
    }
}

/// One line that fits into a list.
fn title(text: &str) -> Option<String> {
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!words.is_empty()).then(|| words.chars().take(200).collect())
}

/// Opens another program's database. It may be in use, so wait a moment.
fn open_database(path: &Path) -> rusqlite::Result<rusqlite::Connection> {
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY;
    let db = rusqlite::Connection::open_with_flags(path, flags)?;
    db.busy_timeout(std::time::Duration::from_secs(2))?;
    Ok(db)
}
