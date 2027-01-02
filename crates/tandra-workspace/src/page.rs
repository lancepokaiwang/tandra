//! Web pages of a project, for a frame that is shut off from Tandra's window.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

use crate::files::resolve;
use crate::{Error, Result};

/// A film in memory would be too much.
const LIMIT: u64 = 50 * 1024 * 1024;

/// The frame has no origin of its own, so the browser refuses it a storage and
/// new windows. This gives it a storage that is forgotten with the page, and
/// asks the window to open links that lead elsewhere.
const HELP: &str = "<script>(()=>{\
const box=()=>{const all={};const of=(name,value)=>Object.defineProperty(all,name,{value});\
of('getItem',k=>Object.hasOwn(all,k)&&Object.keys(all).includes(`${k}`)?all[k]:null);\
of('setItem',(k,v)=>{all[k]=`${v}`});of('removeItem',k=>{delete all[k]});\
of('clear',()=>Object.keys(all).forEach(k=>delete all[k]));of('key',i=>Object.keys(all)[i]??null);\
Object.defineProperty(all,'length',{get:()=>Object.keys(all).length});return all};\
for(const name of['localStorage','sessionStorage'])try{window[name]}catch{\
Object.defineProperty(window,name,{value:box()})}\
addEventListener('click',e=>{const a=e.composedPath().find(one=>one.tagName==='A'&&one.href);\
if(!a||e.defaultPrevented)return;const far=new URL(a.href,location);\
if(far.host===location.host){if(a.target==='_blank'){e.preventDefault();location=a.href}return}\
if(!/^https?:$/.test(far.protocol))return;\
e.preventDefault();top.postMessage({tandraLink:far.href},'*')});\
document.currentScript.remove()})()</script>";

/// Starts the path of a file from the top of the project. What a page itself
/// starts with `/` means the top of a web site, and has no such start.
pub const TOP: &str = "/~/";

/// The pages that are or were shown, by their key. Nobody can guess it: a page
/// must not reach the files of another project.
#[derive(Default)]
pub struct Pages(Mutex<HashMap<String, Page>>);

struct Page {
    root: PathBuf,
    file: String,
    /// What it has asked for, and what was there then. A file that was missing
    /// can still come.
    asked: HashMap<String, State>,
    version: u32,
}

/// The file, and when it was changed last.
type State = Option<(PathBuf, Option<SystemTime>)>;

/// A page could ask for new names without an end.
const MOST: usize = 200;

/// A part of a page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    /// The name decides what it is.
    pub name: String,
    pub data: Vec<u8>,
    /// Whether a script of the page may read it. Only what web pages are made
    /// of: a page can send away what it reads.
    pub readable: bool,
    pub utf8: bool,
}

impl Pages {
    /// The key of the page `rel`, and a version that grows when something that
    /// it has asked for was changed.
    pub fn open(&self, root: &Path, rel: &str) -> Result<(String, u32)> {
        if !resolve(root, rel)?.is_file() {
            return Err(Error::NotFound);
        }
        let mut pages = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let known = pages.iter().find(|(_, page)| page.root == root && page.file == rel);
        let key = match known {
            Some((key, _)) => key.clone(),
            None => new_key()?,
        };
        let page = pages.entry(key.clone()).or_insert_with(|| Page {
            root: root.to_owned(),
            file: rel.to_owned(),
            asked: HashMap::new(),
            version: 0,
        });
        if page.asked.iter().any(|(path, then)| state(root, rel, path) != *then) {
            // The page asks again for what it needs now.
            page.asked.clear();
            page.version += 1;
        }
        Ok((key, page.version))
    }

    /// What the page `key` gets for `path`.
    pub fn load(&self, key: &str, path: &str) -> Result<Part> {
        let lock = || self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let (root, file) = {
            let pages = lock();
            let page = pages.get(key).ok_or(Error::NotFound)?;
            (page.root.clone(), page.file.clone())
        };
        // Before the file is read, so that no change is missed.
        let then = state(&root, &file, path);
        if let Some(page) = lock().get_mut(key)
            && (page.asked.len() < MOST || page.asked.contains_key(path))
        {
            page.asked.insert(path.to_owned(), then);
        }
        let found = find(&root, &file, path)?;
        if fs::metadata(&found)?.len() > LIMIT {
            return Err(Error::NotFound);
        }
        let mut data = fs::read(&found)?;
        let name = found.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        let ending = name.rsplit_once('.').map_or("", |(_, ending)| ending);
        let utf8 = std::str::from_utf8(&data).is_ok();
        if matches!(ending, "html" | "htm") && !data.starts_with(&[0xff, 0xfe]) {
            let at = after_doctype(&data);
            data.splice(at..at, HELP.bytes());
        }
        let readable = READABLE.contains(&ending);
        Ok(Part { name, data, readable, utf8 })
    }
}

