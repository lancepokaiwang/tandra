//! Text shown to people. Text for agents lives elsewhere and stays in English.

use tandra_core::{Error, Status};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    ZhTw,
    En,
}

/// Picks the first non-blank setting: `--lang`, then `TANDRA_LANG`, then the
/// system locale.
pub fn detect_lang(flag: Option<&str>, env: Option<&str>, system: Option<&str>) -> Lang {
    let tag = [flag, env, system]
        .into_iter()
        .flatten()
        .find(|s| !s.trim().is_empty())
        .unwrap_or_default()
        .trim()
        .replace('_', "-")
        .to_lowercase();
    if tag.starts_with("zh-tw") || tag.starts_with("zh-hant") { Lang::ZhTw } else { Lang::En }
}

/// Every message for people. `t` matches without a wildcard arm, so a missing
/// translation does not compile.
#[derive(Debug, Clone, Copy)]
pub enum Msg<'a> {
    HelpApp,
    HelpLang,
    HelpProject,
    HelpProjectAdd,
    HelpProjectList,
    HelpProjectPath,
    HelpProjectName,
    HelpContext,
    HelpContextPath,
    HelpTask,
    HelpTaskAdd,
    HelpTaskList,
    HelpTaskUpdate,
    HelpTaskTitle,
    HelpTaskDesc,
    HelpTaskAll,
    HelpTaskId,
    HelpTaskStatus,
    ProjectAdded { name: &'a str, path: &'a str },
    NoProjects,
    FolderNotFound(&'a str),
    NameNeeded,
    TaskAdded(i64),
    TaskUpdated(i64),
    NoTasks,
    StatusName(Status),
    HeadingTasks,
    HeadingHandoffs,
    HeadingDecisions,
    Nothing,
    HandoffDone(&'a str),
    HandoffNext(&'a str),
    DecisionReason(&'a str),
    Failed(&'a Error),
}

pub fn t(lang: Lang, msg: Msg) -> String {
    match lang {
        Lang::En => en(msg),
        Lang::ZhTw => zh_tw(msg),
    }
}

fn en(msg: Msg) -> String {
    match msg {
        Msg::HelpApp => "Shared task records for Claude Code, Codex and Antigravity".into(),
        Msg::HelpLang => "Display language: zh-TW or en".into(),
        Msg::HelpProject => "Manage projects".into(),
        Msg::HelpProjectAdd => "Register a folder as a project".into(),
        Msg::HelpProjectList => "List registered projects".into(),
        Msg::HelpProjectPath => "Project folder".into(),
        Msg::HelpProjectName => "Project name (default: folder name)".into(),
        Msg::HelpContext => "Show open tasks, recent handoffs and decisions".into(),
        Msg::HelpContextPath => "A folder inside the project (default: current folder)".into(),
        Msg::HelpTask => "Manage tasks of the project in the current folder".into(),
        Msg::HelpTaskAdd => "Add a task".into(),
        Msg::HelpTaskList => "List unfinished tasks".into(),
        Msg::HelpTaskUpdate => "Change a task".into(),
        Msg::HelpTaskTitle => "Task title".into(),
        Msg::HelpTaskDesc => "Task description".into(),
        Msg::HelpTaskAll => "Include finished tasks".into(),
        Msg::HelpTaskId => "Task number".into(),
        Msg::HelpTaskStatus => "Task status".into(),
        Msg::ProjectAdded { name, path } => format!("Added project {name} ({path})"),
        Msg::NoProjects => "No projects yet. Add one with `tandra project add <path>`.".into(),
        Msg::FolderNotFound(path) => format!("Folder not found: {path}"),
        Msg::NameNeeded => "This folder has no name; pass one with --name.".into(),
        Msg::TaskAdded(id) => format!("Added task #{id}"),
        Msg::TaskUpdated(id) => format!("Updated task #{id}"),
        Msg::NoTasks => "No tasks to show.".into(),
        Msg::StatusName(status) => match status {
            Status::Todo => "to do".into(),
            Status::InProgress => "in progress".into(),
            Status::Waiting => "waiting for you".into(),
            Status::Done => "done".into(),
        },
        Msg::HeadingTasks => "Open tasks".into(),
        Msg::HeadingHandoffs => "Recent handoffs".into(),
        Msg::HeadingDecisions => "Recent decisions".into(),
        Msg::Nothing => "(none)".into(),
        Msg::HandoffDone(text) => format!("Done: {text}"),
        Msg::HandoffNext(text) => format!("Next: {text}"),
        Msg::DecisionReason(text) => format!("Reason: {text}"),
        Msg::Failed(e) => format!("Error: {e}"),
    }
}

fn zh_tw(msg: Msg) -> String {
    match msg {
        Msg::HelpApp => "Claude Code、Codex、Antigravity 共用的任務紀錄".into(),
        Msg::HelpLang => "顯示語言：zh-TW 或 en".into(),
        Msg::HelpProject => "管理專案".into(),
        Msg::HelpProjectAdd => "把資料夾註冊成專案".into(),
        Msg::HelpProjectList => "列出已註冊的專案".into(),
        Msg::HelpProjectPath => "專案資料夾".into(),
        Msg::HelpProjectName => "專案名稱（預設為資料夾名稱）".into(),
        Msg::HelpContext => "顯示未完成任務、最近的交接與決定".into(),
        Msg::HelpContextPath => "專案內的任一資料夾（預設為目前資料夾）".into(),
        Msg::HelpTask => "管理目前資料夾所屬專案的任務".into(),
        Msg::HelpTaskAdd => "新增任務".into(),
        Msg::HelpTaskList => "列出未完成的任務".into(),
        Msg::HelpTaskUpdate => "修改任務".into(),
        Msg::HelpTaskTitle => "任務標題".into(),
        Msg::HelpTaskDesc => "任務說明".into(),
        Msg::HelpTaskAll => "包含已完成的任務".into(),
        Msg::HelpTaskId => "任務編號".into(),
        Msg::HelpTaskStatus => "任務狀態".into(),
        Msg::ProjectAdded { name, path } => format!("已新增專案 {name}（{path}）"),
        Msg::NoProjects => "還沒有專案。用 `tandra project add <path>` 新增。".into(),
        Msg::FolderNotFound(path) => format!("找不到資料夾：{path}"),
        Msg::NameNeeded => "這個資料夾沒有名稱，請用 --name 指定。".into(),
        Msg::TaskAdded(id) => format!("已新增任務 #{id}"),
        Msg::TaskUpdated(id) => format!("已更新任務 #{id}"),
        Msg::NoTasks => "沒有可顯示的任務。".into(),
        Msg::StatusName(status) => match status {
            Status::Todo => "待辦".into(),
            Status::InProgress => "進行中".into(),
            Status::Waiting => "等你".into(),
            Status::Done => "完成".into(),
        },
        Msg::HeadingTasks => "未完成任務".into(),
        Msg::HeadingHandoffs => "最近的交接".into(),
        Msg::HeadingDecisions => "最近的決定".into(),
        Msg::Nothing => "（無）".into(),
        Msg::HandoffDone(text) => format!("已完成：{text}"),
        Msg::HandoffNext(text) => format!("下一步：{text}"),
        Msg::DecisionReason(text) => format!("理由：{text}"),
        Msg::Failed(e) => match e {
            Error::UnknownProject(path) => {
                format!("錯誤：`{path}` 不屬於任何專案，請先執行 `tandra project add <path>`")
            }
            Error::DuplicateProject(path) => format!("錯誤：`{path}` 已經註冊過"),
            Error::NotFound(id) => format!("錯誤：這個專案沒有任務 #{id}"),
            Error::Invalid(detail) => format!("錯誤：輸入無效（{detail}）"),
            Error::Db(e) => format!("錯誤：資料庫錯誤（{e}）"),
            Error::Io(e) => format!("錯誤：檔案錯誤（{e}）"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_language() {
        assert_eq!(detect_lang(Some("en"), Some("zh-TW"), None), Lang::En);
        assert_eq!(detect_lang(None, None, Some("zh-Hant-TW")), Lang::ZhTw);
        assert_eq!(detect_lang(None, None, Some("fr-CA")), Lang::En);
    }

    #[test]
    fn accepts_posix_spelling_and_skips_blank_values() {
        assert_eq!(detect_lang(None, Some("zh_TW.UTF-8"), None), Lang::ZhTw);
        assert_eq!(detect_lang(None, Some(""), Some("zh-TW")), Lang::ZhTw);
        assert_eq!(detect_lang(None, None, Some("zh-CN")), Lang::En);
        assert_eq!(detect_lang(None, None, None), Lang::En);
    }

    #[test]
    fn translates() {
        assert_ne!(t(Lang::En, Msg::NoProjects), t(Lang::ZhTw, Msg::NoProjects));
    }
}
