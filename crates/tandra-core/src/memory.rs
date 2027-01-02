//! What agents write down while they work: the progress of a task and notes
//! about the project. The search finds these and all other records.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use crate::db::now;
use crate::record::Handoff;
use crate::task::find_task;
use crate::{Agent, Error, Result, Store};

const MAX_TITLE: usize = 100;
const MAX_NOTE: usize = 4000;
const MAX_NOTES: i64 = 100;
/// So many characters of notes are in the context of a project.
const CONTEXT_NOTES: usize = 8000;
const CONTEXT_PROGRESS: usize = 5;
/// So many characters of whole notes are in the results of a search.
const WHOLE_NOTES: usize = 8000;
/// So many characters around the first match are in a result.
const EXCERPT: usize = 400;

#[derive(Debug, Clone)]
pub struct NewCheckpoint {
    pub task_id: i64,
    pub from: Agent,
    pub done: String,
    pub next: String,
    pub files: Vec<String>,
}

/// How far a task was at some time. Unlike a handoff, it changes nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Checkpoint {
    pub id: i64,
    pub task_id: i64,
    pub from: Agent,
    pub done: String,
    pub next: String,
    pub files: Vec<String>,
    pub at: String,
}

impl Checkpoint {
    fn from_row(row: &Row) -> rusqlite::Result<Checkpoint> {
        let files: String = row.get("files")?;
        Ok(Checkpoint {
            id: row.get("id")?,
            task_id: row.get("task_id")?,
            from: row.get("from_agent")?,
            done: row.get("done")?,
            next: row.get("next")?,
            files: files.lines().map(str::to_owned).collect(),
            at: row.get("at")?,
        })
    }
}

#[derive(Debug, Clone)]
pub struct NewNote {
    /// The note to replace, or `None` for a new one.
    pub id: Option<i64>,
    pub title: String,
    pub content: String,
    /// `None` is the user.
    pub from: Option<Agent>,
    /// The `updated_at` of the note that an agent has read and replaces now.
    pub seen: Option<String>,
}

/// Something about the project that every later conversation should know.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Note {
    pub id: i64,
    pub title: String,
    pub content: String,
    /// Who wrote it last. `None` is the user.
    pub from: Option<Agent>,
    pub updated_at: String,
}

