//! Pull requests that are open on GitHub, as the official `gh` lists them. It
//! signs in by itself, so Tandra never sees the credentials.

use std::io::Read;
use std::path::Path;
use std::process::{Child, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::usage::{end, hide_window, installed};
use crate::{Error, Result, git};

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
    list(|fields| gh(root, fields))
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
        // A login shell can greet first.
        let list = said.out.lines().rev().find(|line| line.starts_with('['));
        let list: Vec<Value> = list
            .and_then(|list| serde_json::from_str(list).ok())
            .ok_or_else(|| Error::GitHub("unexpected answer".into()))?;
        let pulls = list.iter().filter_map(pull).collect();
        return Ok(Some(Pulls { pulls, checks_hidden }));
    }
    let error = said.error.trim();
    if error.contains("known GitHub host") || error.contains("no git remotes found") {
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
    let each = all.as_array()?.iter().map(|check| {
        let word = |name: &str| check[name].as_str().filter(|word| !word.is_empty());
        if word("status").is_some_and(|status| status != "COMPLETED") {
            return Checks::Running;
        }
        match word("conclusion").or(word("state")) {
            Some("SUCCESS" | "NEUTRAL" | "SKIPPED") => Checks::Passed,
            Some("PENDING" | "EXPECTED") | None => Checks::Running,
            Some(_) => Checks::Failed,
        }
    });
    each.max_by_key(|check| *check as u8)
}

fn gh(root: &Path, fields: &str) -> Result<Said> {
    let args = ["pr", "list", "--state", "open", "--limit", "50", "--json", fields];
    let mut command = installed("gh", &args)?;
    command
        .current_dir(root)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    said(command.spawn().map_err(|e| Error::GitHub(e.to_string()))?, LIMIT)
}

fn said(mut child: Child, limit: Duration) -> Result<Said> {
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = read(child.stdout.take().map(|pipe| Box::new(pipe) as _));
    let error = read(child.stderr.take().map(|pipe| Box::new(pipe) as _));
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
    let (out, error) = (out.join().unwrap_or_default(), error.join().unwrap_or_default());
    Ok(Said { code: status.code(), out, error })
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
    }
}
