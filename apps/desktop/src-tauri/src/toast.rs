//! Messages of Windows. The plugin for them shows a program that is not
//! installed as PowerShell, and Tandra can be started from its build folder.

use std::path::{Path, PathBuf};

use tauri_winrt_notification::Toast;
use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};

const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn key(id: &str) -> String {
    format!(r"Software\Classes\AppUserModelId\{id}")
}

/// Tells Windows the name and the icon behind `id`. Gives the path of the icon.
fn register(id: &str, folder: &Path) -> Result<PathBuf, String> {
    let icon = folder.join("notification.png");
    if std::fs::read(&icon).ok().as_deref() != Some(ICON) {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        std::fs::write(&icon, ICON).map_err(|e| e.to_string())?;
    }
    let key = wide(&key(id));
    for (name, value) in [("DisplayName", "Tandra"), ("IconUri", &*icon.to_string_lossy())] {
        let (name, value) = (wide(name), wide(value));
        // SAFETY: All texts end with a zero and live until the call is over, and
        // the size is the one of `value` in bytes.
        let error = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                value.as_ptr().cast(),
                size_of_val(&value[..]) as u32,
            )
        };
        if error != ERROR_SUCCESS {
            return Err(std::io::Error::from_raw_os_error(error as i32).to_string());
        }
    }
    Ok(icon)
}

/// `clicked` runs on a thread of Windows, as long as this program does.
pub fn show(
    id: &str,
    folder: &Path,
    title: &str,
    body: &str,
    clicked: impl Fn() + Send + 'static,
) -> Result<(), String> {
    register(id, folder)?;
    Toast::new(id)
        .title(title)
        .text1(body)
        // The page plays the sound that the user has chosen.
        .sound(None)
        .on_activated(move |_| {
            clicked();
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::channel;
    use std::time::Duration;

    use windows_sys::Win32::System::Registry::{RRF_RT_REG_SZ, RegDeleteTreeW, RegGetValueW};

    use super::*;

    const ID: &str = "io.github.lancepokaiwang.tandra.test";

    fn read(id: &str, name: &str) -> String {
        let (key, name) = (wide(&key(id)), wide(name));
        let mut value = [0u16; 1024];
        let mut size = size_of_val(&value) as u32;
        // SAFETY: The texts end with a zero, and `size` is the one of `value`.
        let error = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                value.as_mut_ptr().cast(),
                &mut size,
            )
        };
        assert_eq!(error, ERROR_SUCCESS);
        String::from_utf16_lossy(&value[..size as usize / 2 - 1])
    }

    fn forget(id: &str) {
        // SAFETY: The text ends with a zero.
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(&key(id)).as_ptr()) };
    }

    #[test]
    fn windows_knows_the_name_and_the_icon() {
        let id = format!("{ID}.name");
        let folder = tempfile::tempdir().unwrap();
        let icon = register(&id, &folder.path().join("new")).unwrap();
        let (name, uri) = (read(&id, "DisplayName"), read(&id, "IconUri"));
        forget(&id);
        assert_eq!(name, "Tandra");
        assert_eq!(uri, icon.to_string_lossy());
        assert_eq!(std::fs::read(icon).unwrap(), ICON);
    }

    /// Shows a real message: `cargo test -p tandra-desktop toast -- --ignored`.
    #[test]
    #[ignore = "somebody has to click the message"]
    fn a_click_arrives() {
        let folder = tempfile::tempdir().unwrap();
        let (sender, clicks) = channel();
        show(ID, folder.path(), "Tandra test", "Click me", move || {
            let _ = sender.send(());
        })
        .unwrap();
        let click = clicks.recv_timeout(Duration::from_secs(90));
        forget(ID);
        click.unwrap();
    }
}