impl Note {
    fn from_row(row: &Row) -> rusqlite::Result<Note> {
        Ok(Note {
            id: row.get("id")?,
            title: row.get("title")?,
            content: row.get("content")?,
            from: row.get("from_agent")?,
            updated_at: row.get("updated_at")?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ContextNote {
    pub id: i64,
    pub title: String,
    /// `None` if there was no room. The search gives it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Who saved it last: `user` or the name of an agent.
    pub from: &'static str,
    /// Only with the content, because a note can be replaced only by who has read it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordKind {
    Task,
    Handoff,
    Progress,
    Decision,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Match {
    pub kind: RecordKind,
    /// The number of the record among those of its kind.
    pub id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    /// All of a note while there is room, and a part of longer records.
    pub text: String,
    /// Whether `text` is only a part.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    /// Only to the second if the text is cut. So it never is the `updated_at`
    /// that replaces a task or a note, which only who has read it all may do.
    pub at: String,
}

impl Match {
    /// What a search for only this record asks for, except for a task.
    pub fn name(&self) -> String {
        let kind = match self.kind {
            RecordKind::Task => return format!("#{}", self.id),
            RecordKind::Handoff => "handoff",
            RecordKind::Progress => "progress",
            RecordKind::Decision => "decision",
            RecordKind::Note => "note",
        };
        format!("{kind}:{}", self.id)
    }
}

impl Store {
    pub fn save_progress(&self, project_id: i64, new: NewCheckpoint) -> Result<Checkpoint> {
        let NewCheckpoint { task_id, from, done, next, files } = new;
        if done.trim().is_empty() && next.trim().is_empty() {
            return Err(Error::Invalid("progress has no text in `done` or `next`".into()));
        }
        let files: Vec<String> =
            files.iter().map(|f| f.trim().to_owned()).filter(|f| !f.is_empty()).collect();
        let tx = self.write_tx()?;
        find_task(&tx, project_id, task_id)?;
        let at = now(&tx)?;
        tx.execute(
            "INSERT INTO task_progress (task_id, from_agent, done, next, files, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![task_id, from, done, next, files.join("\n"), at],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Checkpoint { id, task_id, from, done, next, files, at })
    }

    /// Oldest first.
    pub(crate) fn progress_of(&self, task_id: i64) -> Result<Vec<Checkpoint>> {
        let mut stmt =
            self.conn.prepare("SELECT * FROM task_progress WHERE task_id = ?1 ORDER BY id")?;
        let rows = stmt.query_map([task_id], Checkpoint::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// By task, unless a handoff has said more since.
    pub(crate) fn latest_progress(&self, project_id: i64) -> Result<HashMap<i64, Checkpoint>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM task_progress AS p WHERE id IN
                 (SELECT max(id) FROM task_progress WHERE task_id IN
                     (SELECT id FROM tasks WHERE project_id = ?1) GROUP BY task_id)
             AND NOT EXISTS
                 (SELECT 1 FROM handoffs WHERE task_id = p.task_id AND at >= p.at)",
        )?;
        let rows =
            stmt.query_map([project_id], |r| Checkpoint::from_row(r).map(|p| (p.task_id, p)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Of the unfinished tasks, newest first.
    pub(crate) fn context_progress(&self, project_id: i64) -> Result<Vec<Checkpoint>> {
        let mut latest = self.latest_progress(project_id)?;
        let open = self.list_tasks(project_id, false)?;
        let mut all: Vec<Checkpoint> = open.iter().filter_map(|t| latest.remove(&t.id)).collect();
        all.sort_by_key(|p| std::cmp::Reverse(p.id));
        all.truncate(CONTEXT_PROGRESS);
        Ok(all)
    }

    /// Those that were changed last come first.
    pub fn notes(&self, project_id: i64) -> Result<Vec<Note>> {
        let mut stmt = self.conn.prepare(
            "SELECT * FROM notes WHERE project_id = ?1 ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([project_id], Note::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn context_notes(&self, project_id: i64) -> Result<Vec<ContextNote>> {
        let mut room = CONTEXT_NOTES;
        let fit = |Note { id, title, content, from, updated_at }: Note| {
            let left = room.checked_sub(content.chars().count());
            room = left.unwrap_or(room);
            let updated_at = left.map(|_| updated_at);
            let from = from.map_or("user", Agent::as_str);
            ContextNote { id, title, content: left.map(|_| content), from, updated_at }
        };
        Ok(self.notes(project_id)?.into_iter().map(fit).collect())
    }

    pub fn save_note(&self, project_id: i64, new: NewNote) -> Result<Note> {
        let (title, content) = (new.title.trim(), new.content.trim());
        for (what, text, limit) in [("title", title, MAX_TITLE), ("content", content, MAX_NOTE)] {
            let length = text.chars().count();
            if length == 0 {
                return Err(Error::Invalid(format!("the {what} of the note is empty")));
            }
            if length > limit {
                return Err(Error::Invalid(format!(
                    "the {what} of the note has {length} characters; at most {limit} are allowed"
                )));
            }
        }
        let tx = self.write_tx()?;
        let at = now(&tx)?;
        let id = match new.id {
            Some(id) => {
                let old = find_note(&tx, project_id, id)?;
                if new.from.is_some() && new.seen.as_ref() != Some(&old.updated_at) {
                    return Err(Error::Invalid(format!(
                        "`updated_at` is not that of note {id} as it is now, so somebody may have \
                         changed it. Keep what is still right in it, and save again with \
                         `updated_at` {}. It says now:\n{}\n{}",
                        old.updated_at, old.title, old.content
                    )));
                }
                tx.execute(
                    "UPDATE notes SET title = ?1, content = ?2, from_agent = ?3, updated_at = ?4
                     WHERE id = ?5",
                    params![title, content, new.from, at, id],
                )?;
                id
            }
            None => {
                let count: i64 = tx.query_row(
                    "SELECT count(*) FROM notes WHERE project_id = ?1",
                    [project_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_NOTES {
                    return Err(Error::Invalid(format!(
                        "this project already has {MAX_NOTES} notes; change one of them instead"
                    )));
                }
                tx.execute(
                    "INSERT INTO notes (project_id, title, content, from_agent, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![project_id, title, content, new.from, at],
                )?;
                tx.last_insert_rowid()
            }
        };
        let note = find_note(&tx, project_id, id)?;
        tx.commit()?;
        Ok(note)
    }

    pub fn delete_note(&self, project_id: i64, id: i64) -> Result<()> {
        let tx = self.write_tx()?;
        find_note(&tx, project_id, id)?;
        tx.execute("DELETE FROM notes WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    /// The records that have every word of the query, newest first. `#12`
    /// means the task with this number and all that was written about it, and
    /// `note:12` the note with this number. The same goes for `handoff:`,
    /// `progress:` and `decision:`, and what is asked for so comes in full.
    pub fn search(&self, project_id: i64, query: &str, limit: usize) -> Result<Vec<Match>> {
        let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
        if words.is_empty() {
            return Err(Error::Invalid("the search has no words".into()));
        }
        let mut all = Vec::new();
        for task in self.list_tasks(project_id, true)? {
            let mut text = format!("{}\n{}", task.title, task.description);
            for item in &task.checklist {
                text.push_str(&format!("\n[{}] {}", if item.done { "x" } else { " " }, item.text));
            }
            all.push((RecordKind::Task, task.id, Some(task.id), text, task.updated_at));
        }
        let handoffs: Vec<Handoff> = self
            .conn
            .prepare("SELECT * FROM handoffs WHERE project_id = ?1")?
            .query_map([project_id], Handoff::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        for h in handoffs {
            let text = format!("{}\n{}", h.done, h.next);
            all.push((RecordKind::Handoff, h.id, Some(h.task_id), text, h.at));
        }
        let progress: Vec<Checkpoint> = self
            .conn
            .prepare(
                "SELECT * FROM task_progress
                 WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?1)",
            )?
            .query_map([project_id], Checkpoint::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        for p in progress {
            let text = format!("{}\n{}\n{}", p.done, p.next, p.files.join("\n"));
            all.push((RecordKind::Progress, p.id, Some(p.task_id), text, p.at));
        }
        for d in self.decisions(project_id)? {
            all.push((
                RecordKind::Decision,
                d.id,
                None,
                format!("{}\n{}", d.content, d.reason),
                d.at,
            ));
        }
        for n in self.notes(project_id)? {
            let text = format!("{}\n{}", n.title, n.content);
            all.push((RecordKind::Note, n.id, None, text, n.updated_at));
        }
        let mut found: Vec<Match> = all
            .into_iter()
            .filter(|(kind, id, task, text, _)| {
                let lower = text.to_lowercase();
                words.iter().all(|word| {
                    if let Some(one) = record_named(word) {
                        return one == (*kind, *id);
                    }
                    if let Some(number) = number_after(word, "#") {
                        return *task == Some(number) || names(&lower, word);
                    }
                    lower.contains(word.as_str())
                })
            })
            .map(|(kind, id, task_id, text, at)| Match { kind, id, task_id, text, cut: false, at })
            .collect();
        found.sort_by(|a, b| b.at.cmp(&a.at));
        found.truncate(limit);
        let mut room = WHOLE_NOTES;
        for one in &mut found {
            if words.iter().any(|word| record_named(word) == Some((one.kind, one.id))) {
                continue;
            }
            let size = one.text.chars().count();
            if one.kind == RecordKind::Note && size <= room {
                room -= size;
            } else if let Some(part) = excerpt(&one.text, &words, EXCERPT) {
                // Not before they are sorted, which needs all of the time.
                one.at = to_the_second(&one.at);
                one.text = part;
                one.cut = true;
            }
        }
        Ok(found)
    }
}

fn number_after(word: &str, start: &str) -> Option<i64> {
    word.strip_prefix(start)?.parse().ok()
}

/// The one record that a word like `handoff:12` means.
fn record_named(word: &str) -> Option<(RecordKind, i64)> {
    [
        ("note:", RecordKind::Note),
        ("handoff:", RecordKind::Handoff),
        ("progress:", RecordKind::Progress),
        ("decision:", RecordKind::Decision),
    ]
    .into_iter()
    .find_map(|(start, kind)| Some((kind, number_after(word, start)?)))
}

/// Whether the text has the number, and not only a longer one that begins like it.
fn names(text: &str, number: &str) -> bool {
    text.match_indices(number)
        .any(|(at, _)| !text[at + number.len()..].starts_with(|c: char| c.is_ascii_digit()))
}

fn find_note(conn: &Connection, project_id: i64, id: i64) -> Result<Note> {
    conn.query_row(
        "SELECT * FROM notes WHERE id = ?1 AND project_id = ?2",
        [id, project_id],
        Note::from_row,
    )
    .optional()?
    .ok_or_else(|| Error::Invalid(format!("note {id} was not found in this project")))
}

fn to_the_second(at: &str) -> String {
    at.split_once('.').map_or_else(|| at.to_owned(), |(seconds, _)| format!("{seconds}Z"))
}

/// `size` characters of a longer text around the first match, or `None` if it
/// is short. The words are in lower case.
pub fn excerpt(text: &str, words: &[String], size: usize) -> Option<String> {
    let chars: Vec<char> = text.trim().chars().collect();
    if chars.len() <= size {
        return None;
    }
    // Letter by letter, because the lower case of a text can be longer.
    let lower: Vec<char> = chars.iter().map(|c| c.to_lowercase().next().unwrap_or(*c)).collect();
    let at = words
        .iter()
        .filter_map(|word| {
            let word: Vec<char> = word.chars().collect();
            lower.windows(word.len()).position(|part| part == word)
        })
        .min()
        .unwrap_or(0);
    let start = at.saturating_sub(size / 4).min(chars.len() - size);
    let end = start + size;
    let part: String = chars[start..end].iter().collect();
    let (before, after) =
        (if start > 0 { "…" } else { "" }, if end < chars.len() { "…" } else { "" });
    Some(format!("{before}{part}{after}"))
}
