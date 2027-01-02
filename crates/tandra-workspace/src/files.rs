use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use serde::Serialize;

use crate::{Error, Result};

const TEXT_LIMIT: u64 = 1024 * 1024;
const IMAGE_LIMIT: u64 = 5 * 1024 * 1024;
const BINARY_CHECK: usize = 8 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub name: String,
    /// Relative to the project, with `/` between the parts.
    pub path: String,
    pub is_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Preview {
    Text {
        text: String,
        truncated: bool,
        /// Whether the text can be saved again without losing anything.
        editable: bool,
    },
    Image {
        data_url: String,
    },
    Binary {
        size: u64,
    },
    TooLarge {
        size: u64,
    },
}

/// Refuses relative paths that could leave the project by their text alone.
pub(crate) fn check_relative(rel: &str) -> Result<()> {
    let inside = Path::new(rel).components().all(|c| matches!(c, Component::Normal(_)));
    if inside { Ok(()) } else { Err(Error::Outside) }
}

/// Turns a relative path into a real one that is certain to be inside `root`,
/// also after following links.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf> {
    check_relative(rel)?;
    let root = fs::canonicalize(root)?;
    let path = fs::canonicalize(root.join(rel))?;
    if path.starts_with(&root) { Ok(path) } else { Err(Error::Outside) }
}

/// The content of one folder: folders first, then by name.
pub fn list_dir(root: &Path, rel: &str) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(resolve(root, rel)?)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            continue;
        }
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        entries.push(Entry { name, path, is_dir: entry.path().is_dir() });
    }
    entries.sort_by_cached_key(|e| (!e.is_dir, e.name.to_lowercase(), e.name.clone()));
    Ok(entries)
}

pub fn preview(root: &Path, rel: &str) -> Result<Preview> {
    let path = resolve(root, rel)?;
    let meta = fs::metadata(&path)?;
    if !meta.is_file() {
        return Err(Error::NotFound);
    }
    let size = meta.len();
    if image_type(&path).is_some() {
        if size > IMAGE_LIMIT {
            return Ok(Preview::TooLarge { size });
        }
        return data_url(rel, &fs::read(&path)?).ok_or(Error::NotFound);
    }
    let mut bytes = Vec::new();
    fs::File::open(&path)?.take(TEXT_LIMIT).read_to_end(&mut bytes)?;
    if bytes.iter().take(BINARY_CHECK).any(|b| *b == 0) {
        return Ok(Preview::Binary { size });
    }
    let truncated = size > TEXT_LIMIT;
    if truncated && let Err(e) = std::str::from_utf8(&bytes) {
        // No length means that the cut went through the last character.
        if e.error_len().is_none() {
            bytes.truncate(e.valid_up_to());
        }
    }
    let editable = !truncated && std::str::from_utf8(&bytes).is_ok();
    Ok(Preview::Text { text: String::from_utf8_lossy(&bytes).into_owned(), truncated, editable })
}

/// Saves a text file. `before` is the text that the user has begun with: if the
/// file has another one by now, an agent has changed it, and nothing is
/// written. The file never holds only a part of the new text.
pub fn write_file(root: &Path, rel: &str, text: &str, before: &str) -> Result<()> {
    let path = resolve(root, rel)?;
    if !fs::metadata(&path)?.is_file() {
        return Err(Error::NotFound);
    }
    if fs::read(&path)? != before.as_bytes() {
        return Err(Error::Changed);
    }
    replace(&path, text, before)
}

/// Writes the text beside the file and then puts it in its place.
fn replace(path: &Path, text: &str, before: &str) -> Result<()> {
    // The new file could take the place of one that nobody may write to.
    let old = fs::File::options().write(true).open(path)?;
    let folder = path.parent().ok_or(Error::NotFound)?;
    let fresh = match tempfile::Builder::new().prefix(".tandra-").tempfile_in(folder) {
        Ok(fresh) if can_stand_for(fresh.as_file(), &old)? => fresh,
        // The file may be written to, but its folder may not.
        _ => return Ok(fs::write(path, text)?),
    };
    drop(old);
    fresh.as_file().write_all(text.as_bytes())?;
    fresh.as_file().sync_all()?;
    // Closed, because Windows needs it for itself.
    let fresh = fresh.into_temp_path();
    for attempt in 0..TRIES {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        // An agent can have written the file in the meantime.
        match is_still(path, before) {
            Err(Error::Changed) => return Err(Error::Changed),
            Ok(()) if swap(&fresh, path).is_ok() => {
                // Its name belongs to the file by now.
                let _ = fresh.keep();
                return Ok(());
            }
            _ => {}
        }
    }
    // A program can keep the file open so that it can only be written.
    is_still(path, before)?;
    Ok(fs::write(path, text)?)
}

