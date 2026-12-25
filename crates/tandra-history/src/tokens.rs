//! How many tokens each month took. The tools delete old conversations, so the
//! sums are kept in a file of our own. Numbers, names of models, folders and
//! paths of the records go there, and a number made from the id of each
//! request, but nothing that was said.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use memchr::memmem;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::{Homes, Tool, antigravity, paths};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    modified INTEGER NOT NULL,
    size INTEGER NOT NULL
) WITHOUT ROWID;
-- Only ever grows, whatever happens to the files.
CREATE TABLE IF NOT EXISTS spent (
    tool TEXT NOT NULL,
    folder TEXT NOT NULL,
    month TEXT NOT NULL,
    model TEXT NOT NULL,
    long INTEGER NOT NULL,
    fast INTEGER NOT NULL,
    input INTEGER NOT NULL,
    cached INTEGER NOT NULL,
    write_short INTEGER NOT NULL,
    write_long INTEGER NOT NULL,
    output INTEGER NOT NULL,
    PRIMARY KEY (tool, folder, month, model, long, fast)
) WITHOUT ROWID;
-- What is in the sums already. The same request can be in several files, for
-- example if a conversation goes on in a new one.
CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY);
";

/// More would not be faster, and the computer has other things to do.
const READERS: usize = 4;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Tokens {
    /// Without those of the cache.
    pub input: i64,
    /// Read from the cache.
    pub cached: i64,
    /// Written to the cache for some minutes.
    pub write_short: i64,
    /// Written to the cache for an hour or more.
    pub write_long: i64,
    pub output: i64,
}

impl Tokens {
    fn add(&mut self, more: Tokens) {
        self.input += more.input;
        self.cached += more.cached;
        self.write_short += more.write_short;
        self.write_long += more.write_long;
        self.output += more.output;
    }

    fn prompt(&self) -> i64 {
        self.input + self.cached + self.write_short + self.write_long
    }
}

/// What one model took in one month.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Spent {
    pub tool: Tool,
    /// `None` for folders that belong to no project.
    pub project_id: Option<i64>,
    /// Like `2026-12`, in local time.
    pub month: String,
    pub model: String,
    /// The prompts were so long that they have a higher price.
    pub long: bool,
    /// The faster mode, which has a higher price.
    pub fast: bool,
    #[serde(flatten)]
    pub tokens: Tokens,
}

/// Prompts above this have a higher price:
/// <https://platform.claude.com/docs/en/about-claude/pricing>
/// <https://developers.openai.com/api/docs/pricing>
fn long_prompt(model: &str) -> i64 {
    if model.starts_with("claude-haiku-5-5") {
        100_000
    } else if model.starts_with("gpt-") && !model.ends_with("-mini") {
        272_000
    } else {
        i64::MAX
    }
}

struct Request {
    /// The same in every file that has it.
    id: String,
    at: String,
    model: String,
    fast: bool,
    tokens: Tokens,
}

struct Source {
    tool: Tool,
    path: PathBuf,
    /// If it is known before the file is read.
    folder: Option<String>,
    modified: i64,
    size: i64,
}

pub struct Ledger(Connection);

