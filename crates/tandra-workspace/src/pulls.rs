//! Pull requests that are open on GitHub, as the official `gh` lists them. It
//! signs in by itself, so Tandra never sees the credentials.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::usage::{end, hide_window, installed};
use crate::{Account, Error, Result, git};

const LIMIT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Review {
    Approved,
    ChangesRequested,
    Required,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Checks {
    Passed,
    Running,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pull {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub author: String,
    pub branch: String,
    pub draft: bool,
    pub updated_at: String,
    pub review: Option<Review>,
    pub checks: Option<Checks>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pulls {
    pub pulls: Vec<Pull>,
    /// The user may see the pull requests, but not their checks.
    pub checks_hidden: bool,
}

/// What the program has said.
struct Said {
    code: Option<i32>,
    out: String,
    error: String,
}

/// `None` if the project is not on GitHub.
pub fn open_pulls(root: &Path) -> Result<Option<Pulls>> {
    // Most folders without one need no other program.
    if !git::has_remote(root)? {
        return Ok(None);
    }
    list(|fields| gh(root, &[&LIST[..], &[fields]].concat()))
}

const LIST: [&str; 7] = ["pr", "list", "--state", "open", "--limit", "50", "--json"];

/// Whether the GitHub CLI can ask GitHub, and as whom.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct GitHubAccount {
    pub state: Account,
    pub name: Option<String>,
}

pub fn github_account(folder: &Path) -> GitHubAccount {
    let said = gh(folder, &["auth", "status", "--active", "--hostname", "github.com"]);
    account_in(said)
}

/// The answer names the account, and hides the token.
fn account_in(said: Result<Said>) -> GitHubAccount {
    let is = |state, name| GitHubAccount { state, name };
    match said {
        Err(Error::NotInstalled(_)) => is(Account::NotInstalled, None),
        Ok(Said { code: Some(127), .. }) if cfg!(unix) => is(Account::NotInstalled, None),
        Ok(Said { code: Some(0), out, error }) => {
            let text = format!("{out}\n{error}");
            let name = text.split_once("Logged in to github.com account ");
            let name = name.and_then(|(_, rest)| rest.split_whitespace().next());
            is(Account::SignedIn, name.map(str::to_owned))
        }
        // It fails without a connection, too, and then nobody has to sign in.
        Ok(Said { code: Some(1), out, error })
            if ["not logged in", "is invalid"]
                .iter()
                .any(|w| out.contains(w) || error.contains(w)) =>
        {
            is(Account::SignedOut, None)
        }
        _ => is(Account::Unknown, None),
    }
}

fn list(ask: impl Fn(&str) -> Result<Said>) -> Result<Option<Pulls>> {
    const FIELDS: &str = "number,title,url,author,isDraft,headRefName,updatedAt,reviewDecision";
    let mut said = ask(&format!("{FIELDS},statusCheckRollup"))?;
    // A token can be allowed to read pull requests, but not checks. GitHub
    // then refuses all of it.
    let checks_hidden = said.code != Some(0) && said.error.contains("Resource not accessible");
    if checks_hidden {
        said = ask(FIELDS)?;
    }
    if said.code == Some(0) {
        let list = said
            .out
            .lines()
            .rev()
            .find_map(list_in)
            .ok_or_else(|| Error::GitHub("unexpected answer".into()))?;
        let pulls = list.iter().filter_map(pull).collect();
        return Ok(Some(Pulls { pulls, checks_hidden }));
    }
    let error = said.error.trim();
    let elsewhere =
        ["none of the git remotes", "no git remotes found", "set the GH_HOST environment variable"];
    if elsewhere.iter().any(|words| error.contains(words)) {
        return Ok(None);
    }
    if said.code == Some(4) || error.contains("gh auth login") {
        return Err(Error::GitHubLogin);
    }
    if said.code == Some(127) {
        return Err(Error::NotInstalled("gh"));
    }
    Err(Error::GitHub(error.lines().next_back().unwrap_or("no answer").to_owned()))
}

/// A login shell can greet first, even in the same line.
fn list_in(line: &str) -> Option<Vec<Value>> {
    let starts = line.match_indices('[').map(|(at, _)| &line[at..]);
    starts
        .filter(|rest| rest.starts_with("[{") || rest.trim_end() == "[]")
        .find_map(|rest| serde_json::from_str(rest).ok())
}

fn pull(value: &Value) -> Option<Pull> {
    let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    // It is opened in the browser.
    let url = value["url"].as_str().filter(|url| url.starts_with("https://"))?;
    Some(Pull {
        number: value["number"].as_u64()?,
        title: text(&value["title"]),
        url: url.into(),
        author: text(&value["author"]["login"]),
        branch: text(&value["headRefName"]),
        draft: value["isDraft"] == true,
        updated_at: text(&value["updatedAt"]),
        review: match value["reviewDecision"].as_str() {
            Some("APPROVED") => Some(Review::Approved),
            Some("CHANGES_REQUESTED") => Some(Review::ChangesRequested),
            Some("REVIEW_REQUIRED") => Some(Review::Required),
            _ => None,
        },
        checks: checks(&value["statusCheckRollup"]),
    })
}

/// The worst of them counts. Some say `status` and `conclusion`, older ones
/// only `state`.
fn checks(all: &Value) -> Option<Checks> {
    // A check that ran again is there several times.
    let mut last: HashMap<_, &Value> = HashMap::new();
    for check in all.as_array()? {
        let key = ["name", "workflowName", "context"].map(|part| check[part].as_str());
        let known = last.entry(key).or_insert(check);
        if check["startedAt"].as_str() > known["startedAt"].as_str() {
            *known = check;
        }
    }
    let each = last.into_values().map(|check| {
        let word = |name: &str| check[name].as_str().filter(|word| !word.is_empty());
        if word("status").is_some_and(|status| status != "COMPLETED") {
            return Checks::Running;
        }
        match word("conclusion").or(word("state")) {
            Some("SUCCESS" | "NEUTRAL" | "SKIPPED") => Checks::Passed,
            Some("PENDING" | "EXPECTED" | "STALE") | None => Checks::Running,
            Some(_) => Checks::Failed,
        }
    });
    each.max_by_key(|check| *check as u8)
}

fn gh(root: &Path, args: &[&str]) -> Result<Said> {
    let mut command = installed("gh", args)?;
    command
        .current_dir(root)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .env("CLICOLOR_FORCE", "0")
        // It would count instead of the folder.
        .env_remove("GH_REPO")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    said(command.spawn().map_err(|e| Error::GitHub(e.to_string()))?, LIMIT)
}

fn said(mut child: Child, limit: Duration) -> Result<Said> {
    /// For the last words, once the program has ended.
    const REST: Duration = Duration::from_secs(1);
    let (tx, words) = channel();
    if let Some(pipe) = child.stdout.take() {
        pass_on(pipe, false, tx.clone());
    }
    if let Some(pipe) = child.stderr.take() {
        pass_on(pipe, true, tx);
    }
    let give_up = Instant::now() + limit;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= give_up {
            end(child);
            return Err(Error::GitHub("no answer".into()));
        }
        thread::sleep(Duration::from_millis(30));
    };
    let (mut out, mut error) = (Vec::new(), Vec::new());
    let give_up = Instant::now() + REST;
    // Something that the shell has started can hold the pipes for ever.
    while let Ok((is_error, bytes)) =
        words.recv_timeout(give_up.saturating_duration_since(Instant::now()))
    {
        if is_error { &mut error } else { &mut out }.extend(bytes);
    }
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    Ok(Said { code: status.code(), out: text(out), error: text(error) })
}

fn pass_on(mut pipe: impl Read + Send + 'static, is_error: bool, to: Sender<(bool, Vec<u8>)>) {
    thread::spawn(move || {
        let mut part = [0; 1 << 14];
        while let Ok(length @ 1..) = pipe.read(&mut part) {
            if to.send((is_error, part[..length].to_vec())).is_err() {
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    fn answer(code: i32, out: &str, error: &str) -> Result<Said> {
        Ok(Said { code: Some(code), out: out.into(), error: error.into() })
    }

    const ONE: &str = r#"[{"number":9,"title":"Show PRs","url":"https://github.com/a/b/pull/9","author":{"login":"ann"},"isDraft":true,"headRefName":"feat/prs","updatedAt":"2026-12-25T22:40:06Z","reviewDecision":"CHANGES_REQUESTED","statusCheckRollup":[{"status":"COMPLETED","conclusion":"SUCCESS"},{"state":"SUCCESS"}]}]"#;

    #[test]
    fn the_account_of_github_is_named() {
        let is = |state, name: Option<&str>| GitHubAccount { state, name: name.map(str::to_owned) };
        let yes = "github.com\n  ✓ Logged in to github.com account ann (keyring)\n  - Active account: true\n  - Token: gho_****\n";
        assert_eq!(account_in(answer(0, yes, "")), is(Account::SignedIn, Some("ann")));
        let never = "You are not logged into any GitHub hosts. To log in, run: gh auth login";
        assert_eq!(account_in(answer(1, "", never)), is(Account::SignedOut, None));
        let old = "X Failed to log in to github.com account ann (keyring)\n  - The token in keyring is invalid.";
        assert_eq!(account_in(answer(1, old, "")), is(Account::SignedOut, None));
        let offline = "X Timeout trying to log in to github.com account ann (keyring)";
        assert_eq!(account_in(answer(1, offline, "")), is(Account::Unknown, None));
        let missing = account_in(Err(Error::NotInstalled("gh")));
        assert_eq!(missing, is(Account::NotInstalled, None));
    }

    #[test]
    fn a_pull_request_has_its_review_and_its_checks() {
        // The shell of the user has said hello.
        let found = list(|_| answer(0, &format!("hi\n{ONE}\n"), "")).unwrap().unwrap();
        let expected = Pull {
            number: 9,
            title: "Show PRs".into(),
            url: "https://github.com/a/b/pull/9".into(),
            author: "ann".into(),
            branch: "feat/prs".into(),
            draft: true,
            updated_at: "2026-12-25T22:40:06Z".into(),
            review: Some(Review::ChangesRequested),
            checks: Some(Checks::Passed),
        };
        assert_eq!(found, Pulls { pulls: vec![expected], checks_hidden: false });
        let odd = ONE.replace("https://", "file://");
        assert_eq!(list(|_| answer(0, &odd, "")).unwrap().unwrap().pulls, []);
        assert_eq!(list(|_| answer(0, "[]", "")).unwrap().unwrap().pulls, []);
    }

    #[test]
    fn the_worst_check_counts() {
        let of = |text: &str| checks(&serde_json::from_str(text).unwrap());
        let (good, bad) =
            (r#"{"status":"COMPLETED","conclusion":"SUCCESS"}"#, r#"{"state":"ERROR"}"#);
        let runs = r#"{"status":"IN_PROGRESS","conclusion":""}"#;
        assert_eq!(of("[]"), None);
        assert_eq!(of("null"), None);
        assert_eq!(of(&format!("[{good}]")), Some(Checks::Passed));
        assert_eq!(of(&format!("[{runs},{good}]")), Some(Checks::Running));
        assert_eq!(of(&format!("[{bad},{runs},{good}]")), Some(Checks::Failed));
    }

    #[test]
    fn without_the_right_to_see_checks_the_list_still_comes() {
        let asked = RefCell::new(Vec::new());
        let found = list(|fields| {
            asked.borrow_mut().push(fields.contains("statusCheckRollup"));
            if fields.contains("statusCheckRollup") {
                answer(1, "", "GraphQL: Resource not accessible by personal access token (x)")
            } else {
                answer(0, &ONE.replace("statusCheckRollup", "other"), "")
            }
        });
        let found = found.unwrap().unwrap();
        assert_eq!((found.pulls.len(), found.pulls[0].checks), (1, None));
        assert!(found.checks_hidden);
        assert_eq!(*asked.borrow(), [true, false]);
    }

    #[test]
    fn what_is_missing_is_said() {
        let code = |code, error| list(|_| answer(code, "", error)).map_err(|e| e.code());
        let elsewhere =
            "none of the git remotes configured for this repository point to a known GitHub host.";
        assert_eq!(code(1, elsewhere), Ok(None));
        assert_eq!(
            code(4, "To get started with GitHub CLI, please run:  gh auth login"),
            Err("github_login")
        );
        assert_eq!(
            code(1, "HTTP 401: Bad credentials\nTry authenticating with:  gh auth login"),
            Err("github_login")
        );
        assert_eq!(code(127, "sh: gh: not found"), Err("not_installed"));
        assert_eq!(code(1, "error connecting to api.github.com"), Err("github"));
    }

    #[test]
    fn a_folder_without_a_remote_is_not_on_github() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(open_pulls(dir.path()).unwrap(), None);
        let made = std::process::Command::new("git").arg("init").arg(dir.path()).output().unwrap();
        assert!(made.status.success());
        assert_eq!(open_pulls(dir.path()).unwrap(), None);
        // Something else is wrong, and git says what.
        std::fs::write(dir.path().join(".git/config"), "[broken").unwrap();
        assert_eq!(open_pulls(dir.path()).map_err(|e| e.code()), Err("git"));
    }

    #[test]
    fn other_words_for_a_folder_that_is_not_on_github() {
        for error in [
            "none of the git remotes configured for this repository correspond to the GH_HOST environment variable. Try adding a matching remote",
            "set the GH_HOST environment variable to specify which GitHub host to use",
        ] {
            assert_eq!(list(|_| answer(1, "", error)).unwrap(), None, "{error}");
        }
    }

    #[test]
    fn a_greeting_can_end_without_a_new_line() {
        let count = |out: &str| list(|_| answer(0, out, "")).unwrap().unwrap().pulls.len();
        assert_eq!(count(&format!("\u{1b}]0;[me] title\u{7}{ONE}\n")), 1);
        assert_eq!(count("\u{1b}[0m[]\n"), 0);
    }

    #[test]
    fn only_the_last_run_of_a_check_counts() {
        let run = |at: u8, end: &str| {
            format!(
                r#"{{"name":"test","workflowName":"CI","startedAt":"2026-12-25T0{at}:00:00Z","status":"COMPLETED","conclusion":"{end}"}}"#
            )
        };
        let of = |a: &str, b: &str| checks(&serde_json::from_str(&format!("[{a},{b}]")).unwrap());
        assert_eq!(of(&run(1, "FAILURE"), &run(2, "SUCCESS")), Some(Checks::Passed));
        assert_eq!(of(&run(2, "FAILURE"), &run(1, "SUCCESS")), Some(Checks::Failed));
    }

    #[test]
    fn a_program_that_stays_behind_does_not_hold_up_the_answer() {
        let mut command = if cfg!(windows) {
            let mut command = std::process::Command::new("cmd");
            command.args(["/c", "echo []& start /b ping -n 8 127.0.0.1"]);
            command
        } else {
            let mut command = std::process::Command::new("sh");
            command.args(["-c", "echo '[]'; sleep 7 &"]);
            command
        };
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let start = Instant::now();
        let said = said(command.spawn().unwrap(), Duration::from_secs(20)).unwrap();
        assert!(said.out.starts_with("[]"), "{}", said.out);
        assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    }

    #[test]
    fn a_program_that_does_not_end_is_given_up() {
        let mut command = std::process::Command::new(if cfg!(windows) { "ping" } else { "sleep" });
        command.args(if cfg!(windows) { &["-n", "20", "127.0.0.1"][..] } else { &["20"] });
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let start = Instant::now();
        assert!(said(command.spawn().unwrap(), Duration::from_millis(300)).is_err());
        assert!(start.elapsed() < Duration::from_secs(10));
    }
}
