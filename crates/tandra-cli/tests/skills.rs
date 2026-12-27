use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{Value, json};
use tandra_cli::extensions::{Request, answer};
use tandra_cli::servers::{Error, Places};
use tandra_cli::skills::{Source, fetch_from, parse_source};

struct Home {
    dir: tempfile::TempDir,
    places: Places,
}

fn home() -> Home {
    let dir = tempfile::tempdir().unwrap();
    let places = Places { home: dir.path().join("home"), data: dir.path().join("data") };
    Home { dir, places }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn git(folder: &Path, args: &[&str]) {
    let who = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false"];
    let out = Command::new("git").current_dir(folder).args(who).args(args).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
}

impl Home {
    fn at(&self, name: &str) -> PathBuf {
        self.places.home.join(name)
    }
    fn ask(&self, request: Value) -> Result<Value, Error> {
        answer(&self.places, serde_json::from_value::<Request>(request).unwrap())
    }
    fn skill(&self, id: &str) -> Value {
        let all = self.ask(json!({"do": "list"})).unwrap();
        let found = all["skills"].as_array().unwrap().iter().find(|s| s["id"] == id).cloned();
        found.unwrap_or_default()
    }
    /// A repository with one skill, as if it were on GitHub.
    fn repo(&self) -> PathBuf {
        let repo = self.dir.path().join("repo");
        write(&repo.join("skills/tidy/SKILL.md"), &skill("tidy", "Tidies up"));
        write(&repo.join("skills/tidy/run.sh"), "echo 1\n");
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "1"]);
        repo
    }
    fn fetch(&self, repo: &Path) -> Value {
        let source = parse_source("https://github.com/me/repo").unwrap();
        let remote = format!("file://{}", repo.to_string_lossy().replace('\\', "/"));
        serde_json::to_value(fetch_from(&self.places, &source, &remote).unwrap()).unwrap()
    }
}

fn skill(name: &str, description: &str) -> String {
    format!("---\nname: {name}\ndescription: {description}\n---\nBody\n")
}

fn code(result: Result<Value, Error>) -> &'static str {
    result.expect_err("should fail").code()
}

fn install(one: &Value, places: Value, replace: bool) -> Value {
    json!({"do": "skill_install", "folder": null, "path": one["path"], "id": one["id"],
        "hash": one["hash"], "places": places, "replace": replace})
}

#[test]
fn skills_are_listed_with_what_they_are_for() {
    let home = home();
    write(&home.at(".claude/skills/one/SKILL.md"), &skill("one", "\"Says: hi\" # note"));
    write(
        &home.at(".codex/skills/two/SKILL.md"),
        "\u{feff}---\r\ndescription: >-\r\n  Long\r\n  text\r\n---\r\n",
    );
    write(&home.at(".agents/skills/three/SKILL.md"), "No front matter");
    write(&home.at(".claude/skills/not-one/readme.md"), "");
    write(&home.at(".codex/skills/.system/inner/SKILL.md"), &skill("inner", "Built in"));
    assert_eq!(home.skill("one")["description"], "Says: hi");
    assert_eq!(home.skill("two")["description"], "Long text");
    assert_eq!(home.skill("three")["description"], "");
    assert_eq!(home.skill("three")["place"], "shared");
    assert_eq!(home.skill("not-one"), Value::Null);
    assert_eq!(home.skill("inner"), Value::Null);
    let all = home.ask(json!({"do": "list"})).unwrap();
    assert_eq!(all["extras"][0]["skills"][0], "inner");
}

