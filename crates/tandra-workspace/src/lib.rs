//! What the desktop app does inside a project folder, without any UI code.

mod agents;
mod appimage;
mod chat;
mod conversation;
mod editor;
mod files;
mod git;
mod pulls;
mod terminal;
mod usage;

pub use agents::{ClaudeSession, claude_sessions};
pub use chat::{Answer, ChatEvent, Chats, PastHelper, Wish};
pub use conversation::delete_conversation;
#[cfg(windows)]
use editor::find_in;
pub use editor::{open_in_vscode, show_in_file_manager};
pub use files::{Entry, Preview, list_dir, preview, resolve};
pub use git::{ChangeKind, Diff, FileChange, GitStatus, git_diff, git_status};
pub use pulls::{Checks, Pull, Pulls, Review, open_pulls};
pub use terminal::{Program, TerminalEvent, Terminals};
pub use usage::{Limit, Reset, Window, usage};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the path is outside the project")]
    Outside,
    #[error("not found")]
    NotFound,
    #[error("git: {0}")]
    Git(String),
    #[error("{0}")]
    Terminal(String),
    #[error("{0}")]
    Editor(String),
    #[error("{0}")]
    FileManager(String),
    #[error("`{0}` was not found in PATH")]
    NotInstalled(&'static str),
    #[error("{0}")]
    GitHub(String),
    #[error("`gh` is not signed in")]
    GitHubLogin,
    #[error("{0}")]
    Usage(String),
    #[error("{0}")]
    Chat(String),
    #[error("{0}")]
    Delete(String),
    #[error("{0}")]
    Io(std::io::Error),
}

impl Error {
    /// A stable name that the UI translates.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Outside => "outside",
            Error::NotFound => "not_found",
            Error::Git(_) => "git",
            Error::Terminal(_) => "terminal",
            Error::Editor(_) => "editor",
            Error::FileManager(_) => "file_manager",
            Error::NotInstalled(_) => "not_installed",
            Error::GitHub(_) => "github",
            Error::GitHubLogin => "github_login",
            Error::Usage(_) => "usage",
            Error::Chat(_) => "chat",
            Error::Delete(_) => "delete",
            Error::Io(_) => "io",
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::NotFound { Error::NotFound } else { Error::Io(e) }
    }
}

pub type Result<T> = std::result::Result<T, Error>;