impl Ledger {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(10))?;
        db.execute_batch(SCHEMA)?;
        Ok(Self(db))
    }

    /// Reads the files that have changed, and returns how many could not be.
    pub fn update(&mut self, homes: &Homes) -> rusqlite::Result<usize> {
        let mut sources = claude_files(&homes.claude);
        sources.extend(codex_files(&homes.codex));
        sources.extend(antigravity_files(&homes.gemini));
        let known = self.known()?;
        sources.retain(|s| known.get(&*s.path.to_string_lossy()) != Some(&(s.modified, s.size)));
        // The first file with a request is the one where it was sent.
        sources.sort_by_key(|s| s.modified);
        let read = read_all(&sources);
        let tx = self.0.transaction()?;
        let mut failed = 0;
        for (source, found) in sources.iter().zip(read) {
            match found {
                Some((folder, requests)) => store(&tx, source, &folder, requests)?,
                // The next time may go better. Those that are gone are no loss.
                None => failed += usize::from(source.path.exists()),
            }
        }
        tx.commit()?;
        Ok(failed)
    }

    fn known(&self) -> rusqlite::Result<HashMap<String, (i64, i64)>> {
        let mut query = self.0.prepare("SELECT path, modified, size FROM files")?;
        let rows = query.query_map([], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?;
        rows.collect()
    }

    /// All sums, with the project that each folder belongs to.
    pub fn spent(&self, projects: &[(i64, PathBuf)]) -> rusqlite::Result<Vec<Spent>> {
        let mut projects: Vec<_> =
            projects.iter().map(|(id, path)| (*id, paths::Project::new(path), path)).collect();
        // Of a project inside another one, the inner one counts.
        projects.sort_by_key(|(.., path)| std::cmp::Reverse(path.as_os_str().len()));
        let mut query = self.0.prepare(
            "SELECT tool, folder, month, model, long, fast, input, cached,
                    write_short, write_long, output
             FROM spent",
        )?;
        let mut owners: HashMap<String, Option<i64>> = HashMap::new();
        type Key = (String, Option<i64>, String, String, bool, bool);
        let mut sums: BTreeMap<Key, Tokens> = BTreeMap::new();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let folder: String = row.get(1)?;
            let project = *owners.entry(folder).or_insert_with_key(|folder| {
                projects.iter().find(|(_, p, _)| p.holds(folder)).map(|(id, ..)| *id)
            });
            let (month, model): (String, String) = (row.get(2)?, row.get(3)?);
            let key = (month, project, row.get::<_, String>(0)?, model, row.get(4)?, row.get(5)?);
            sums.entry(key).or_default().add(Tokens {
                input: row.get(6)?,
                cached: row.get(7)?,
                write_short: row.get(8)?,
                write_long: row.get(9)?,
                output: row.get(10)?,
            });
        }
        let spent = |((month, project_id, tool, model, long, fast), tokens): (Key, _)| Spent {
            tool: tool_of(&tool),
            project_id,
            month,
            model,
            long,
            fast,
            tokens,
        };
        Ok(sums.into_iter().map(spent).collect())
    }
}

fn name_of(tool: Tool) -> &'static str {
    match tool {
        Tool::Claude => "claude",
        Tool::Codex => "codex",
        Tool::Antigravity => "antigravity",
    }
}

fn tool_of(name: &str) -> Tool {
    match name {
        "claude" => Tool::Claude,
        "codex" => Tool::Codex,
        _ => Tool::Antigravity,
    }
}

type Read1 = Option<(String, Vec<Request>)>;

fn read_all(sources: &[Source]) -> Vec<Read1> {
    let next = AtomicUsize::new(0);
    let done: Mutex<Vec<Read1>> = Mutex::new(sources.iter().map(|_| None).collect());
    std::thread::scope(|scope| {
        for _ in 0..READERS.min(sources.len()) {
            scope.spawn(|| {
                while let i = next.fetch_add(1, Ordering::Relaxed)
                    && let Some(source) = sources.get(i)
                {
                    let read = match source.tool {
                        Tool::Claude => read_claude(&source.path),
                        Tool::Codex => read_codex(&source.path),
                        Tool::Antigravity => read_antigravity(source),
                    };
                    if let (Ok(read), Ok(mut done)) = (read, done.lock()) {
                        done[i] = Some(read);
                    }
                }
            });
        }
    });
    done.into_inner().unwrap_or_default()
}

fn store(
    db: &Connection,
    source: &Source,
    folder: &str,
    requests: Vec<Request>,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO files VALUES (?1, ?2, ?3)",
        params![source.path.to_string_lossy(), source.modified, source.size],
    )?;
    let mut claim = db.prepare_cached("INSERT OR IGNORE INTO requests VALUES (?1)")?;
    let mut month = db.prepare_cached("SELECT strftime('%Y-%m', ?1, 'localtime')")?;
    let mut sums: HashMap<_, Tokens> = HashMap::new();
    for request in requests {
        let at: Option<String> = month.query_row([&request.at], |row| row.get(0))?;
        let Some(at) = at else { continue };
        if claim.execute([number(&request.id)])? == 0 {
            continue;
        }
        let long = request.tokens.prompt() > long_prompt(&request.model);
        sums.entry((at, request.model, long, request.fast)).or_default().add(request.tokens);
    }
    let mut add = db.prepare_cached(
        "INSERT INTO spent VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT DO UPDATE SET
             input = input + excluded.input,
             cached = cached + excluded.cached,
             write_short = write_short + excluded.write_short,
             write_long = write_long + excluded.write_long,
             output = output + excluded.output",
    )?;
    for ((month, model, long, fast), t) in sums {
        add.execute(params![
            name_of(source.tool),
            folder,
            month,
            model,
            long,
            fast,
            t.input,
            t.cached,
            t.write_short,
            t.write_long,
            t.output
        ])?;
    }
    Ok(())
}