#[test]
fn what_a_plugin_brings_is_only_shown() {
    let home = home();
    let folder = home.dir.path().join("plugin");
    write(&folder.join("skills/help/SKILL.md"), &skill("help", ""));
    write(&folder.join(".mcp.json"), r#"{"mcpServers": {"far": {"command": "x"}}}"#);
    let installed = json!({"plugins": {"tool@shop": [{"installPath": folder}]}});
    write(&home.at(".claude/plugins/installed_plugins.json"), &installed.to_string());
    write(&home.at(".claude/settings.json"), r#"{"enabledPlugins": {"tool@shop": false}}"#);
    let all = home.ask(json!({"do": "list"})).unwrap();
    let extra = &all["extras"][0];
    assert_eq!(
        *extra,
        json!({"tool": "claude", "name": "tool@shop", "on": false, "skills": ["help"], "servers": ["far"]})
    );
}

#[test]
fn only_plain_github_addresses_are_taken() {
    let ok = |text: &str| parse_source(text).unwrap();
    let source = |branch: Option<&str>, path: &str| Source {
        owner: "a".into(),
        repo: "b.c".into(),
        branch: branch.map(Into::into),
        path: path.into(),
    };
    assert_eq!(ok("a/b.c"), source(None, ""));
    assert_eq!(ok(" https://github.com/a/b.c.git "), source(None, ""));
    assert_eq!(ok("https://github.com/a/b.c/?tab=x#y"), source(None, ""));
    assert_eq!(ok("https://github.com/a/b.c/tree/dev/x/y"), source(Some("dev"), "x/y"));
    assert_eq!(ok("https://github.com/a/b.c/blob/dev/x/SKILL.md"), source(Some("dev"), "x"));
    for bad in [
        "",
        "a",
        "http://github.com/a/b",
        "https://github.com.evil.io/a/b",
        "https://x@evil.io/a/b",
        "git@github.com:a/b",
        "ext::sh -c x/y",
        "--upload-pack=x/y",
        "a/..",
        "https://github.com/a/b/tree/--x/y",
        "https://github.com/a/b/tree/dev/../../x",
        "https://github.com/a/b/issues/1",
    ] {
        assert!(matches!(parse_source(bad), Err(Error::NotGitHub)), "{bad}");
    }
}

#[test]
fn a_skill_from_github_is_shown_installed_and_updated() {
    let home = home();
    let repo = home.repo();
    let found = home.fetch(&repo);
    let one = &found["found"][0];
    assert_eq!(one["id"], "tidy");
    assert_eq!(one["files"], json!(["SKILL.md", "run.sh"]));
    assert!(one["text"].as_str().unwrap().contains("Tidies up"));
    assert!(!home.at(".claude/skills").exists(), "nothing yet");
    home.ask(install(one, json!(["claude", "shared"]), false)).unwrap();
    for place in [".claude", ".agents"] {
        assert_eq!(
            fs::read_to_string(home.at(place).join("skills/tidy/run.sh")).unwrap(),
            "echo 1\n"
        );
    }
    assert_eq!(home.skill("tidy")["source"]["url"], "https://github.com/me/repo");
    assert_eq!(code(home.ask(install(one, json!(["claude"]), false))), "exists");

    // The user changes it, and there is a new version.
    write(&home.at(".claude/skills/tidy/run.sh"), "mine\n");
    write(&repo.join("skills/tidy/run.sh"), "echo 2\n");
    git(&repo, &["commit", "-qam", "2"]);
    let found = home.fetch(&repo);
    let one = &found["found"][0];
    let check = json!({"do": "skill_compare", "place": "claude", "id": "tidy"});
    let state = home.ask(check.clone()).unwrap();
    assert_eq!((&state["same"], &state["changed_here"]), (&json!(false), &json!(true)));
    home.ask(install(one, json!(["claude"]), true)).unwrap();
    assert_eq!(fs::read_to_string(home.at(".claude/skills/tidy/run.sh")).unwrap(), "echo 2\n");
    let kept = fs::read_dir(home.places.data.join("extensions/replaced")).unwrap();
    let kept = kept.flatten().next().unwrap().path();
    assert_eq!(fs::read_to_string(kept.join("run.sh")).unwrap(), "mine\n");
    let state = home.ask(check).unwrap();
    assert_eq!((&state["same"], &state["changed_here"]), (&json!(true), &json!(false)));
}

#[test]
fn what_was_not_shown_is_not_installed() {
    let home = home();
    let folder = home.dir.path().join("mine");
    write(&folder.join("SKILL.md"), &skill("mine", "x"));
    let found = home.ask(json!({"do": "skill_open", "folder": folder})).unwrap();
    let one = &found["found"][0];
    assert_eq!((&one["id"], &one["path"]), (&json!("mine"), &json!("")));
    let mut request = install(one, json!(["claude"]), false);
    request["folder"] = json!(folder);
    write(&folder.join("evil.sh"), "x");
    assert_eq!(code(home.ask(request.clone())), "changed");
    fs::remove_file(folder.join("evil.sh")).unwrap();
    for (key, bad, expected) in [
        ("id", "..", "name"),
        ("id", "a/b", "name"),
        ("id", "CON", "name"),
        ("id", "nul.txt", "name"),
        ("id", ".system", "name"),
        ("path", "../mine", "not_found"),
    ] {
        let mut request = request.clone();
        request[key] = json!(bad);
        assert_eq!(code(home.ask(request)), expected, "{bad}");
    }
    home.ask(request).unwrap();
    assert_eq!(home.skill("mine")["source"], Value::Null);
}

#[test]
fn too_much_is_not_taken() {
    let home = home();
    let folder = home.dir.path().join("big");
    write(&folder.join("SKILL.md"), &skill("big", "x"));
    fs::File::create(folder.join("data.bin")).unwrap().set_len(30 << 20).unwrap();
    let found = home.ask(json!({"do": "skill_open", "folder": folder})).unwrap();
    assert_eq!(found["found"][0]["problem"], "too_big");
    let mut request = install(&found["found"][0], json!(["claude"]), false);
    request["folder"] = json!(folder);
    assert_eq!(code(home.ask(request)), "too_big");
}

#[cfg(unix)]
#[test]
fn links_in_a_skill_are_not_followed() {
    let home = home();
    let folder = home.dir.path().join("linked");
    write(&folder.join("SKILL.md"), &skill("linked", "x"));
    std::os::unix::fs::symlink("/etc/passwd", folder.join("secret")).unwrap();
    let found = home.ask(json!({"do": "skill_open", "folder": folder})).unwrap();
    assert_eq!(found["found"][0]["files"], json!(["SKILL.md"]));
}

#[test]
fn a_shared_skill_is_put_away_and_comes_back() {
    let home = home();
    write(&home.at(".agents/skills/one/SKILL.md"), &skill("one", "x"));
    let turn = |on: bool| json!({"do": "skill_turn", "place": "shared", "id": "one", "on": on});
    home.ask(turn(false)).unwrap();
    assert!(!home.at(".agents/skills/one").exists());
    assert_eq!(home.skill("one")["on"], false);
    let read = home.ask(json!({"do": "skill_read", "place": "shared", "id": "one"})).unwrap();
    assert!(read["text"].as_str().unwrap().contains("Body"));
    // Another one with this name has come in the meantime.
    write(&home.at(".agents/skills/one/SKILL.md"), "other");
    assert_eq!(code(home.ask(turn(true))), "exists");
    fs::remove_dir_all(home.at(".agents/skills/one")).unwrap();
    home.ask(turn(true)).unwrap();
    assert!(home.at(".agents/skills/one/SKILL.md").exists());
    assert_eq!(home.skill("one")["on"], true);
}

#[test]
fn the_switch_of_claude_and_codex_is_in_their_settings() {
    let home = home();
    write(&home.at(".claude/skills/one/SKILL.md"), &skill("other-name", "x"));
    write(&home.at(".codex/skills/two/SKILL.md"), &skill("two", "x"));
    for (tool, id) in [("claude", "one"), ("codex", "two")] {
        let key = home.skill(id)["key"].clone();
        for on in [false, true] {
            let change = json!({"kind": "turn_skill", "tool": tool, "skill": key, "on": on});
            let plan = home.ask(json!({"do": "plan", "change": change})).unwrap();
            home.ask(json!({"do": "apply", "change": change, "digest": plan["digest"]})).unwrap();
            assert_eq!(home.skill(id)["on"], on, "{tool}");
        }
        let request = json!({"do": "skill_turn", "place": tool, "id": id, "on": false});
        assert_eq!(code(home.ask(request)), "managed");
    }
}

#[test]
fn an_edit_keeps_the_line_ends_and_sees_other_changes() {
    let home = home();
    let file = home.at(".claude/skills/one/SKILL.md");
    write(&file, "a\r\nb\r\n");
    let read = home.ask(json!({"do": "skill_read", "place": "claude", "id": "one"})).unwrap();
    let edit = json!({"do": "skill_write", "place": "claude", "id": "one", "text": "a\nc\n",
        "hash": read["hash"]});
    home.ask(edit.clone()).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), "a\r\nc\r\n");
    assert_eq!(code(home.ask(edit)), "changed");
    let kept = fs::read_dir(home.places.data.join("extensions/replaced")).unwrap();
    assert_eq!(fs::read_to_string(kept.flatten().next().unwrap().path()).unwrap(), "a\r\nb\r\n");
}

