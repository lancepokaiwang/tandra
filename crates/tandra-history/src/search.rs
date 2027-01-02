//! Looks for words in what was said in the conversations of a project. It reads
//! the files of the tools each time, and keeps nothing of them.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use std::thread;

use memchr::memmem;
use serde::de::{Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use crate::claude::is_wrapped;
use crate::{Conversation, tokens};

/// How many conversations are found at most, and how many places in each.
const MOST_HITS: usize = 30;
const MOST_EXCERPTS: usize = 2;
const THREADS: usize = 4;
/// How many characters stand around the words.
const BEFORE: usize = 40;
const AFTER: usize = 80;
/// A longer line can only be a broken one. The servers of the tools do not take
/// so much at once.
const LINE_LIMIT: u64 = 64 * 1024 * 1024;
/// A small packed file could become endless.
const UNPACKED_LIMIT: u64 = 4 * 1024 * 1024 * 1024;
/// After so many lines, it looks whether the user still wants the answer.
const LINES_AT_ONCE: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Excerpt {
    pub before: String,
    /// The words as they are in the text.
    pub hit: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub conversation: Conversation,
    pub excerpts: Vec<Excerpt>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Found {
    /// The newest first.
    pub hits: Vec<Hit>,
    /// Whether there can be others.
    pub more: bool,
    /// How many files could not be read.
    pub failed: usize,
}

/// `all` has the newest first. `None` if it was stopped.
pub fn search(
    all: Vec<(PathBuf, Conversation)>,
    words: &str,
    go_on: &(dyn Fn() -> bool + Sync),
    step: &(dyn Fn(usize, usize) + Sync),
) -> Option<Found> {
    let words = Words::new(words);
    if words.0.is_empty() {
        return Some(Found::default());
    }
    let (next, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let found = Mutex::new((Vec::new(), 0));
    let lock = || found.lock().unwrap_or_else(PoisonError::into_inner);
    thread::scope(|scope| {
        for _ in 0..THREADS.min(all.len()) {
            scope.spawn(|| {
                // Those that were begun are newer than all that are left.
                while go_on() && lock().0.len() < MOST_HITS {
                    let at = next.fetch_add(1, Ordering::Relaxed);
                    let Some((file, _)) = all.get(at) else { break };
                    match read(file, &words, go_on) {
                        Ok(excerpts) if excerpts.is_empty() => {}
                        Ok(excerpts) => lock().0.push((at, excerpts)),
                        // The tool has deleted it since.
                        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                        Err(_) => lock().1 += 1,
                    }
                    step(done.fetch_add(1, Ordering::Relaxed) + 1, all.len());
                }
            });
        }
    });
    if !go_on() {
        return None;
    }
    let (mut hits, failed) = found.into_inner().unwrap_or_else(PoisonError::into_inner);
    hits.sort_by_key(|(at, _)| *at);
    let more = hits.len() > MOST_HITS || next.into_inner() < all.len();
    let conversation = |at: usize| all[at].1.clone();
    let hits = hits.into_iter().take(MOST_HITS);
    let hits =
        hits.map(|(at, excerpts)| Hit { conversation: conversation(at), excerpts }).collect();
    Some(Found { hits, more, failed })
}

/// The files of these threads that Codex still has, packed or not.
pub fn codex_files(home: &Path, threads: Vec<Conversation>) -> Vec<(PathBuf, Conversation)> {
    /// The length of an id, which is the last part of the name.
    const ID: usize = 36;
    let mut files = Vec::new();
    tokens::walk(&home.join("sessions"), &mut files);
    let mut by_id = HashMap::new();
    for file in files {
        let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let packed = name.ends_with(".zst");
        let Some(name) = name.trim_end_matches(".zst").strip_suffix(".jsonl") else { continue };
        let Some(id) = name.len().checked_sub(ID).and_then(|at| name.get(at..)) else { continue };
        // Both are there while Codex packs it.
        if !packed || !by_id.contains_key(id) {
            by_id.insert(id.to_owned(), file);
        }
    }
    threads.into_iter().filter_map(|thread| Some((by_id.remove(&thread.id)?, thread))).collect()
}

fn read(file: &Path, words: &Words, go_on: &dyn Fn() -> bool) -> io::Result<Vec<Excerpt>> {
    let name = file.to_string_lossy();
    let input = File::open(file)?;
    if name.ends_with(".zst") {
        let unpacked = ruzstd::decoding::StreamingDecoder::new(BufReader::new(input));
        codex(unpacked.map_err(io::Error::other)?.take(UNPACKED_LIMIT), words, go_on)
    } else if is_codex(&name) {
        codex(input, words, go_on)
    } else {
        claude(input, words, go_on)
    }
}

/// A conversation of Claude Code only has its id as its name.
fn is_codex(name: &str) -> bool {
    name.rsplit(['/', '\\']).next().is_some_and(|name| name.starts_with("rollout-"))
}

/// Calls `each` with every line until the user has enough of it.
fn lines(
    input: impl Read,
    go_on: &dyn Fn() -> bool,
    mut each: impl FnMut(&[u8]),
) -> io::Result<()> {
    let mut input = BufReader::with_capacity(1 << 18, input);
    let mut line = Vec::new();
    for count in 1_usize.. {
        line.clear();
        if (&mut input).take(LINE_LIMIT).read_until(b'\n', &mut line)? == 0 {
            break;
        }
        each(&line);
        if count.is_multiple_of(LINES_AT_ONCE) && !go_on() {
            break;
        }
    }
    Ok(())
}

fn has(line: &[u8], part: &str) -> bool {
    memmem::find(line, part.as_bytes()).is_some()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeLine<'a> {
    r#type: Option<String>,
    uuid: Option<String>,
    parent_uuid: Option<String>,
    logical_parent_uuid: Option<String>,
    is_sidechain: Option<bool>,
    is_meta: Option<bool>,
    is_compact_summary: Option<bool>,
    #[serde(borrow)]
    message: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Message {
    content: Texts,
}

/// The texts in the content of a message, without the steps and their results.
struct Texts(Vec<String>);

#[derive(Deserialize)]
struct Block {
    r#type: Option<String>,
    text: Option<String>,
}

impl<'de> Deserialize<'de> for Texts {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        struct Content;
        impl<'de> Visitor<'de> for Content {
            type Value = Texts;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("the content of a message")
            }

            fn visit_str<E>(self, text: &str) -> Result<Texts, E> {
                Ok(Texts(vec![text.to_owned()]))
            }

            fn visit_unit<E>(self) -> Result<Texts, E> {
                Ok(Texts(Vec::new()))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut blocks: A) -> Result<Texts, A::Error> {
                let mut texts = Vec::new();
                while let Some(block) = blocks.next_element::<Block>()? {
                    let kind = block.r#type.as_deref();
                    if matches!(kind, Some("text" | "input_text" | "output_text")) {
                        texts.extend(block.text);
                    }
                }
                Ok(Texts(texts))
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Texts, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Texts(Vec::new()))
            }
        }
        input.deserialize_any(Content)
    }
}

/// Going back to an earlier message leaves the rest in the file, on a branch
/// that ends. So the places are found first, and then the way from the last
/// message back to the beginning.
fn claude(input: impl Read, words: &Words, go_on: &dyn Fn() -> bool) -> io::Result<Vec<Excerpt>> {
    let mut parents = HashMap::new();
    let mut places = Vec::new();
    let mut last = None;
    lines(input, go_on, |line| {
        let Ok(line) = serde_json::from_slice::<ClaudeLine>(line) else { return };
        let is_user = line.r#type.as_deref() == Some("user");
        let said = is_user || line.r#type.as_deref() == Some("assistant");
        if said && line.is_sidechain != Some(true) {
            // A summary repeats what was said, and nobody has said it.
            if line.is_meta != Some(true)
                && line.is_compact_summary != Some(true)
                && let Some(message) = line.message
                && let Ok(message) = serde_json::from_str::<Message>(message.get())
            {
                let mut texts = message.content.0.into_iter();
                let place = texts
                    .find_map(|text| words.find(&text).filter(|_| !is_user || !is_wrapped(&text)));
                places.extend(place.map(|place| (line.uuid.clone(), place)));
            }
            last = line.uuid.clone().or(last.take());
        }
        if let Some(id) = line.uuid {
            parents.insert(id, line.parent_uuid.or(line.logical_parent_uuid));
        }
    })?;
    if places.is_empty() {
        return Ok(Vec::new());
    }
    let mut branch = HashSet::new();
    let mut next = last;
    while let Some(id) = next {
        next = parents.remove(&id).flatten();
        branch.insert(id);
    }
    let ours =
        places.into_iter().filter(|(id, _)| id.as_ref().is_none_or(|id| branch.contains(id)));
    Ok(ours.map(|(_, place)| place).take(MOST_EXCERPTS).collect())
}

#[derive(Deserialize)]
struct CodexLine {
    r#type: String,
    payload: CodexPayload,
}

#[derive(Deserialize)]
struct CodexPayload {
    r#type: Option<String>,
    role: Option<String>,
    content: Option<Texts>,
    num_turns: Option<usize>,
}

fn codex(input: impl Read, words: &Words, go_on: &dyn Fn() -> bool) -> io::Result<Vec<Excerpt>> {
    let mut turns = 0_usize;
    let mut places = Vec::new();
    lines(input, go_on, |line| {
        // Most lines are steps and their results.
        if !has(line, r#""message""#) && !has(line, r#""thread_rolled_back""#) {
            return;
        }
        let Ok(line) = serde_json::from_slice::<CodexLine>(line) else { return };
        let about = line.payload;
        match (line.r#type.as_str(), about.r#type.as_deref()) {
            ("event_msg", Some("thread_rolled_back")) => {
                turns = turns.saturating_sub(about.num_turns.unwrap_or(0));
                places.retain(|(turn, _)| *turn <= turns);
            }
            ("response_item", Some("message")) => {
                let mut texts = about.content.map_or(Vec::new(), |content| content.0);
                match about.role.as_deref() {
                    Some("user") => {
                        texts.retain(|text| !is_added(text));
                        if texts.is_empty() {
                            return;
                        }
                        turns += 1;
                    }
                    Some("assistant") => {}
                    _ => return,
                }
                let place = texts.iter().find_map(|text| words.find(text));
                places.extend(place.map(|place| (turns, place)));
            }
            _ => {}
        }
    })?;
    Ok(places.into_iter().map(|(_, place)| place).take(MOST_EXCERPTS).collect())
}

/// What Codex itself tells the model in the name of the user.
fn is_added(text: &str) -> bool {
    let text = text.trim_start();
    is_wrapped(text) || text.starts_with("# AGENTS.md instructions") || text.starts_with("<skill>")
}

/// What is looked for, in the form in which capitals do not count.
struct Words(String);

fn fold(text: &str) -> impl Iterator<Item = char> {
    text.chars().flat_map(char::to_lowercase)
}

/// On one line, with single spaces.
fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Words {
    fn new(words: &str) -> Self {
        Self(fold(&flat(words)).collect())
    }

    /// The first place in the text where the words are.
    fn find(&self, text: &str) -> Option<Excerpt> {
        let text = flat(text);
        let folded: String = fold(&text).collect();
        let start = folded.find(&self.0)?;
        let end = start + self.0.len();
        // One character can become several, and of another length.
        let (mut at, mut from, mut to) = (0, None, text.len());
        for (place, c) in text.char_indices() {
            if at >= end {
                to = place;
                break;
            }
            at += c.to_lowercase().map(char::len_utf8).sum::<usize>();
            if at > start {
                from = from.or(Some(place));
            }
        }
        let from = from?;
        let (before, after) = (&text[..from], &text[to..]);
        let first = before.char_indices().rev().nth(BEFORE).map(|(at, c)| at + c.len_utf8());
        let last = after.char_indices().nth(AFTER).map(|(at, _)| at);
        Some(Excerpt {
            before: first.map_or(before.to_owned(), |at| format!("…{}", &before[at..])),
            hit: text[from..to].to_owned(),
            after: last.map_or(after.to_owned(), |at| format!("{}…", &after[..at])),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_that_change_their_length_are_cut_at_the_right_place() {
        let found = Words::new("x").find("İİ ẞ X ß").unwrap();
        assert_eq!((&*found.before, &*found.hit, &*found.after), ("İİ ẞ ", "X", " ß"));
        // Half of the one in the text.
        assert_eq!(Words::new("i").find("aİb").unwrap().hit, "İ");
        assert_eq!(Words::new("視").find("鎖視窗").unwrap().before, "鎖");
        assert_eq!(Words::new("a").find(""), None);
    }
}