/// FNV-1a, which gives the same number in every version of Tandra. Among a
/// million requests, two get the same one once in tens of millions of times.
fn number(id: &str) -> i64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in id.bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    }
    hash.cast_signed()
}

/// Every file below `folder`.
fn walk(folder: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        // Links are not followed, so this always ends.
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => walk(&entry.path(), found),
            Ok(kind) if kind.is_file() => found.push(entry.path()),
            _ => {}
        }
    }
}

fn source(tool: Tool, path: PathBuf) -> Option<Source> {
    let about = path.metadata().ok()?;
    let modified = about.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    let modified = i64::try_from(modified.as_millis()).ok()?;
    let size = i64::try_from(about.len()).ok()?;
    Some(Source { tool, path, folder: None, modified, size })
}

/// `projects/<folder>/<conversation>.jsonl`, and more below for subagents.
fn claude_files(home: &Path) -> Vec<Source> {
    let mut files = Vec::new();
    walk(&home.join("projects"), &mut files);
    files.retain(|file| file.extension().is_some_and(|e| e == "jsonl"));
    files.into_iter().filter_map(|file| source(Tool::Claude, file)).collect()
}

/// Old ones are packed, and may be moved to the archive.
fn codex_files(home: &Path) -> Vec<Source> {
    let mut files = Vec::new();
    walk(&home.join("sessions"), &mut files);
    walk(&home.join("archived_sessions"), &mut files);
    let ours = |file: &PathBuf| {
        let name = file.to_string_lossy();
        name.ends_with(".jsonl") || name.ends_with(".jsonl.zst")
    };
    files.into_iter().filter(ours).filter_map(|file| source(Tool::Codex, file)).collect()
}

/// One database for each conversation.
fn antigravity_files(home: &Path) -> Vec<Source> {
    let mut sources = Vec::new();
    for folder in antigravity::FOLDERS {
        let folder = home.join(folder);
        let places = antigravity::places(&folder.join("conversation_summaries.db"));
        for file in fs::read_dir(folder.join("conversations")).into_iter().flatten().flatten() {
            let file = file.path();
            if file.extension().is_none_or(|e| e != "db") {
                continue;
            }
            let place = places.get(&name(&file)).cloned();
            // What is new may be in the log beside it.
            let mut log = file.as_os_str().to_owned();
            log.push("-wal");
            let Some(mut found) = source(Tool::Antigravity, file) else { continue };
            if let Some(log) = source(Tool::Antigravity, log.into()) {
                found.modified = found.modified.max(log.modified);
                found.size += log.size;
            }
            found.folder = place;
            sources.push(found);
        }
    }
    sources
}

fn name(file: &Path) -> String {
    file.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

/// Calls `each` with every line that holds one of the `words`.
fn lines(input: impl Read, words: &[&str], mut each: impl FnMut(&[u8])) -> io::Result<()> {
    let words: Vec<_> = words.iter().map(|word| memmem::Finder::new(*word)).collect();
    let mut input = BufReader::with_capacity(1 << 18, input);
    let mut line = Vec::new();
    while input.read_until(b'\n', &mut line)? > 0 {
        if words.iter().any(|word| word.find(&line).is_some()) {
            each(&line);
        }
        line.clear();
    }
    Ok(())
}

#[derive(Deserialize)]
struct ClaudeLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    message: Option<ClaudeMessage>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    id: Option<String>,
    model: Option<String>,
    usage: Option<ClaudeUsage>,
}

#[derive(Deserialize)]
struct ClaudeUsage {
    input_tokens: Option<i64>,
    cache_creation_input_tokens: Option<i64>,
    cache_read_input_tokens: Option<i64>,
    output_tokens: Option<i64>,
    cache_creation: Option<ClaudeWrites>,
    speed: Option<String>,
}

#[derive(Deserialize)]
struct ClaudeWrites {
    ephemeral_1h_input_tokens: Option<i64>,
}

#[derive(Deserialize)]
struct Cwd {
    cwd: String,
}

