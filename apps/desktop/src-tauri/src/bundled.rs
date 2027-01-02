//! `tandra` and `tandra-mcp` come with the installer. Agents need them at a
//! path that stays the same, and keep them open while Tandra is updated, so the
//! window copies them to a folder of its own.

use std::env::consts::EXE_SUFFIX;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{fs, io};

const PROGRAMS: [&str; 2] = ["tandra", "tandra-mcp"];

fn bundled(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("bundled-{name}{EXE_SUFFIX}"))
}

/// The folder with the programs of the installer. A build from source has none.
pub fn source() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    bundled(&dir, "tandra-mcp").is_file().then_some(dir)
}

/// Brings the programs in `bin` to the version of the installer.
pub fn sync(source: &Path, bin: &Path) -> io::Result<()> {
    fs::create_dir_all(bin)?;
    let _lock = lock(&bin.join("sync.lock"))?;
    for entry in fs::read_dir(bin)?.flatten() {
        if PROGRAMS.iter().any(|name| is_old(&entry.file_name().to_string_lossy(), name)) {
            // One that still runs cannot be deleted on Windows. The next start tries again.
            let _ = fs::remove_file(entry.path());
        }
    }
    for name in PROGRAMS {
        // Not `fs::copy`: on macOS it also copies the quarantine mark.
        let new = fs::read(bundled(source, name))?;
        let file = bin.join(format!("{name}{EXE_SUFFIX}"));
        if fs::read(&file).is_ok_and(|current| current == new) {
            continue;
        }
        // An older version has no lock, so the name is of this process alone.
        let fresh = bin.join(format!("{name}.new-{}", std::process::id()));
        fs::write(&fresh, new)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&fresh, fs::Permissions::from_mode(0o755))?;
        }
        replace(&fresh, &file, bin, name)?;
    }
    Ok(())
}

fn is_old(file: &str, name: &str) -> bool {
    file.strip_prefix(name)
        .is_some_and(|rest| rest.starts_with(".old-") || rest.starts_with(".new"))
}

/// Two windows can start at once, and only one may change the programs. The
/// system opens the lock if its window ends in the middle of it.
fn lock(path: &Path) -> io::Result<Option<fs::File>> {
    const PATIENCE: Duration = Duration::from_secs(10);
    let file =
        fs::File::options().read(true).write(true).create(true).truncate(false).open(path)?;
    let end = Instant::now() + PATIENCE;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            // Some network folders have no locks.
            Err(fs::TryLockError::Error(_)) => return Ok(None),
            Err(fs::TryLockError::WouldBlock) if Instant::now() < end => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(fs::TryLockError::WouldBlock) => {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "another window is still updating them",
                ));
            }
        }
    }
}

/// Windows locks a program for a moment while it starts.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    const TRIES: usize = 40;
    for _ in 1..TRIES {
        match fs::rename(from, to) {
            Err(_) if cfg!(windows) => std::thread::sleep(Duration::from_millis(25)),
            result => return result,
        }
    }
    fs::rename(from, to)
}

