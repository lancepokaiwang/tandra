//! Finds past conversations in the files that each tool keeps on this
//! computer. None of these formats is documented, so each tool has its own
//! reader, and one that fails does not affect the others. Their data is only
//! read, never changed.

mod antigravity;
mod claude;
mod codex;
mod paths;
mod search;
mod sessions;
mod tokens;

use std::path::{Path, PathBuf};

use serde::Serialize;

pub use claude::Subagent;
pub use search::{Excerpt, Found, Hit};
pub use sessions::{Running, Session, State, Watch};
pub use tokens::{Ledger, Spent, Tokens};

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

    pub fn homes(&self) -> &Homes {
        &self.homes
    }

    /// What was said in one conversation of `project`, in the format of Claude
    /// Code.
    pub fn claude_transcript(&self, project: &Path, id: &str) -> Vec<serde_json::Value> {
        claude::transcript(&self.homes.claude, &paths::Project::new(project), &self.claude, id)
    }

    /// The subagents of one conversation of `project` with Claude Code.
    pub fn claude_subagents(&self, project: &Path, id: &str) -> Vec<Subagent> {
        claude::subagents(&self.homes.claude, &paths::Project::new(project), &self.claude, id)
    }

    /// Everything that Claude Code keeps for one conversation of `project`, the
    /// transcript last. Empty if there is no such conversation.
    pub fn claude_files(&self, project: &Path, id: &str) -> Vec<PathBuf> {
        claude::files(&self.homes.claude, &paths::Project::new(project), &self.claude, id)
    }

    /// Every folder that one conversation of `project` with Claude Code was in.
    pub fn claude_folders(&self, project: &Path, id: &str) -> Vec<String> {
        claude::folders(&self.homes.claude, &paths::Project::new(project), &self.claude, id)
    }

    /// The conversations held in `project` or a folder inside it, newest first.
    /// A tool that was never used has none.
    pub fn list(&self, tool: Tool, project: &Path) -> Result<Vec<Conversation>, String> {
        let project = &paths::Project::new(project);
        let mut all = match tool {
            Tool::Claude => claude::list(&self.homes.claude, project, &self.claude),
            Tool::Codex => codex::list(&self.homes.codex, project),
            Tool::Antigravity => antigravity::list(&self.homes.gemini, project),
        }?;
        all.sort_by_key(|c| std::cmp::Reverse(c.at));
        Ok(all)
    }

    /// Looks for `words` in what was said in the conversations of `project` with
    /// Claude Code, and with Codex as far as they are not archived. `step` hears
    /// how many are done, of how many. `None` once `go_on` says no.
    pub fn search(
        &self,
        project: &Path,
        words: &str,
        go_on: &(dyn Fn() -> bool + Sync),
        step: &(dyn Fn(usize, usize) + Sync),
    ) -> Option<Found> {
        // The list of the conversations says if one of the tools failed.
        let place = paths::Project::new(project);
        let claude = claude::transcripts(&self.homes.claude, &place, &self.claude);
        let codex = codex::list(&self.homes.codex, &place).unwrap_or_default();
        let mut all = claude.unwrap_or_default();
        all.extend(search::codex_files(&self.homes.codex, codex));
        all.sort_by_key(|(_, c)| std::cmp::Reverse(c.at));
        search::search(all, words, go_on, step)
    }
}

/// One line that fits into a list.
fn title(text: &str) -> Option<String> {
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!words.is_empty()).then(|| words.chars().take(200).collect())
}

/// Opens another program's database. It may be in use, so wait a moment.
fn open_database(path: &Path) -> rusqlite::Result<rusqlite::Connection> {
    use rusqlite::OpenFlags;
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    let db = if Path::new(&log).exists() {
        rusqlite::Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?
    } else {
        // Nobody has it open. The usual way would leave two new files next to
        // it, and `immutable` does not.
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI;
        rusqlite::Connection::open_with_flags(address(path), flags)?
    };
    db.busy_timeout(std::time::Duration::from_secs(2))?;
    Ok(db)
}

fn address(path: &Path) -> String {
    let path = path.to_string_lossy();
    let path = if cfg!(windows) { path.replace('\\', "/") } else { path.into_owned() };
    let path = path.replace('%', "%25").replace('?', "%3f").replace('#', "%23");
    let slash = if path.starts_with('/') { "" } else { "/" };
    format!("file://{slash}{path}?immutable=1")
}