/// On Windows, a virus scanner looks at new files for a moment.
const TRIES: usize = if cfg!(windows) { 10 } else { 1 };

/// A file that is gone is no reason to lose the text of the user.
fn is_still(path: &Path, before: &str) -> Result<()> {
    match fs::read(path) {
        Ok(now) if now != before.as_bytes() => Err(Error::Changed),
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Gives the new file the owner, the group and the rights of the old one.
/// Without them, or if the old one has more names, it cannot take its place.
#[cfg(unix)]
fn can_stand_for(fresh: &fs::File, old: &fs::File) -> io::Result<bool> {
    use std::os::unix::fs::{MetadataExt, fchown};
    let (new, about) = (fresh.metadata()?, old.metadata()?);
    if about.nlink() > 1 || about.uid() != new.uid() {
        return Ok(false);
    }
    if about.gid() != new.gid() && fchown(fresh, None, Some(about.gid())).is_err() {
        return Ok(false);
    }
    fresh.set_permissions(about.permissions())?;
    Ok(true)
}

/// Windows takes over the rights by itself, but the other names of the old file
/// would keep the old text.
#[cfg(windows)]
fn can_stand_for(_fresh: &fs::File, old: &fs::File) -> io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let mut about = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the file is open, and `about` lives until the call is over.
    let known = unsafe { GetFileInformationByHandle(old.as_raw_handle(), &raw mut about) } != 0;
    // Some network folders cannot tell.
    Ok(!known || about.nNumberOfLinks <= 1)
}

#[cfg(unix)]
fn swap(fresh: &Path, path: &Path) -> io::Result<()> {
    fs::rename(fresh, path)
}

/// Keeps the rights and the other properties of the file.
#[cfg(windows)]
fn swap(fresh: &Path, path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
    let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (fresh, path) = (wide(fresh), wide(path));
    // SAFETY: both names end with a zero and live until the call is over.
    let done = unsafe {
        let none = std::ptr::null();
        ReplaceFileW(path.as_ptr(), fresh.as_ptr(), none, 0, none.cast(), none.cast())
    };
    if done != 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// The files of a project by their path, to choose from. Leaves out what git
/// ignores, also in repositories further down.
pub fn list_files(root: &Path) -> Result<Vec<String>> {
    const LIMIT: usize = 20_000;
    let root = resolve(root, "")?;
    let walk = ignore::WalkBuilder::new(&root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|entry| entry.file_name() != ".git" && entry.file_name() != "node_modules")
        .build();
    let files = walk.flatten().filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()));
    let relative = |entry: ignore::DirEntry| {
        let path = entry.path().strip_prefix(&root).ok()?;
        let parts: Vec<_> = path.iter().map(|part| part.to_string_lossy()).collect();
        Some(parts.join("/"))
    };
    let mut files: Vec<_> = files.filter_map(relative).take(LIMIT).collect();
    files.sort_by_cached_key(|path| path.to_lowercase());
    Ok(files)
}

/// Asking for a network folder would sign in to that computer. Windows takes
/// both kinds of slashes, also mixed.
pub(crate) fn is_network(path: &Path) -> bool {
    path.to_string_lossy().replace('\\', "/").starts_with("//")
}

