use std::fs;
use std::io::Read;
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
    Text { text: String, truncated: bool },
    Image { data_url: String },
    Binary { size: u64 },
    TooLarge { size: u64 },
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
    if let Some(mime) = image_type(&path) {
        if size > IMAGE_LIMIT {
            return Ok(Preview::TooLarge { size });
        }
        let data = BASE64_STANDARD.encode(fs::read(&path)?);
        return Ok(Preview::Image { data_url: format!("data:{mime};base64,{data}") });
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
    Ok(Preview::Text { text: String::from_utf8_lossy(&bytes).into_owned(), truncated })
}

fn image_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}