/// Windows does not overwrite a running program, but it can be renamed. Other
/// systems replace it in one step, so that an agent always finds a program.
fn replace(fresh: &Path, file: &Path, bin: &Path, name: &str) -> io::Result<()> {
    if cfg!(unix) || !file.exists() {
        return fs::rename(fresh, file);
    }
    let old = (1..)
        .map(|n| bin.join(format!("{name}.old-{n}")))
        .find(|old| !old.exists())
        .expect("there is always a free number");
    rename(file, &old)?;
    rename(fresh, file).inspect_err(|_| {
        // Agents need a program there, even if it is the old one.
        let _ = fs::rename(&old, file);
    })?;
    let _ = fs::remove_file(old);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use tempfile::TempDir;

    fn installed(content: &str) -> TempDir {
        let dir = tempfile::tempdir().unwrap();
        for name in ["tandra", "tandra-mcp"] {
            let file = dir.path().join(format!("bundled-{name}{EXE_SUFFIX}"));
            fs::write(file, format!("{name} {content}")).unwrap();
        }
        dir
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name != "sync.lock")
            .collect();
        names.sort();
        names
    }

    fn program(bin: &Path, name: &str) -> PathBuf {
        bin.join(format!("{name}{EXE_SUFFIX}"))
    }

    #[test]
    fn copies_both_programs_under_their_real_names() {
        let source = installed("1");
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join("bin");
        sync(source.path(), &bin).unwrap();
        let mut expected = ["tandra", "tandra-mcp"].map(|name| format!("{name}{EXE_SUFFIX}"));
        expected.sort();
        assert_eq!(names(&bin), expected);
        assert_eq!(fs::read_to_string(program(&bin, "tandra")).unwrap(), "tandra 1");
        assert_eq!(fs::read_to_string(program(&bin, "tandra-mcp")).unwrap(), "tandra-mcp 1");
    }

    #[test]
    fn leaves_equal_files_alone() {
        let source = installed("1");
        let bin = tempfile::tempdir().unwrap();
        sync(source.path(), bin.path()).unwrap();
        let file = program(bin.path(), "tandra-mcp");
        let long_ago = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
        fs::File::options().write(true).open(&file).unwrap().set_modified(long_ago).unwrap();
        sync(source.path(), bin.path()).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), long_ago);
    }

    #[test]
    #[ignore = "only a program to run in replaces_a_program_that_is_running"]
    fn wait_for_kill() {
        std::thread::sleep(Duration::from_secs(30));
    }

    #[test]
    fn replaces_a_program_that_is_running() {
        let source = installed("2");
        let bin = tempfile::tempdir().unwrap();
        let file = program(bin.path(), "tandra-mcp");
        fs::copy(std::env::current_exe().unwrap(), &file).unwrap();
        let mut running = Command::new(&file)
            .args(["--ignored", "wait_for_kill"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();

        let synced = sync(source.path(), bin.path());
        let ended = running.try_wait();
        running.kill().unwrap();
        running.wait().unwrap();

        synced.unwrap();
        assert!(ended.unwrap().is_none());
        assert_eq!(fs::read_to_string(&file).unwrap(), "tandra-mcp 2");
    }

    #[test]
    fn removes_leftovers() {
        let source = installed("1");
        let bin = tempfile::tempdir().unwrap();
        for name in ["tandra-mcp.old-1", "tandra.new", "tandra-mcp.new-12"] {
            fs::write(bin.path().join(name), "old").unwrap();
        }
        sync(source.path(), bin.path()).unwrap();
        assert_eq!(names(bin.path()).len(), 2);
    }

    #[test]
    fn two_windows_can_start_at_once() {
        let bin = tempfile::tempdir().unwrap();
        let sources = [installed("1"), installed("2")];
        std::thread::scope(|scope| {
            let (sources, bin) = (&sources, bin.path());
            for first in 0..4 {
                scope.spawn(move || {
                    for n in 0..15 {
                        sync(sources[(first + n) % 2].path(), bin).unwrap();
                    }
                });
            }
        });
        assert_eq!(names(bin.path()).len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn the_program_is_never_missing() {
        let bin = tempfile::tempdir().unwrap();
        let sources = [installed("1"), installed("2")];
        sync(sources[0].path(), bin.path()).unwrap();
        let file = program(bin.path(), "tandra-mcp");
        std::thread::scope(|scope| {
            let updates = scope.spawn(|| {
                for n in 0..200 {
                    sync(sources[n % 2].path(), bin.path()).unwrap();
                }
            });
            while !updates.is_finished() {
                assert!(file.exists());
            }
        });
    }

    #[cfg(unix)]
    #[test]
    fn is_executable() {
        use std::os::unix::fs::PermissionsExt;
        let source = installed("1");
        let bin = tempfile::tempdir().unwrap();
        sync(source.path(), bin.path()).unwrap();
        let mode = fs::metadata(bin.path().join("tandra-mcp")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o755);
    }
}
