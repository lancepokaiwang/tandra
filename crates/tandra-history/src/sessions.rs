//! What the agents do right now, whether they run in Tandra, in an editor or in
//! an app of their own. Claude Code has a command for that, and the others are
//! known by the end of their records.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use memchr::memmem;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Homes, Tool, antigravity, open_database, paths, tokens::walk};

/// Records do not tell whether the program still runs, so older ones do not
/// count. What has ended is also no news any more after that.
const RECENT: Duration = Duration::from_secs(3600);

/// In the order of how much the user should know about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// It needs a permission or an answer to go on.
    Waiting,
    Busy,
    /// Its turn is over.
    Idle,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Session {
    pub tool: Tool,
    /// Of the conversation.
    pub id: String,
    pub project_id: i64,
    pub state: State,
    /// In milliseconds since 1970.
    pub since: i64,
}

/// A session as Claude Code itself reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    pub id: String,
    pub folder: String,
    pub state: State,
    pub since: i64,
}

#[derive(Default)]
pub struct Watch {
    codex: HashMap<PathBuf, Rollout>,
}

/// What is known of a record so far. Only what is new gets read.
#[derive(Default)]
struct Rollout {
    read: u64,
    id: String,
    folder: String,
    helper: bool,
    state: Option<State>,
    since: i64,
    /// Codex can also let another model decide what is allowed.
    asks_user: bool,
    /// Commands that need a yes and have no result yet, and since when.
    asked: HashMap<String, i64>,
    /// Its version of Codex uses locks, because there was one.
    locks: bool,
}

impl Watch {
    /// The sessions in `projects`, with those first that wait.
    pub fn sessions(
        &mut self,
        homes: &Homes,
        projects: &[(i64, PathBuf)],
        claude: &[Running],
    ) -> Vec<Session> {
        let owners = paths::Owners::new(projects);
        let oldest = millis(SystemTime::now() - RECENT);
        let claude = claude.iter().cloned().map(|running| (Tool::Claude, running));
        let codex = self.codex(&homes.codex).into_iter().map(|r| (Tool::Codex, r));
        let gemini = antigravity(&homes.gemini).into_iter().map(|r| (Tool::Antigravity, r));
        let mut found: Vec<_> = claude
            .chain(codex)
            .chain(gemini)
            .filter(|(_, running)| running.state != State::Idle || running.since >= oldest)
            .filter_map(|(tool, Running { id, folder, state, since })| {
                let project_id = owners.of(&folder)?;
                Some(Session { tool, id, project_id, state, since })
            })
            .collect();
        found.sort_by_key(|s| (s.state, std::cmp::Reverse(s.since)));
        found
    }

    /// Since when each running session of Claude Code does what it does. Changes
    /// whenever one of them does something else. Empty if that is not there.
    pub fn claude_since(homes: &Homes) -> HashMap<String, i64> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Entry {
            session_id: String,
            status_updated_at: i64,
        }
        let files = fs::read_dir(homes.claude.join("sessions")).into_iter().flatten().flatten();
        let files = files.map(|file| file.path());
        files
            .filter(|file| file.extension().is_some_and(|e| e == "json"))
            .filter_map(|file| serde_json::from_slice(&fs::read(file).ok()?).ok())
            .map(|entry: Entry| (entry.session_id, entry.status_updated_at))
            .collect()
    }

    fn codex(&mut self, home: &Path) -> Vec<Running> {
        let mut files = Vec::new();
        walk(&home.join("sessions"), &mut files);
        files.retain(|file| file.extension().is_some_and(|e| e == "jsonl") && is_recent(file));
        self.codex.retain(|file, _| files.contains(file));
        let mut found = Vec::new();
        for file in files {
            let rollout = self.codex.entry(file.clone()).or_default();
            // The next time may go better.
            if rollout.update(&file).is_err() || rollout.helper {
                continue;
            }
            let Some(mut state) = rollout.state else { continue };
            let mut since = rollout.since;
            if state == State::Busy
                && let Some(asked) = rollout.waits_since(millis(SystemTime::now()))
            {
                (state, since) = (State::Waiting, asked);
            }
            let lock = home.join(LOCKS).join(format!("{}.lock", rollout.id));
            rollout.locks |= lock.exists();
            let gone = if lock.exists() {
                is_free(&lock)
            } else {
                // Codex removes old ones when it starts. But one that is too
                // old for locks can run beside one that has made the folder.
                home.join(LOCKS).is_dir() && (rollout.locks || !is_newer(&file, QUIET))
            };
            if state != State::Idle && gone {
                // The program was closed or has crashed in the middle of a turn.
                (state, since) = (State::Idle, rollout.since);
            }
            let (id, folder) = (rollout.id.clone(), rollout.folder.clone());
            found.push(Running { id, folder, state, since });
        }
        found
    }
}

