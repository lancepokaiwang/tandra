use std::fs;
use std::path::Path;

use serde_json::{Value, json};
use tandra_cli::servers::{Change, Error, MASK, Places, Plan, Tool, apply, list, plan};

struct Home {
    dir: tempfile::TempDir,
    places: Places,
}

fn home() -> Home {
    let dir = tempfile::tempdir().unwrap();
    let places = Places { home: dir.path().join("home"), data: dir.path().join("data") };
    Home { dir, places }
}

impl Home {
    fn write(&self, name: &str, text: &str) {
        let path = self.places.home.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.places.home.join(name)).unwrap()
    }
    fn json(&self, name: &str) -> Value {
        serde_json::from_str(&self.read(name)).unwrap()
    }
    fn plan(&self, change: Value) -> Result<Plan, Error> {
        plan(&self.places, &serde_json::from_value::<Change>(change).unwrap())
    }
    fn go(&self, change: Value) -> Result<Plan, Error> {
        let change: Change = serde_json::from_value(change).unwrap();
        let plan = plan(&self.places, &change)?;
        apply(&self.places, &change, &plan.digest)?;
        Ok(plan)
    }
    fn state(&self) -> Vec<(Tool, String, bool)> {
        list(&self.places).0.into_iter().map(|f| (f.tool, f.name, f.on)).collect()
    }
}

const CLAUDE: &str = ".claude.json";
const CODEX: &str = ".codex/config.toml";
const ANTIGRAVITY: &str = ".gemini/config/mcp_config.json";

const TOML: &str = r#"# My settings
model = "x"

[mcp_servers.docs] # the good one
command = "npx"
args = ["-y", "docs", "--api-key", "abc"]
startup_timeout_sec = 20

[mcp_servers.docs.env]
DOCS_TOKEN = "hush" # secret
LEVEL = "1"

[other]
a = 1
"#;

fn all(home: &Home) -> String {
    let (found, problems) = list(&home.places);
    serde_json::to_string(&(found, problems)).unwrap()
}