/// The files that an agent can mean with `name`. It often leaves out the first
/// folders, or starts from the one that it works in. `used` are the files that it
/// has read or changed, and `folders` those that it was in. A file of the project
/// has its path from there, and any other one its full path.
pub fn find_named(
    root: &Path,
    name: &str,
    used: &[String],
    folders: impl FnOnce() -> Vec<String>,
) -> Result<Vec<String>> {
    const MOST: usize = 200;
    let name = name.replace('\\', "/");
    if resolve(root, &name).is_ok_and(|file| file.is_file()) {
        return Ok(vec![name]);
    }
    let real = fs::canonicalize(root)?;
    let parts: Vec<_> = name.split('/').filter(|part| !matches!(*part, "" | "." | "..")).collect();
    if parts.is_empty() {
        return Ok(Vec::new());
    }
    let end = format!("/{}", parts.join("/")).to_lowercase();
    let fits = |path: &str| format!("/{}", path.replace('\\', "/")).to_lowercase().ends_with(&end);
    let place = |path: PathBuf| {
        if is_network(&path) && !path.starts_with(root) {
            return None;
        }
        let file = fs::canonicalize(&path).ok().filter(|file| file.is_file())?;
        Some(match file.strip_prefix(&real) {
            Ok(inside) => {
                inside.iter().map(|part| part.to_string_lossy()).collect::<Vec<_>>().join("/")
            }
            Err(_) => file.to_string_lossy().trim_start_matches(r"\\?\").to_owned(),
        })
    };
    let sorted = |found: &mut dyn Iterator<Item = String>| {
        let mut found: Vec<_> = found.collect();
        found.sort_by_key(|path| (path.len(), path.clone()));
        found.dedup();
        found.truncate(MOST);
        found
    };
    let known = sorted(&mut used.iter().filter(|u| fits(u)).filter_map(|u| place(root.join(u))));
    if !known.is_empty() {
        return Ok(known);
    }
    let from = sorted(&mut folders().iter().filter_map(|f| place(root.join(f).join(&name))));
    if !from.is_empty() {
        return Ok(from);
    }
    // Folders around the files that it has used, as git ignores some.
    let near = used.iter().flat_map(|file| {
        let file = root.join(file);
        let above: Vec<_> = file.ancestors().skip(1).take_while(|f| f.starts_with(root)).collect();
        above.into_iter().map(|folder| folder.join(&name)).collect::<Vec<_>>()
    });
    let all = list_files(root)?.into_iter().filter(|file| fits(file));
    Ok(sorted(&mut near.filter_map(place).chain(all)))
}

/// A picture anywhere on this computer, for example one that an agent has made
/// in a folder of its own. Nothing else can be read like this.
pub fn picture(path: &Path) -> Result<Preview> {
    if !path.is_absolute() || image_type(path).is_none() {
        return Err(Error::Outside);
    }
    let folder = path.parent().ok_or(Error::NotFound)?;
    let name = path.file_name().ok_or(Error::NotFound)?;
    preview(folder, &name.to_string_lossy())
}

/// Makes the folder of a new project in `parent`, with a README that says what
/// it is for.
pub fn create_folder(parent: &Path, name: &str, purpose: &str) -> Result<PathBuf> {
    let name = name.trim();
    if !parent.is_absolute() || !is_folder_name(name) {
        return Err(Error::Name);
    }
    if !parent.is_dir() {
        return Err(Error::NotFound);
    }
    let folder = parent.join(name);
    match fs::create_dir(&folder) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            // An empty one is as good as a new one.
            if !folder.is_dir() || fs::read_dir(&folder)?.next().is_some() {
                return Err(Error::Exists);
            }
        }
        Err(e) => return Err(e.into()),
    }
    let purpose = purpose.trim();
    let text = if purpose.is_empty() { String::new() } else { format!("\n{purpose}\n") };
    fs::write(folder.join("README.md"), format!("# {name}\n{text}"))?;
    Ok(folder)
}

/// Whether every system takes it. Windows has the most rules.
fn is_folder_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    !name.is_empty()
        && name.len() <= 200
        && !device
        && !name.ends_with('.')
        && !name.starts_with('.')
        && !name.contains(|c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c))
}

/// The form in which the window shows a picture.
pub(crate) fn data_url(path: &str, data: &[u8]) -> Option<Preview> {
    let mime = image_type(Path::new(path))?;
    let size = data.len() as u64;
    if size > IMAGE_LIMIT {
        return Some(Preview::TooLarge { size });
    }
    Some(Preview::Image {
        data_url: format!("data:{mime};base64,{}", BASE64_STANDARD.encode(data)),
    })
}

fn image_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}
