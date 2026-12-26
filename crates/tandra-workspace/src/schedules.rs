//! What the tools have planned by themselves. Tandra only reads it: their makers
//! do not say that other programs may change these files.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToolSchedule {
    pub tool: &'static str,
    pub name: String,
    /// When it runs, as an iCalendar rule. The Claude app does not write it
    /// into the file.
    pub rule: Option<String>,
    /// `None` if the file does not say it.
    pub active: Option<bool>,
}

/// The schedules of the Codex app and of the Claude app on this computer.
pub fn tool_schedules() -> Vec<ToolSchedule> {
    let home = std::env::home_dir().unwrap_or_default();
    let folder = |variable: &str, usual: &str| {
        std::env::var_os(variable)
            .filter(|path| !path.is_empty())
            .map_or_else(|| home.join(usual), PathBuf::from)
    };
    let mut all = codex(&folder("CODEX_HOME", ".codex").join("automations"));
    all.extend(claude(&folder("CLAUDE_CONFIG_DIR", ".claude").join("scheduled-tasks")));
    all
}

/// The text of the file `name` in each folder below `root`, by folder.
fn files(root: &Path, name: &str) -> Vec<(String, String)> {
    let mut found: Vec<_> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let text = std::fs::read_to_string(entry.path().join(name)).ok()?;
            Some((entry.file_name().to_string_lossy().into_owned(), text))
        })
        .collect();
    found.sort();
    found
}

fn codex(root: &Path) -> Vec<ToolSchedule> {
    let read = |(folder, text): (String, String)| {
        let table: toml::Table = text.parse().ok()?;
        let get = |key: &str| table.get(key).and_then(|value| value.as_str()).map(str::to_owned);
        Some(ToolSchedule {
            tool: "codex",
            name: get("name").unwrap_or(folder),
            rule: get("rrule"),
            active: get("status").map(|status| status == "ACTIVE"),
        })
    };
    files(root, "automation.toml").into_iter().filter_map(read).collect()
}

fn claude(root: &Path) -> Vec<ToolSchedule> {
    let read = |(folder, text): (String, String)| {
        let head = text.strip_prefix("---").and_then(|rest| rest.split("\n---").next());
        let name = head
            .into_iter()
            .flat_map(str::lines)
            .find_map(|line| line.strip_prefix("name:"))
            .map(|name| name.trim().trim_matches(['"', '\'']).to_owned())
            .filter(|name| !name.is_empty());
        ToolSchedule { tool: "claude", name: name.unwrap_or(folder), rule: None, active: None }
    };
    files(root, "SKILL.md").into_iter().map(read).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, folder: &str, name: &str, text: &str) {
        std::fs::create_dir_all(root.join(folder)).unwrap();
        std::fs::write(root.join(folder).join(name), text).unwrap();
    }

    #[test]
    fn reads_what_codex_has_planned() {
        let dir = tempfile::tempdir().unwrap();
        let file = "automation.toml";
        put(
            dir.path(),
            "a",
            file,
            "name = \"Check\"\nstatus = \"PAUSED\"\nrrule = \"FREQ=HOURLY\"\n",
        );
        put(dir.path(), "b", file, "status = \"ACTIVE\"\n");
        put(dir.path(), "c", file, "not = = toml");
        let all = codex(dir.path());
        let short: Vec<_> =
            all.iter().map(|s| (s.name.as_str(), s.rule.as_deref(), s.active)).collect();
        assert_eq!(short, [("Check", Some("FREQ=HOURLY"), Some(false)), ("b", None, Some(true))]);
    }

    #[test]
    fn reads_the_names_of_what_claude_has_planned() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), "a", "SKILL.md", "---\nname: \"Morning\"\n---\nname: no\n");
        put(dir.path(), "b", "SKILL.md", "Only a prompt.");
        let names: Vec<_> = claude(dir.path()).into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["Morning", "b"]);
        assert!(claude(&dir.path().join("none")).is_empty());
    }
}