impl Rollout {
    /// Since when Codex waits for a yes. It writes down the command before it
    /// asks, and the result soon after the answer: a command that takes longer
    /// goes on in the background.
    fn waits_since(&self, now: i64) -> Option<i64> {
        /// A rule of the user can also allow it at once.
        const AT_ONCE: i64 = 1500;
        let since = self.asked.values().min().filter(|_| self.asks_user)?;
        (now - since >= AT_ONCE).then_some(*since)
    }

    fn call(&mut self, call: &Value, now: i64) {
        let Some(id) = call["call_id"].as_str() else { return };
        let needs_yes = match call["type"].as_str() {
            Some("function_call") => {
                let arguments = call["arguments"].as_str().unwrap_or_default();
                let arguments: Value = serde_json::from_str(arguments).unwrap_or_default();
                arguments["sandbox_permissions"] == "require_escalated"
            }
            // A small program, which gives the same to its tools.
            Some("custom_tool_call") => {
                let input = call["input"].as_str().unwrap_or_default();
                let input: String =
                    input.chars().filter(|c| !c.is_whitespace() && !"\"'`".contains(*c)).collect();
                input.contains("sandbox_permissions:require_escalated")
            }
            _ => false,
        };
        if needs_yes {
            self.asked.insert(id.into(), now);
        }
    }

    fn update(&mut self, path: &Path) -> io::Result<()> {
        let mut file = File::open(path)?;
        let about = file.metadata()?;
        if about.len() < self.read {
            *self = Self::default();
        }
        if about.len() == self.read {
            return Ok(());
        }
        file.seek(SeekFrom::Start(self.read))?;
        let mut file = BufReader::with_capacity(1 << 18, file);
        let mut line = Vec::new();
        loop {
            line.clear();
            let length = file.read_until(b'\n', &mut line)?;
            // The rest of the last line is still to come.
            if line.last() != Some(&b'\n') {
                return Ok(());
            }
            self.read += length as u64;
            self.line(&line, millis(about.modified()?));
        }
    }

    fn line(&mut self, line: &[u8], now: i64) {
        // Inside of a text, the quotes would have a backslash.
        let has = |word: &str| memmem::find(line, word.as_bytes()).is_some();
        let state = if has(r#""type":"task_started""#) {
            State::Busy
        } else if has(r#""type":"task_complete""#) || has(r#""type":"turn_aborted""#) {
            State::Idle
        } else {
            if self.id.is_empty() && has(r#""type":"session_meta""#) {
                let line: Value = serde_json::from_slice(line).unwrap_or_default();
                let about = &line["payload"];
                self.id = about["id"].as_str().unwrap_or_default().into();
                self.folder = about["cwd"].as_str().unwrap_or_default().into();
                self.helper = about["source"].is_object();
            } else if has(r#""type":"turn_context""#) {
                let line: Value = serde_json::from_slice(line).unwrap_or_default();
                if line["type"] == "turn_context" {
                    let about = &line["payload"];
                    self.asks_user = about["approval_policy"] != "never"
                        && matches!(about["approvals_reviewer"].as_str(), None | Some("user"));
                }
            } else if !self.asked.is_empty() && has("_call_output\"") {
                let line: Value = serde_json::from_slice(line).unwrap_or_default();
                self.asked.remove(line["payload"]["call_id"].as_str().unwrap_or_default());
            } else if has("require_escalated") {
                let line: Value = serde_json::from_slice(line).unwrap_or_default();
                self.call(&line["payload"], now);
            }
            return;
        };
        let line: Value = serde_json::from_slice(line).unwrap_or_default();
        if line["type"] != "event_msg" {
            return;
        }
        let at = if state == State::Busy { "started_at" } else { "completed_at" };
        self.state = Some(state);
        self.asked.clear();
        self.since = line["payload"][at].as_i64().map_or(now, |seconds| seconds * 1000);
    }
}