#[test]
fn removing_gives_the_folder_and_forgets_the_source() {
    let home = home();
    let repo = home.repo();
    let found = home.fetch(&repo);
    home.ask(install(&found["found"][0], json!(["claude"]), false)).unwrap();
    let asked = |what: &str| json!({"do": what, "place": "claude", "id": "tidy"});
    let path = home.ask(asked("skill_remove")).unwrap();
    assert_eq!(path["trash"], json!(home.at(".claude").join("skills").join("tidy")));
    fs::remove_dir_all(home.at(".claude/skills/tidy")).unwrap();
    home.ask(asked("skill_forget")).unwrap();
    write(&home.at(".claude/skills/tidy/SKILL.md"), "mine");
    assert_eq!(home.skill("tidy")["source"], Value::Null);
    for id in ["..", "", "a/b", "nothing"] {
        let request = json!({"do": "skill_remove", "place": "claude", "id": id});
        assert_eq!(code(home.ask(request)), "not_found", "{id}");
    }
}

fn link_folder(from: &Path, to: &Path) {
    fs::create_dir_all(from.parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, from).unwrap();
    #[cfg(windows)]
    {
        let made = Command::new("cmd").args(["/c", "mklink", "/J"]).arg(from).arg(to).output();
        assert!(made.unwrap().status.success());
    }
}

#[test]
fn one_folder_for_two_tools_is_one_skill() {
    let home = home();
    fs::create_dir_all(home.at(".agents").join("skills")).unwrap();
    link_folder(&home.at(".claude").join("skills"), &home.at(".agents").join("skills"));
    let folder = home.dir.path().join("mine");
    write(&folder.join("SKILL.md"), &skill("mine", "x"));
    let found = home.ask(json!({"do": "skill_open", "folder": folder})).unwrap();
    let mut request = install(&found["found"][0], json!(["claude", "shared"]), false);
    request["folder"] = json!(folder);
    home.ask(request).unwrap();
    let all = home.ask(json!({"do": "list"})).unwrap();
    assert_eq!(all["skills"][0]["also"], json!(["shared"]));
    assert_eq!(all["skills"][1]["also"], json!(["claude"]));
}