fn read_claude(path: &Path) -> io::Result<(String, Vec<Request>)> {
    let mut folder = None;
    // One answer takes several lines, which repeat its numbers.
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut requests: Vec<Request> = Vec::new();
    lines(File::open(path)?, &["\"usage\"", "\"cwd\""], |line| {
        if folder.is_none() {
            folder = serde_json::from_slice::<Cwd>(line).ok().map(|line| line.cwd);
        }
        if memmem::find(line, b"\"usage\"").is_none() {
            return;
        }
        let Ok(line) = serde_json::from_slice::<ClaudeLine>(line) else { return };
        let (Some("assistant"), Some(at), Some(message)) =
            (line.kind.as_deref(), line.timestamp, line.message)
        else {
            return;
        };
        let (Some(id), Some(model), Some(usage)) = (message.id, message.model, message.usage)
        else {
            return;
        };
        // Errors that Claude Code writes itself.
        if model == "<synthetic>" {
            return;
        }
        let written = usage.cache_creation_input_tokens.unwrap_or(0);
        let hour = usage.cache_creation.and_then(|w| w.ephemeral_1h_input_tokens).unwrap_or(0);
        let request = Request {
            id: format!("claude {id}"),
            at,
            model,
            fast: usage.speed.as_deref() == Some("fast"),
            tokens: Tokens {
                input: usage.input_tokens.unwrap_or(0),
                cached: usage.cache_read_input_tokens.unwrap_or(0),
                write_short: (written - hour).max(0),
                write_long: hour,
                output: usage.output_tokens.unwrap_or(0),
            },
        };
        match places.get(&id) {
            Some(place) => requests[*place] = request,
            None => {
                places.insert(id, requests.len());
                requests.push(request);
            }
        }
    })?;
    Ok((folder.unwrap_or_default(), requests))
}

#[derive(Deserialize)]
struct CodexLine {
    #[serde(rename = "type")]
    kind: String,
    timestamp: Option<String>,
    ordinal: Option<i64>,
    payload: CodexPayload,
}

#[derive(Deserialize)]
struct CodexPayload {
    #[serde(rename = "type")]
    kind: Option<String>,
    cwd: Option<String>,
    subagent_history_start_ordinal: Option<i64>,
    model: Option<String>,
    info: Option<CodexInfo>,
}

#[derive(Deserialize)]
struct CodexInfo {
    total_token_usage: CodexUsage,
    last_token_usage: CodexUsage,
}

#[derive(Deserialize, PartialEq)]
struct CodexUsage {
    input_tokens: i64,
    #[serde(default)]
    cached_input_tokens: i64,
    #[serde(default)]
    cache_write_input_tokens: i64,
    output_tokens: i64,
}

fn read_codex(path: &Path) -> io::Result<(String, Vec<Request>)> {
    let file = File::open(path)?;
    let mut folder = None;
    // A subagent can start with a copy of what its parent has done.
    let mut start = 0;
    let mut model = None;
    let mut total = None;
    let mut requests = Vec::new();
    let each = |line: &[u8]| {
        let Ok(line) = serde_json::from_slice::<CodexLine>(line) else { return };
        let payload = line.payload;
        match line.kind.as_str() {
            "session_meta" if folder.is_none() => {
                folder = Some(payload.cwd.unwrap_or_default());
                start = payload.subagent_history_start_ordinal.unwrap_or(0);
            }
            "turn_context" => model = payload.model.or(model.take()),
            "event_msg" if payload.kind.as_deref() == Some("token_count") => {
                let (Some(info), Some(at)) = (payload.info, line.timestamp) else { return };
                // The same numbers again, for example with new limits.
                if total.as_ref() == Some(&info.total_token_usage) {
                    return;
                }
                let sum =
                    info.total_token_usage.input_tokens + info.total_token_usage.output_tokens;
                total = Some(info.total_token_usage);
                if line.ordinal.is_some_and(|ordinal| ordinal < start) {
                    return;
                }
                let last = info.last_token_usage;
                let written = last.cache_write_input_tokens;
                requests.push(Request {
                    // Copies keep both. The name of the file is no help, because
                    // they are in another one.
                    id: format!("codex {at} {sum}"),
                    at,
                    model: model.clone().unwrap_or("unknown".into()),
                    fast: false,
                    tokens: Tokens {
                        input: (last.input_tokens - last.cached_input_tokens - written).max(0),
                        cached: last.cached_input_tokens,
                        // It does not say for how long.
                        write_short: written,
                        write_long: 0,
                        output: last.output_tokens,
                    },
                });
            }
            _ => {}
        }
    };
    let words = ["\"token_count\"", "\"session_meta\"", "\"turn_context\""];
    if path.extension().is_some_and(|e| e == "zst") {
        let unpacked = ruzstd::decoding::StreamingDecoder::new(BufReader::new(file));
        lines(unpacked.map_err(io::Error::other)?, &words, each)?;
    } else {
        lines(file, &words, each)?;
    }
    Ok((folder.unwrap_or_default(), requests))
}