fn antigravity(home: &Path) -> Vec<Running> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for folder in antigravity::FOLDERS {
        let folder = home.join(folder);
        let files = fs::read_dir(folder.join("conversations")).into_iter().flatten().flatten();
        let mut files: Vec<_> = files.map(|file| file.path()).collect();
        files.retain(|file| {
            file.extension().is_some_and(|e| e == "db")
                && (is_recent(file) || is_recent(&log_of(file)))
        });
        if files.is_empty() {
            continue;
        }
        let mut places = antigravity::roots(&folder.join("conversation_summaries.db"));
        for file in files {
            let id = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            let Some(folder) = places.remove(&id) else { continue };
            let Ok(Some(state)) = last_steps(&file) else { continue };
            if seen.insert(id.clone()) {
                let changed = |file: &Path| file.metadata().and_then(|about| about.modified());
                let since = changed(&file).map_or(0, millis);
                let since = since.max(changed(&log_of(&file)).map_or(0, millis));
                found.push(Running { id, folder, state, since });
            }
        }
    }
    found
}

/// What is new may be in this log beside a database.
fn log_of(file: &Path) -> PathBuf {
    let mut log = file.as_os_str().to_owned();
    log.push("-wal");
    log.into()
}

/// The numbers are from the definition of `CortexStepStatus` in Antigravity.
fn last_steps(file: &Path) -> rusqlite::Result<Option<State>> {
    /// A step where the model says something. If it wants more, others follow.
    const ANSWER: i64 = 15;
    const DONE: i64 = 3;
    const WAITING: i64 = 9;
    let db = open_database(file)?;
    let mut query = db.prepare("SELECT step_type, status FROM steps ORDER BY idx DESC LIMIT 20")?;
    let steps = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let steps = steps.collect::<rusqlite::Result<Vec<(i64, i64)>>>()?;
    let Some(last) = steps.first() else { return Ok(None) };
    // Several tools can run at once.
    let mut together = steps.iter().take_while(|(kind, _)| *kind != ANSWER);
    if together.any(|(_, status)| *status == WAITING) || last.1 == WAITING {
        return Ok(Some(State::Waiting));
    }
    Ok(Some(match last {
        // Canceled, failed and interrupted.
        (ANSWER, DONE) | (_, 6 | 7 | 12) => State::Idle,
        _ => State::Busy,
    }))
}

/// Where Codex has a file for each conversation that is in use. Older versions
/// have no such folder.
const LOCKS: &str = "thread-writer-locks";

/// A turn that has written nothing for so long and has no lock is over.
const QUIET: Duration = Duration::from_secs(10 * 60);

/// Whether nobody holds the lock any more. This only looks, so that it is never
/// in the way of the program, and only on Windows can that tell.
fn is_free(lock: &Path) -> bool {
    use std::io::Read;
    cfg!(windows) && File::open(lock).is_ok_and(|mut lock| lock.read(&mut [0]).is_ok())
}

fn is_recent(file: &Path) -> bool {
    is_newer(file, RECENT)
}

fn is_newer(file: &Path, than: Duration) -> bool {
    let modified = file.metadata().and_then(|about| about.modified());
    // A time in the future is recent, too.
    modified.is_ok_and(|at| at.elapsed().map_or(true, |age| age < than))
}

fn millis(at: SystemTime) -> i64 {
    let since = at.duration_since(UNIX_EPOCH).unwrap_or_default();
    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
}
