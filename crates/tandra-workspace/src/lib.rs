//! What the desktop app does inside a project folder, without any UI code.

mod account;
mod agents;
mod appimage;
mod chat;
mod commits;
mod conversation;
mod design;
mod editor;
mod files;
mod git;
mod icon;
mod page;
mod pulls;
mod schedules;
mod terminal;
mod usage;
mod version;

pub use account::{Account, account};
pub use agents::{ClaudeSession, claude_sessions};
pub use appimage::leave_std as leave_appimage;
pub use chat::{Act, Answer, ChatEvent, Chats, Fork, GoalAction, PastHelper, Wish};
pub use commits::{
    Commit, CommitDetails, CommitLog, commit_diff, commit_picture, git_commit, git_history,
};
pub use conversation::delete_conversation;
pub use design::{Brief, design_icons};
#[cfg(windows)]
use editor::find_in;
pub use editor::{
    Opener, open_file, open_in, open_in_vscode, openers, reveal_file, show_in_file_manager,
};
pub use files::{
    Entry, Preview, create_folder, find_named, list_dir, list_files, picture, preview, resolve,
    write_file,
};
pub use git::{
    ChangeKind, Diff, FileChange, GitStatus, Repository, find_repositories, git_diff, git_init,
    git_status, old_picture, repositories,
};
pub use icon::{find_icon, forget_icon, keep_drawing, keep_icon, own_icon};
pub use page::{Pages, Part, TOP};
pub use pulls::{Checks, GitHubAccount, Pull, Pulls, Review, github_account, open_pulls};
pub use schedules::{ToolSchedule, tool_schedules};
pub use terminal::{CloudJob, Program, TerminalEvent, Terminals};
pub use usage::{Limit, Reset, Window, usage};
pub use version::{Installed, installed_tool};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the path is outside the project")]
    Outside,
    #[error("not found")]
    NotFound,
    /// Somebody else has changed the file since it was read.
    #[error("the file has changed")]
    Changed,
    #[error("this name cannot be used for a folder")]
    Name,
    #[error("the picture cannot be used as an icon")]
    Icon,
    #[error("the system could run this file instead of showing it")]
    Runs,
    #[error("the folder exists and is not empty")]
    Exists,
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
    Design(String),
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
            Error::Changed => "changed",
            Error::Name => "name",
            Error::Icon => "icon",
            Error::Runs => "runs",
            Error::Exists => "exists",
            Error::Git(_) => "git",
            Error::Terminal(_) => "terminal",
            Error::Editor(_) => "editor",
            Error::FileManager(_) => "file_manager",
            Error::NotInstalled(_) => "not_installed",
            Error::GitHub(_) => "github",
            Error::GitHubLogin => "github_login",
            Error::Usage(_) => "usage",
            Error::Chat(_) => "chat",
            Error::Design(_) => "design",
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