/// The values of field `number` in a message of Protocol Buffers, as far as it
/// can be read. Numbers are in the first list, and all else in the second.
fn field(mut message: &[u8], number: u64) -> (Vec<u64>, Vec<&[u8]>) {
    fn varint(message: &mut &[u8]) -> Option<u64> {
        let mut value = 0;
        for shift in (0..64).step_by(7) {
            let (byte, rest) = message.split_first()?;
            *message = rest;
            value |= u64::from(byte & 127) << shift;
            if byte & 128 == 0 {
                return Some(value);
            }
        }
        None
    }
    let (mut numbers, mut parts) = (Vec::new(), Vec::new());
    while let Some(key) = varint(&mut message) {
        let length = match key & 7 {
            0 => {
                let Some(value) = varint(&mut message) else { break };
                if key >> 3 == number {
                    numbers.push(value);
                }
                continue;
            }
            1 => 8,
            2 => varint(&mut message).and_then(|n| usize::try_from(n).ok()).unwrap_or(usize::MAX),
            5 => 4,
            _ => break,
        };
        let Some((part, rest)) = message.split_at_checked(length) else { break };
        message = rest;
        if key >> 3 == number {
            parts.push(part);
        }
    }
    (numbers, parts)
}

/// Input, output, read from the cache, answer and thoughts. The fields have no
/// names, but these are the numbers that `agy --output-format json` documents:
/// <https://antigravity.google/docs/cli/headless.md>
type Usage = [i64; 5];

fn usage(message: &[u8]) -> io::Result<Usage> {
    let number = |n| field(message, n).0.first().and_then(|n| i64::try_from(*n).ok()).unwrap_or(0);
    let usage = [2, 3, 5, 9, 10].map(number);
    // If this no longer adds up, the fields mean something else by now, and no
    // number is better than a wrong one.
    let [_, output, _, answer, thoughts] = usage;
    if answer.checked_add(thoughts) != Some(output) {
        return Err(io::Error::other("the format is not known"));
    }
    Ok(usage)
}

/// The status of a step.
const DONE: i64 = 3;

fn read_antigravity(source: &Source) -> io::Result<(String, Vec<Request>)> {
    let read = || -> rusqlite::Result<_> {
        let db = crate::open_database(&source.path)?;
        let blobs = |sql| -> rusqlite::Result<Vec<Vec<u8>>> {
            db.prepare(sql)?.query_map([], |row| row.get(0))?.collect()
        };
        Ok((
            blobs("SELECT data FROM gen_metadata WHERE data IS NOT NULL ORDER BY idx")?,
            db.prepare(
                "SELECT idx, status, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<rusqlite::Result<Vec<(i64, i64, Vec<u8>)>>>()?,
        ))
    };
    let (answers, steps) = read().map_err(io::Error::other)?;
    // Only answers name the model, and only steps have the time.
    let mut models: HashMap<Usage, Vec<String>> = HashMap::new();
    for answer in &answers {
        for answer in field(answer, 1).1 {
            let model =
                field(answer, 19).1.first().map(|m| String::from_utf8_lossy(m).into_owned());
            for part in field(answer, 4).1 {
                models.entry(usage(part)?).or_default().extend(model.clone());
            }
        }
    }
    let mut requests = Vec::new();
    let name = name(&source.path);
    for (place, status, step) in &steps {
        let time = field(step, 1).1.first().and_then(|time| field(time, 1).0.first().copied());
        for part in field(step, 9).1 {
            let usage = usage(part)?;
            let Some(time) = time else { return Err(io::Error::other("a step has no time")) };
            let model = models.get_mut(&usage).and_then(Vec::pop);
            // Until it is finished, its numbers may still change.
            if model.is_none() && *status != DONE {
                continue;
            }
            let [input, output, cached, ..] = usage;
            requests.push(Request {
                id: format!("antigravity {name} {place} {time}"),
                // The Julian day, which SQLite reads like any other time.
                #[allow(clippy::cast_precision_loss)]
                at: (time as f64 / 86400.0 + 2_440_587.5).to_string(),
                model: model.unwrap_or("unknown".into()),
                fast: false,
                tokens: Tokens { input, cached, output, ..Tokens::default() },
            });
        }
    }
    Ok((source.folder.clone().unwrap_or_default(), requests))
}
