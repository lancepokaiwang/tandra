//! Connects the agents to the shared records. The work is that of `tandra
//! setup`, so that the window and the command line never write different things.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::commands::{App, CommandError, Result, in_background};

fn failed(e: impl ToString) -> CommandError {
    CommandError { code: "setup", detail: e.to_string() }
}

/// The copy that agents use, or the one of a build from source.
fn find(data_dir: Option<PathBuf>, exe: Option<PathBuf>) -> Option<PathBuf> {
    let name = |program: &str| format!("{program}{}", std::env::consts::EXE_SUFFIX);
    let folders = [data_dir.map(|dir| dir.join("bin")), exe.and_then(|e| Some(e.parent()?.into()))];
    let complete = |dir: &PathBuf| {
        dir.join(name("tandra")).is_file() && dir.join(name("tandra-mcp")).is_file()
    };
    folders.into_iter().flatten().find(complete).map(|dir| dir.join(name("tandra")))
}

fn run(project: Option<&Path>, args: &[&str], language: &str) -> Result<Vec<u8>> {
    let program = find(tandra_core::default_data_dir().ok(), std::env::current_exe().ok())
        .ok_or(CommandError { code: "setup_missing", detail: String::new() })?;
    let mut command = Command::new(program);
    command.args(["--lang", language, "setup"]).args(project).args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let out = command.output().map_err(failed)?;
    if !out.status.success() {
        return Err(failed(String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(out.stdout)
}

fn root(handle: &AppHandle, project_id: Option<i64>) -> Result<Option<PathBuf>> {
    project_id.map(|id| handle.state::<App>().root(id)).transpose()
}

/// What would be written, and which agents are connected already.
#[tauri::command]
pub async fn setup_plan(
    handle: AppHandle,
    project_id: Option<i64>,
    language: String,
) -> Result<Value> {
    in_background(move || {
        let plan = run(root(&handle, project_id)?.as_deref(), &["--json"], &language)?;
        serde_json::from_slice(&plan).map_err(failed)
    })
    .await
}

/// Writes the plan with this digest, and nothing if another one would be needed now.
#[tauri::command]
pub async fn setup_apply(
    handle: AppHandle,
    project_id: Option<i64>,
    digest: String,
    language: String,
) -> Result<()> {
    in_background(move || {
        run(root(&handle, project_id)?.as_deref(), &["--apply", &digest], &language).map(drop)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_program_needs_its_server_next_to_it() {
        let dir = tempfile::tempdir().unwrap();
        let suffix = std::env::consts::EXE_SUFFIX;
        let (data, build) = (dir.path().join("data"), dir.path().join("build"));
        for folder in [data.join("bin"), build.clone()] {
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join(format!("tandra{suffix}")), "").unwrap();
        }
        let found = || find(Some(data.clone()), Some(build.join("tandra-desktop")));
        assert_eq!(found(), None);
        std::fs::write(build.join(format!("tandra-mcp{suffix}")), "").unwrap();
        assert_eq!(found(), Some(build.join(format!("tandra{suffix}"))));
        std::fs::write(data.join("bin").join(format!("tandra-mcp{suffix}")), "").unwrap();
        assert_eq!(found(), Some(data.join("bin").join(format!("tandra{suffix}"))));
    }
}