#[test]
fn servers_are_listed_without_their_secrets() {
    let home = home();
    home.write(CODEX, TOML);
    home.write(CLAUDE, r#"{"mcpServers": {"web": {"type": "http", "url": "https://me:pw@a.io/mcp/k3y9f8a7b6c5d4e3f2a1b0c9d8?key=zzz", "headers": {"Authorization": "Bearer qqq"}}, "tandra": {"command": "t"}}}"#);
    home.write(
        ANTIGRAVITY,
        r#"{"mcpServers": {"far": {"serverUrl": "https://b.io", "disabled": true}}}"#,
    );
    let text = all(&home);
    for secret in ["abc", "hush", "pw@", "k3y9", "zzz", "qqq"] {
        assert!(!text.contains(secret), "{secret} in {text}");
    }
    let (found, _) = list(&home.places);
    let of = |name: &str| found.iter().find(|f| f.name == name).unwrap();
    assert_eq!(of("docs").server.args, ["-y", "docs", "--api-key", MASK]);
    assert_eq!(of("web").server.url.as_deref(), Some("https://••••@a.io/mcp/••••?key=••••"));
    assert_eq!(of("far").server.url.as_deref(), Some("https://b.io"));
    assert!(!of("far").on && of("tandra").own && !of("web").own);
}

#[test]
fn hidden_values_stay_and_so_does_everything_else() {
    let home = home();
    home.write(CODEX, TOML);
    let server = json!({"command": "npx", "args": ["docs", "--api-key", MASK], "env": {"DOCS_TOKEN": MASK, "LEVEL": "2"}});
    let plan = home.go(json!({"kind": "set", "tools": ["codex"], "name": "docs", "server": server, "new": false})).unwrap();
    let text = home.read(CODEX);
    assert!(text.contains(r#"args = ["docs", "--api-key", "abc"]"#), "{text}");
    assert!(text.contains("DOCS_TOKEN = \"hush\" # secret"), "{text}");
    assert!(text.contains("LEVEL = \"2\"") && text.contains("startup_timeout_sec = 20"));
    assert!(
        text.starts_with("# My settings\n")
            && text.contains("# the good one")
            && text.contains("[other]\na = 1")
    );
    let preview = &plan.changes[0].preview;
    assert!(
        preview.contains("- arg: -y") && preview.contains("env LEVEL: •••• (new)"),
        "{preview}"
    );
    assert!(!preview.contains("abc") && !preview.contains("hush"));
    assert_eq!(home.read(".codex/config.toml.tandra-bak"), TOML);
}

#[test]
fn a_mask_without_an_old_value_is_refused() {
    let home = home();
    home.write(CODEX, TOML);
    let set = |server: Value| {
        home.plan(json!({"kind": "set", "tools": ["codex"], "name": "docs", "server": server, "new": false}))
    };
    let hidden = |r: Result<Plan, Error>| matches!(r, Err(Error::Hidden(_)));
    assert!(hidden(set(json!({"command": "npx", "env": {"OTHER": MASK}}))));
    assert!(hidden(set(json!({"command": "npx", "args": [MASK, MASK]}))));
    assert!(hidden(set(json!({"url": "https://x.io/••••"}))));
    assert!(matches!(set(json!({})), Err(Error::Empty)));
}

#[test]
fn a_new_server_can_go_to_all_tools_at_once() {
    let home = home();
    home.write(
        CLAUDE,
        "\u{feff}{\r\n  \"projects\": {\"a\": 1.10},\r\n  \"mcpServers\": {}\r\n}\r\n",
    );
    let server = json!({"url": "https://a.io/mcp", "headers": {"X-Key": "k"}});
    let change = json!({"kind": "set", "tools": ["claude", "codex", "antigravity"], "name": "web", "server": server, "new": true});
    let plan = home.go(change.clone()).unwrap();
    assert_eq!(plan.changes.len(), 3);
    assert!(plan.changes[1].is_new && !plan.changes[0].is_new);
    let text = home.read(CLAUDE);
    assert!(text.starts_with('\u{feff}') && text.contains("\r\n") && text.contains("1.10"));
    let claude: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap();
    assert_eq!(
        claude["mcpServers"]["web"],
        json!({"url": "https://a.io/mcp", "headers": {"X-Key": "k"}, "type": "http"})
    );
    assert!(
        home.read(CODEX).contains("[mcp_servers.web]") && home.read(CODEX).contains("http_headers")
    );
    assert_eq!(home.json(ANTIGRAVITY)["mcpServers"]["web"]["serverUrl"], "https://a.io/mcp");
    assert!(matches!(home.plan(change), Err(Error::Exists(_))));
}

#[test]
fn every_tool_can_switch_a_server_off_and_on_again() {
    let home = home();
    let entry = json!({"command": "x", "args": [], "env": {"K": "v"}, "timeout": 5, "disabledTools": ["y"]});
    let file = json!({"mcpServers": {"a": entry, "b": {"command": "b"}}, "z": 1});
    home.write(CLAUDE, &format!("{file:#}\n"));
    home.write(ANTIGRAVITY, &format!("{file:#}\n"));
    home.write(CODEX, TOML);
    for (tool, name) in [("claude", "a"), ("antigravity", "a"), ("codex", "docs")] {
        let turn =
            |on: bool| home.go(json!({"kind": "turn", "tool": tool, "name": name, "on": on}));
        let on = |home: &Home| {
            home.state().iter().find(|(t, n, _)| json!(t) == tool && n == name).unwrap().2
        };
        let plan = turn(false).unwrap();
        assert_eq!(plan.changes.len(), 1, "Tandra's own file is not shown");
        assert!(!on(&home), "{tool}");
        turn(true).unwrap();
        assert!(on(&home), "{tool}");
    }
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a"], entry);
    assert_eq!(home.read(ANTIGRAVITY), format!("{file:#}\n"));
    assert_eq!(home.read(CODEX), TOML);
}

#[test]
fn a_server_of_claude_that_is_off_can_be_changed_and_removed() {
    let home = home();
    home.write(CLAUDE, r#"{"mcpServers": {"a": {"command": "x", "env": {"K": "v"}}}}"#);
    home.go(json!({"kind": "turn", "tool": "claude", "name": "a", "on": false})).unwrap();
    let server = json!({"command": "y", "env": {"K": MASK}});
    home.go(
        json!({"kind": "set", "tools": ["claude"], "name": "a", "server": server, "new": false}),
    )
    .unwrap();
    assert_eq!(home.state(), [(Tool::Claude, "a".into(), false)]);
    // Somebody adds one with the same name. The one that is off is not lost, and does not win.
    home.write(CLAUDE, r#"{"mcpServers": {"a": {"command": "other"}}}"#);
    let on = json!({"kind": "turn", "tool": "claude", "name": "a", "on": true});
    assert!(matches!(home.plan(on.clone()), Err(Error::Exists(_))));
    home.write(CLAUDE, "{}");
    home.go(on).unwrap();
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a"]["env"]["K"], "v");
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a"]["command"], "y");
    home.go(json!({"kind": "turn", "tool": "claude", "name": "a", "on": false})).unwrap();
    home.go(json!({"kind": "remove", "tool": "claude", "name": "a"})).unwrap();
    assert_eq!(home.state(), []);
}

#[test]
fn a_copy_says_what_the_other_tool_does_not_know() {
    let home = home();
    home.write(CODEX, TOML);
    let plan =
        home.go(json!({"kind": "copy", "from": "codex", "to": "claude", "name": "docs"})).unwrap();
    assert_eq!(plan.lost, ["startup_timeout_sec"]);
    assert_eq!(home.json(CLAUDE)["mcpServers"]["docs"]["env"]["DOCS_TOKEN"], "hush");
    assert_eq!(home.json(CLAUDE)["mcpServers"]["docs"]["type"], "stdio");
}

#[test]
fn a_broken_file_is_named_and_never_written() {
    let home = home();
    home.write(CLAUDE, "{ broken");
    home.write(CODEX, TOML);
    let (found, problems) = list(&home.places);
    assert_eq!((found.len(), problems.len()), (1, 1));
    let change = json!({"kind": "set", "tools": ["codex", "claude"], "name": "n", "server": {"command": "x"}, "new": true});
    assert!(matches!(home.go(change), Err(Error::Malformed { .. })));
    assert_eq!((home.read(CLAUDE).as_str(), home.read(CODEX).as_str()), ("{ broken", TOML));
}

#[test]
fn only_the_plan_that_was_shown_is_written() {
    let home = home();
    home.write(CODEX, TOML);
    let change: Change =
        serde_json::from_value(json!({"kind": "remove", "tool": "codex", "name": "docs"})).unwrap();
    let shown = plan(&home.places, &change).unwrap();
    home.write(CODEX, &TOML.replace("\"npx\"", "\"other\""));
    assert!(matches!(apply(&home.places, &change, &shown.digest), Err(Error::Changed)));
    // Another part of the file may change.
    home.write(CODEX, &TOML.replace("a = 1", "a = 2"));
    apply(&home.places, &change, &shown.digest).unwrap();
    let text = home.read(CODEX);
    assert!(!text.contains("docs") && !text.contains("hush") && text.contains("a = 2"), "{text}");
}

#[test]
fn names_that_could_do_harm_and_the_own_server_are_refused() {
    let home = home();
    home.write(
        CLAUDE,
        r#"{"mcpServers": {"tandra": {"command": "t"}, "old name": {"command": "o"}}}"#,
    );
    for name in ["", "a b", "../x", "a.b", "é"] {
        let change = json!({"kind": "set", "tools": ["claude"], "name": name, "server": {"command": "x"}, "new": true});
        assert!(matches!(home.plan(change), Err(Error::Name)), "{name}");
    }
    for change in [
        json!({"kind": "remove", "tool": "claude", "name": "tandra"}),
        json!({"kind": "turn", "tool": "claude", "name": "tandra", "on": false}),
    ] {
        assert!(matches!(home.plan(change), Err(Error::Managed(_))));
    }
    // One that is there already can go, whatever it is called.
    home.go(json!({"kind": "remove", "tool": "claude", "name": "old name"})).unwrap();
}

#[test]
fn skills_are_switched_in_the_settings_of_their_tool() {
    let home = home();
    home.write(".claude/settings.json", "{\n  \"model\": \"x\"\n}\n");
    home.write(CODEX, TOML);
    let turn = |tool: &str, skill: &str, on: bool| {
        home.go(json!({"kind": "turn_skill", "tool": tool, "skill": skill, "on": on})).unwrap()
    };
    turn("claude", "deploy", false);
    turn("codex", r"C:\s\a\SKILL.md", false);
    turn("codex", r"C:\s\a\SKILL.md", false);
    assert_eq!(home.json(".claude/settings.json")["skillOverrides"]["deploy"], "off");
    let off = tandra_cli::servers::skills_off(&home.places);
    assert_eq!(off, (vec!["deploy".to_owned()], vec![r"C:\s\a\SKILL.md".to_owned()]));
    turn("claude", "deploy", true);
    turn("codex", r"C:\s\a\SKILL.md", true);
    assert_eq!(home.read(".claude/settings.json"), "{\n  \"model\": \"x\"\n}\n");
    assert_eq!(home.read(CODEX), TOML);
    assert!(Path::new(home.dir.path()).is_dir());
}

#[test]
fn another_kind_of_server_leaves_nothing_of_the_old_one() {
    let home = home();
    home.write(
        CODEX,
        "[mcp_servers.a]\nurl = \"https://a.io\"\nbearer_token_env_var = \"T\"\nstartup_timeout_sec = 9\n",
    );
    let server = json!({"command": "npx"});
    let plan = home
        .go(json!({"kind": "set", "tools": ["codex"], "name": "a", "server": server, "new": false}))
        .unwrap();
    assert_eq!(plan.lost, ["bearer_token_env_var"]);
    let text = home.read(CODEX);
    assert!(!text.contains("bearer") && !text.contains("url"), "{text}");
    assert!(text.contains("startup_timeout_sec = 9"));
}

#[test]
fn a_broken_file_is_not_quoted() {
    let home = home();
    home.write(CODEX, "a = 1\n[mcp_servers.a.env]\nTOKEN = \"hunter2-secret\n");
    let text = all(&home);
    assert!(!text.contains("hunter2") && text.contains("line 3"), "{text}");
    let error = home.plan(json!({"kind": "remove", "tool": "codex", "name": "a"})).unwrap_err();
    assert!(!error.to_string().contains("hunter2"), "{error}");
}

#[test]
fn a_server_that_was_put_away_is_not_replaced_by_another_one() {
    let home = home();
    let with =
        |key: &str| json!({"mcpServers": {"a": {"command": "x", "env": {"K": key}}}}).to_string();
    let turn =
        |name: &str, on: bool| json!({"kind": "turn", "tool": "claude", "name": name, "on": on});
    home.write(CLAUDE, &with("first"));
    home.go(turn("a", false)).unwrap();
    home.write(CLAUDE, &with("second"));
    let plan = home.go(turn("a", false)).unwrap();
    assert!(plan.changes.iter().any(|c| c.preview.contains("a-2")));
    assert_eq!(home.state().len(), 2);
    home.go(turn("a", true)).unwrap();
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a"]["env"]["K"], "second");
    home.go(turn("a-2", true)).unwrap();
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a-2"]["env"]["K"], "first");
}

#[test]
fn many_forms_of_secrets_are_hidden_and_stay() {
    let home = home();
    let args = [
        "--pass",
        "zq1",
        "--pwd=zq2",
        "DB_PASS=zq3",
        "Server=a b;Password=zq4 x",
        "AccountName=me;AccountKey=zq5",
        "host=db password=zq6",
        "Cookie: session=zq7",
        "run --api-key zq8 now",
        "https://a.io/zqabcdefghijklmnopqrst/mcp",
        "@scope/plain-package",
    ];
    let command = "npx foo --token zq9";
    let file = json!({"mcpServers": {"a": {"command": command, "args": args}}});
    home.write(CLAUDE, &file.to_string());
    let text = all(&home);
    assert!(!text.contains("zq"), "{text}");
    assert!(text.contains("@scope/plain-package") && text.contains("npx foo --token"));
    let server = serde_json::to_value(&list(&home.places).0[0].server).unwrap();
    home.go(
        json!({"kind": "set", "tools": ["claude"], "name": "a", "server": server, "new": false}),
    )
    .unwrap();
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a"]["args"], json!(args));
    assert_eq!(home.json(CLAUDE)["mcpServers"]["a"]["command"], command);
}

#[test]
fn comments_around_a_server_stay() {
    let home = home();
    let text = "x = 1\n\n# Mine\n# spare = 2\n\n[mcp_servers.a]\ncommand = \"x\" # why\n\n# Next\n[mcp_servers.b]\ncommand = \"y\"\n";
    home.write(CODEX, text);
    let server = json!({"command": "z"});
    home.go(
        json!({"kind": "set", "tools": ["codex"], "name": "a", "server": server, "new": false}),
    )
    .unwrap();
    assert_eq!(home.read(CODEX), text.replace("\"x\"", "\"z\""));
    home.go(json!({"kind": "remove", "tool": "codex", "name": "a"})).unwrap();
    let left = home.read(CODEX);
    assert!(
        left.contains("# Mine\n# spare = 2\n") && left.contains("# Next\n[mcp_servers.b]"),
        "{left}"
    );
    home.go(json!({"kind": "remove", "tool": "codex", "name": "b"})).unwrap();
    let left = home.read(CODEX);
    assert!(left.contains("# spare = 2\n") && left.contains("# Next"), "{left}");
}

#[test]
fn a_copy_of_a_server_that_is_off_is_off() {
    let home = home();
    home.write(CODEX, "[mcp_servers.a]\ncommand = \"x\"\nenabled = false\n");
    for to in ["claude", "antigravity"] {
        home.go(json!({"kind": "copy", "from": "codex", "to": to, "name": "a"})).unwrap();
    }
    assert!(home.state().iter().all(|(_, _, on)| !on), "{:?}", home.state());
    assert_eq!(home.state().len(), 3);
}

#[test]
fn a_copy_names_what_codex_does_not_understand() {
    let home = home();
    home.write(CLAUDE, r#"{"mcpServers": {"a": {"type": "sse", "url": "https://a.io", "headers": {"X": "${TOK}"}}}}"#);
    let plan = home.plan(json!({"kind": "copy", "from": "claude", "to": "codex", "name": "a"}));
    assert_eq!(plan.unwrap().lost, ["type: sse", "${…}"]);
}

#[test]
fn a_server_with_an_unusual_name_can_be_edited() {
    let home = home();
    home.write(CLAUDE, r#"{"mcpServers": {"my server": {"command": "x"}}}"#);
    let server = json!({"command": "y"});
    home.go(json!({"kind": "set", "tools": ["claude"], "name": "my server", "server": server, "new": false}))
        .unwrap();
    assert_eq!(home.json(CLAUDE)["mcpServers"]["my server"]["command"], "y");
}
