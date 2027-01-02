//! The pictures that stand for projects.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use base64::prelude::{BASE64_STANDARD, Engine};
use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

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
    if ending == "svg" && !fs::read_to_string(source).is_ok_and(|svg| only_draws(&svg)) {
        return Err(Error::Icon);
    }
    fs::create_dir_all(folder)?;
    let new = folder.join(format!("{project}.new"));
    fs::copy(source, &new)?;
    forget_icon(folder, project)?;
    Ok(fs::rename(new, folder.join(format!("{project}.{ending}")))?)
}

/// Keeps an SVG document that was drawn for the project.
pub fn keep_drawing(folder: &Path, project: i64, svg: &str) -> Result<()> {
    if !svg.starts_with("<svg") || svg.len() as u64 > OWN_LIMIT || !only_draws(svg) {
        return Err(Error::Icon);
    }
    fs::create_dir_all(folder)?;
    let new = folder.join(format!("{project}.new"));
    fs::write(&new, svg)?;
    forget_icon(folder, project)?;
    Ok(fs::rename(new, folder.join(format!("{project}.svg")))?)
}

/// Whether an SVG document has no scripts and loads nothing. The window runs
/// neither in a picture, so this is only a second lock.
fn only_draws(svg: &str) -> bool {
    let mut reader = Reader::from_str(svg.trim_start_matches('\u{feff}'));
    let mut open = 0_usize;
    // What a <style> has said so far.
    let mut style: Option<String> = None;
    loop {
        let fine = match reader.read_event() {
            Ok(Event::Start(tag)) => {
                open += 1;
                let fine = style.is_none() && is_harmless(&tag);
                if tag.local_name().as_ref().eq_ignore_ascii_case("style") {
                    style = Some(String::new());
                }
                fine
            }
            Ok(Event::Empty(tag)) => style.is_none() && is_harmless(&tag),
            Ok(Event::End(_)) => {
                open = open.saturating_sub(1);
                // No other tag can be in a <style>, so this is its end.
                style.take().is_none_or(|css| !css.contains('\\') && stays_inside(&css))
            }
            Ok(Event::Text(text)) => {
                style.iter_mut().for_each(|css| css.push_str(&text));
                true
            }
            Ok(Event::CData(text)) => {
                style.iter_mut().for_each(|css| css.push_str(&text));
                true
            }
            Ok(Event::GeneralRef(word)) => style.as_mut().is_none_or(|css| {
                let meant = resolve_predefined_entity(&word);
                meant.map(|text| css.push_str(text)).is_some()
            }),
            Ok(Event::PI(order)) => !order.target().eq_ignore_ascii_case("xml-stylesheet"),
            // It can define words that stand for other tags, and add to the tags.
            Ok(Event::DocType(text)) => !text.split_once('[').is_some_and(|(_, own)| {
                own.contains(['&', '%'])
                    || ["<!ATTLIST", PAGE].iter().any(|word| own.contains(word))
                    || has_tag(own)
            }),
            Ok(Event::Eof) => return open == 0,
            Ok(_) => true,
            Err(_) => false,
        };
        if !fine {
            return false;
        }
    }
}

/// What makes a tag one of a web page.
const PAGE: &str = "w3.org/1999/xhtml";

/// Apart from `<!ENTITY` and the like.
fn has_tag(text: &str) -> bool {
    text.split('<').skip(1).any(|rest| !rest.starts_with('!'))
}

/// Without spaces and the like, which browsers leave out in an address.
fn packed(text: &str) -> String {
    text.chars().filter(|c| *c > ' ').collect::<String>().to_lowercase()
}

/// Whether a style loads nothing but what is in the drawing itself.
fn stays_inside(css: &str) -> bool {
    let css = packed(css);
    let mut places = css.split("url(").skip(1).map(|place| place.trim_start_matches(['"', '\'']));
    !css.contains("@import")
        && !css.contains("image-set(")
        && places.all(|place| place.starts_with('#') || place.starts_with("data:"))
}

fn is_harmless(tag: &BytesStart) -> bool {
    let name = tag.local_name().as_ref().to_lowercase();
    if ["script", "foreignobject", "handler"].contains(&name.as_str()) {
        return false;
    }
    let moves = name == "set" || name.starts_with("animate");
    tag.attributes().all(|attribute| {
        let Ok(attribute) = attribute else { return false };
        let (full, key) = (attribute.key.as_ref(), attribute.key.local_name());
        let key = key.as_ref().to_lowercase();
        if full.to_lowercase().starts_with("on") {
            return false;
        }
        let Ok(value) = attribute.normalized_value(XmlVersion::Implicit1_0) else {
            // A word of the document itself, as some programs use for `xmlns`.
            return full == "xmlns" || full.starts_with("xmlns:");
        };
        let value = packed(&value);
        // Only a link that the user would have to click may lead outside.
        let loads = match key.as_str() {
            "href" => name != "a",
            "src" | "srcset" | "srcdoc" | "data" | "poster" | "base" => true,
            _ => false,
        };
        let inside = value.is_empty() || value.starts_with('#') || value.starts_with("data:image/");
        // Tags of web pages can do much more than draw.
        let is_page = full.starts_with("xmlns") && value.ends_with(PAGE);
        // Drawing programs keep paths of Windows in attributes of their own.
        let hides = value.contains('\\') && !full.contains(':');
        !value.contains("javascript:")
            && (!loads || inside)
            && !(moves && key == "attributename" && value.ends_with("href"))
            && !hides
            && !is_page
            && stays_inside(&value)
    })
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
