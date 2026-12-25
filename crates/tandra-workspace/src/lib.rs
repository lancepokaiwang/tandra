//! What the desktop app does inside a project folder, without any UI code.

mod files;
mod git;

pub use files::{Entry, Preview, list_dir, preview, resolve};
pub use git::{ChangeKind, Diff, FileChange, GitStatus, git_diff, git_status};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the path is outside the project")]
    Outside,
    #[error("not found")]
    NotFound,
    #[error("git: {0}")]
    Git(String),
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
