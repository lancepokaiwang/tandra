//! The pictures that stand for projects.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use base64::prelude::{BASE64_STANDARD, Engine};

use crate::{Error, Result, resolve};

/// Each window keeps the icons of all projects, so they have to be small.
const FOUND_LIMIT: u64 = 512 * 1024;
const OWN_LIMIT: u64 = 2 * 1024 * 1024;

/// Where projects of all kinds keep them, the most telling ones first.
const FOLDERS: [&str; 18] = [
    "",
    "public",
    "static",
    "assets",
    "src/assets",
    "app",
    "src/app",
    "src",
    "src-tauri/icons",
    "resources",
    "assets/icons",
    "assets/images",
    "icons",
    "images",
    "img",
    "docs",
    "web",
    "build",
];
const NAMES: [&str; 8] = [
    "icon",
    "logo",
    "app-icon",
    "appicon",
    "favicon",
    "apple-touch-icon",
    "icon-192",
    "android-chrome-192x192",
];
const KINDS: [(&str, &str); 6] = [
    ("svg", "image/svg+xml"),
    ("png", "image/png"),
    ("ico", "image/x-icon"),
    ("webp", "image/webp"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
];
/// In these, each folder is a project of its own.
const GROUPS: [&str; 2] = ["apps", "packages"];
const MOST_PARTS: usize = 20;

/// The icon that the project has for itself, for an `img` of the window. A
/// picture with scripts runs none there.
pub fn find_icon(root: &Path) -> Option<String> {
    let find =
        |part: &str| FOLDERS.iter().find_map(|folder| icon_in(root, &format!("{part}{folder}")));
    find("").or_else(|| {
        GROUPS.iter().find_map(|group| {
            let mut parts: Vec<_> = fs::read_dir(resolve(root, group).ok()?)
                .ok()?
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect();
            parts.sort();
            parts.iter().take(MOST_PARTS).find_map(|part| find(&format!("{group}/{part}/")))
        })
    })
}

fn icon_in(root: &Path, folder: &str) -> Option<String> {
    // Also those of a link that leads out of the project are left out.
    let folder = resolve(root, folder.trim_end_matches('/')).ok()?;
    let files: HashMap<String, PathBuf> = fs::read_dir(&folder)
        .ok()?
        .flatten()
        .map(|entry| (entry.file_name().to_string_lossy().to_lowercase(), entry.path()))
        .collect();
    NAMES.iter().find_map(|name| {
        KINDS.iter().find_map(|(ending, _)| {
            let path = files.get(&format!("{name}.{ending}"))?;
            let inside = fs::canonicalize(path).ok()?.starts_with(fs::canonicalize(root).ok()?);
            inside.then(|| read(path, FOUND_LIMIT).ok()).flatten().map(|(_, url)| url)
        })
    })
}

/// The ending and the content, the latter as an address.
fn read(path: &Path, limit: u64) -> Result<(&'static str, String)> {
    let ending = path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    let (ending, mime) = KINDS.iter().find(|(one, _)| *one == ending).ok_or(Error::Icon)?;
    let meta = fs::metadata(path)?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > limit {
        return Err(Error::Icon);
    }
    let data = BASE64_STANDARD.encode(fs::read(path)?);
    Ok((ending, format!("data:{mime};base64,{data}")))
}

fn paths(folder: &Path, project: i64) -> impl Iterator<Item = PathBuf> {
    KINDS.iter().map(move |(ending, _)| folder.join(format!("{project}.{ending}")))
}

/// The icon that the user has chosen. `folder` is where all of them are.
pub fn own_icon(folder: &Path, project: i64) -> Option<String> {
    paths(folder, project).find_map(|path| Some(read(&path, OWN_LIMIT).ok()?.1))
}

/// Keeps a copy, so that the picture itself can go.
pub fn keep_icon(folder: &Path, project: i64, source: &Path) -> Result<()> {
    let (ending, _) = read(source, OWN_LIMIT)?;
    fs::create_dir_all(folder)?;
    let new = folder.join(format!("{project}.new"));
    fs::copy(source, &new)?;
    forget_icon(folder, project)?;
    Ok(fs::rename(new, folder.join(format!("{project}.{ending}")))?)
}

/// Keeps an SVG document that was drawn for the project.
pub fn keep_drawing(folder: &Path, project: i64, svg: &str) -> Result<()> {
    if !svg.starts_with("<svg") || svg.len() as u64 > OWN_LIMIT {
        return Err(Error::Icon);
    }
    fs::create_dir_all(folder)?;
    let new = folder.join(format!("{project}.new"));
    fs::write(&new, svg)?;
    forget_icon(folder, project)?;
    Ok(fs::rename(new, folder.join(format!("{project}.svg")))?)
}

pub fn forget_icon(folder: &Path, project: i64) -> Result<()> {
    for path in paths(folder, project) {
        match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }
    Ok(())
}