fn new_key() -> Result<String> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|e| std::io::Error::other(e.to_string()))?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn state(root: &Path, page: &str, path: &str) -> State {
    let file = find(root, page, path).ok()?;
    let then = fs::metadata(&file).and_then(|meta| meta.modified()).ok();
    Some((file, then))
}

/// Modules and fonts do not load without this.
const READABLE: &[&str] = &[
    "js", "mjs", "css", "wasm", "woff", "woff2", "ttf", "otf", "png", "jpg", "jpeg", "gif", "webp",
    "svg", "avif", "ico", "bmp",
];

/// The file for a path that a page asks for. One that starts with `/` is looked
/// for in the folder of the page, and then in those above it.
fn find(root: &Path, page: &str, path: &str) -> Result<PathBuf> {
    let real = fs::canonicalize(root)?;
    let home = resolve(root, page)?.parent().ok_or(Error::NotFound)?.to_owned();
    let (path, folders) = match path.strip_prefix(TOP) {
        Some(path) => (path, vec![real.as_path()]),
        None => (path, home.ancestors().take_while(|f| f.starts_with(&real)).collect()),
    };
    let path = path.trim_matches('/');
    for folder in folders {
        let inside = folder.strip_prefix(&real).map_err(|_| Error::Outside)?;
        let rel = inside.iter().map(|part| part.to_string_lossy()).collect::<Vec<_>>().join("/");
        let rel = [rel.as_str(), path].into_iter().filter(|part| !part.is_empty());
        let mut file = match resolve(root, &rel.collect::<Vec<_>>().join("/")) {
            Err(Error::Outside) => return Err(Error::Outside),
            Err(_) => continue,
            Ok(file) => file,
        };
        if file.is_dir() {
            let index = file.join("index.html");
            // This one can be a link of its own.
            let index = index.strip_prefix(&real).map_err(|_| Error::Outside)?;
            let index: Vec<_> = index.iter().map(|part| part.to_string_lossy()).collect();
            file = match resolve(root, &index.join("/")) {
                Err(Error::Outside) => return Err(Error::Outside),
                Err(_) => continue,
                Ok(file) => file,
            };
        }
        if !file.is_file() {
            continue;
        }
        // Names with a dot are settings, often with keys in them. The page
        // itself may be in such a folder.
        let hidden = |part: &Path| {
            part.file_name().is_some_and(|name| name.to_string_lossy().starts_with('.'))
        };
        let parts = file.ancestors().take_while(|part| *part != real);
        if parts.into_iter().any(|part| hidden(part) && !home.starts_with(part)) {
            return Err(Error::Outside);
        }
        return Ok(file);
    }
    Err(Error::NotFound)
}

/// Anything before the doctype would change how the browser draws the page.
fn after_doctype(data: &[u8]) -> usize {
    let begin = if data.starts_with(&[0xef, 0xbb, 0xbf]) { 3 } else { 0 };
    let mut at = begin;
    loop {
        at += data[at..].iter().take_while(|byte| byte.is_ascii_whitespace()).count();
        let rest = &data[at..];
        let end = |mark: &[u8]| rest.windows(mark.len()).position(|part| part == mark);
        if rest.starts_with(b"<!--") {
            let Some(length) = end(b"-->") else { return begin };
            at += length + 3;
        } else if rest.starts_with(b"<?") {
            let Some(length) = end(b">") else { return begin };
            at += length + 1;
        } else if rest.len() > 9 && rest[..9].eq_ignore_ascii_case(b"<!doctype") {
            return end(b">").map_or(begin, |length| at + length + 1);
        } else {
            return begin;
        }
    }
}
