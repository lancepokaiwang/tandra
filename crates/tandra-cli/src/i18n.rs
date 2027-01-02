//! Text shown to people. Text for agents lives elsewhere and stays in English.

use std::path::Path;

use tandra_core::{Error, Status};

use crate::setup::{Outcome, SetupError, Step, list};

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
    HelpTaskShow,
    HelpTaskTitle,
    HelpTaskDesc,
    HelpTaskAll,
    HelpTaskJson,
    HelpSearch,
    HelpSearchQuery,
    HelpSearchLimit,
    HelpTaskId,
    HelpTaskStatus,
    ProjectAdded { name: &'a str, path: &'a str },
    NoProjects,
    FolderNotFound(&'a str),
    NameNeeded,
    TaskAdded(i64),
    TaskUpdated(i64),
    NoTasks,
    NothingFound,
    ReadAll(&'a str),
    StatusName(Status),
    PausedMark { by_user: bool },
    HeadingTasks,
    HeadingHandoffs,
    HeadingDecisions,
    HeadingDescription,
    HeadingPaused,
    HeadingChecklist { done: usize, all: usize },
    HeadingHandoff,
    HeadingProgress,
    Nothing,
    HandoffDone(&'a str),
    HandoffNext(&'a str),
    ProgressFiles(&'a str),
    ProgressOld,
    DecisionReason(&'a str),
    Failed(&'a Error),
    RecordsCopied(&'a Path),
    HelpSetup,
    HelpSetupProject,
    SetupChange { path: &'a Path, is_new: bool },
    SetupStep(&'a Step),
    SetupOutcome { path: &'a Path, outcome: &'a Outcome },
    SetupCompare,
    SetupReformat,
    SetupUnregistered(&'a Path),
    SetupProject(&'a str),
    SetupInstructions(&'a Path),
    SetupOtherFolder,
    SetupConfirm,
    SetupDone,
    SetupCancelled,
    SetupNothing,
    SetupNoServer(&'a Path),
    SetupNoHome,
    SetupEnvIgnored(&'a str),
    SetupFailed(&'a SetupError),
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
        Msg::HelpTaskShow => "Show all of one task, also a finished one".into(),
        Msg::HelpTaskTitle => "Task title".into(),
        Msg::HelpTaskDesc => "Task description".into(),
        Msg::HelpTaskAll => "Include finished tasks".into(),
        Msg::HelpTaskJson => "Print JSON for scripts".into(),
        Msg::HelpSearch => "Find tasks, handoffs, progress, decisions and notes".into(),
        Msg::HelpSearchQuery => {
            "Words that all have to be in it, or for example note:1 for all of one".into()
        }
        Msg::HelpSearchLimit => "How many to show, newest first".into(),
        Msg::HelpTaskId => "Task number".into(),
        Msg::HelpTaskStatus => "Task status".into(),
        Msg::ProjectAdded { name, path } => format!("Added project {name} ({path})"),
        Msg::NoProjects => "No projects yet. Add one with `tandra project add <path>`.".into(),
        Msg::FolderNotFound(path) => format!("Folder not found: {path}"),
        Msg::NameNeeded => "This folder has no name; pass one with --name.".into(),
        Msg::TaskAdded(id) => format!("Added task #{id}"),
        Msg::TaskUpdated(id) => format!("Updated task #{id}"),
        Msg::NoTasks => "No tasks to show.".into(),
        Msg::NothingFound => "Nothing found.".into(),
        Msg::ReadAll(command) => format!("All of it: {command}"),
        Msg::StatusName(status) => match status {
            Status::Todo => "to do".into(),
            Status::InProgress => "in progress".into(),
            Status::Waiting => "waiting for you".into(),
            Status::Done => "done".into(),
        },
        Msg::PausedMark { by_user: true } => "paused by you".into(),
        Msg::PausedMark { by_user: false } => "paused".into(),
        Msg::HeadingTasks => "Open tasks".into(),
        Msg::HeadingHandoffs => "Recent handoffs".into(),
        Msg::HeadingDecisions => "Recent decisions".into(),
        Msg::HeadingDescription => "Description".into(),
        Msg::HeadingPaused => "Paused because".into(),
        Msg::HeadingChecklist { done, all } => format!("Checklist ({done}/{all})"),
        Msg::HeadingHandoff => "Latest handoff".into(),
        Msg::HeadingProgress => "Latest progress".into(),
        Msg::Nothing => "(none)".into(),
        Msg::HandoffDone(text) => format!("Done: {text}"),
        Msg::HandoffNext(text) => format!("Next: {text}"),
        Msg::DecisionReason(text) => format!("Reason: {text}"),
        Msg::ProgressFiles(text) => format!("Files: {text}"),
        Msg::ProgressOld => "(may be out of date)".into(),
        Msg::Failed(Error::Paused { id, .. }) => format!(
            "Error: task #{id} is paused. To go on with it, press Resume on its page in the desktop app."
        ),
        Msg::Failed(e) => format!("Error: {e}"),
        Msg::RecordsCopied(old) => format!(
            "Copied your records from {} to the new location. Restart every agent now: one that is still running keeps writing to the old file.",
            old.display()
        ),
        Msg::HelpSetup => "Connect Claude Code, Codex and Antigravity to Tandra".into(),
        Msg::HelpSetupProject => "Project folder (default: current folder)".into(),
        Msg::SetupChange { path, is_new: true } => format!("New file: {}", path.display()),
        Msg::SetupChange { path, is_new: false } => {
            format!("Change: {} (backup: *.tandra-bak)", path.display())
        }
        Msg::SetupStep(step) => match step {
            Step::Command { new, hides_old: false } => format!("Starts Tandra with {new}"),
            Step::Command { new, hides_old: true } => {
                format!("Starts Tandra with {new} (the old one is hidden)")
            }
            Step::NoArgs { old: 0 } => "Sets an empty list of arguments".into(),
            Step::NoArgs { old: 1 } => "Removes the old argument (hidden)".into(),
            Step::NoArgs { old } => format!("Removes the {old} old arguments (hidden)"),
            Step::Setting(line) => format!("Adds {line}"),
            Step::Rule(rule) => format!("Allows {rule}"),
            Step::Comment => "Removes a comment next to these settings (hidden)".into(),
            Step::Instructions { text, replace: true } => {
                format!(
                    "Replaces the instructions of Tandra (the old ones are hidden) with:\n{text}"
                )
            }
            Step::Instructions { text, replace: false } => {
                format!("Adds the instructions of Tandra at the end:\n{text}")
            }
            Step::End => "Removes the spaces and empty lines at the end of the old text".into(),
        },
        Msg::SetupOutcome { path, outcome } => {
            let path = path.display();
            match outcome {
                Outcome::Written { backup: Some(backup) } => {
                    format!("Changed     {path}\n            backup: {}", backup.display())
                }
                Outcome::Written { backup: None } => {
                    format!("Created     {path}\n            there was no file before")
                }
                Outcome::NoBackup => {
                    format!("Failed      {path}\n            no backup could be made; not changed")
                }
                Outcome::NotReplaced { backup } => format!(
                    "Failed      {path}\n            not changed; backup: {}",
                    backup.display()
                ),
                Outcome::NotCreated { left: false } => {
                    format!("Failed      {path}\n            there is no file")
                }
                Outcome::NotCreated { left: true } => format!(
                    "Failed      {path}\n            there was no file before; only a part may be written"
                ),
                Outcome::NotTried => format!("Not tried   {path}"),
            }
        }
        Msg::SetupCompare => {
            "Compare the files with their backups before you decide what to restore.".into()
        }
        Msg::SetupReformat => {
            "The rest of this file keeps its content but gets a new layout.".into()
        }
        Msg::SetupUnregistered(path) => format!(
            "Warning: {0} is not a Tandra project yet, so agents cannot use it. Run `tandra project add \"{0}\"`.",
            path.display()
        ),
        Msg::SetupConfirm => "Write these changes? [y/N] ".into(),
        Msg::SetupProject(path) => format!("Registered project: {path}"),
        Msg::SetupInstructions(path) => format!("Instructions go to: {}", path.display()),
        Msg::SetupOtherFolder => {
            "To set up the folder of the project instead, cancel and run this again there.".into()
        }
        Msg::SetupDone => "Done. Restart the agents to load the new settings.".into(),
        Msg::SetupCancelled => "Cancelled. Nothing was written.".into(),
        Msg::SetupNothing => "Everything is already set up.".into(),
        Msg::SetupNoServer(path) => format!(
            "Error: {} not found. Install it with `cargo install --path crates/tandra-mcp`.",
            path.display()
        ),
        Msg::SetupNoHome => "Error: cannot find your home folder.".into(),
        Msg::SetupEnvIgnored(name) => format!(
            "Warning: {name} is set, but setup only changes the default location in your home folder."
        ),
        Msg::SetupFailed(e) => match e {
            SetupError::ChangedSincePreview { .. } => {
                format!("Error: {e}. Nothing was written; run `tandra setup` again.")
            }
            _ => format!("Error: {e}"),
        },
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
        Msg::HelpTaskShow => "顯示一件任務的完整內容，已完成的也可以".into(),
        Msg::HelpTaskTitle => "任務標題".into(),
        Msg::HelpTaskDesc => "任務說明".into(),
        Msg::HelpTaskAll => "包含已完成的任務".into(),
        Msg::HelpTaskJson => "輸出給腳本用的 JSON".into(),
        Msg::HelpSearch => "搜尋任務、交接、進度、決定與記事".into(),
        Msg::HelpSearchQuery => "要同時包含的文字；用 note:1 這種寫法可看一筆的全文".into(),
        Msg::HelpSearchLimit => "最多顯示幾筆，由新到舊".into(),
        Msg::HelpTaskId => "任務編號".into(),
        Msg::HelpTaskStatus => "任務狀態".into(),
        Msg::ProjectAdded { name, path } => format!("已新增專案 {name}（{path}）"),
        Msg::NoProjects => "還沒有專案。用 `tandra project add <path>` 新增。".into(),
        Msg::FolderNotFound(path) => format!("找不到資料夾：{path}"),
        Msg::NameNeeded => "這個資料夾沒有名稱，請用 --name 指定。".into(),
        Msg::TaskAdded(id) => format!("已新增任務 #{id}"),
        Msg::TaskUpdated(id) => format!("已更新任務 #{id}"),
        Msg::NoTasks => "沒有可顯示的任務。".into(),
        Msg::NothingFound => "沒有找到。".into(),
        Msg::ReadAll(command) => format!("查看全文：{command}"),
        Msg::StatusName(status) => match status {
            Status::Todo => "待辦".into(),
            Status::InProgress => "進行中".into(),
            Status::Waiting => "等你".into(),
            Status::Done => "完成".into(),
        },
        Msg::PausedMark { by_user: true } => "你已暫停".into(),
        Msg::PausedMark { by_user: false } => "已暫停".into(),
        Msg::HeadingTasks => "未完成任務".into(),
        Msg::HeadingHandoffs => "最近的交接".into(),
        Msg::HeadingDecisions => "最近的決定".into(),
        Msg::HeadingDescription => "說明".into(),
        Msg::HeadingPaused => "暫停原因".into(),
        Msg::HeadingChecklist { done, all } => format!("完成條件（{done}/{all}）"),
        Msg::HeadingHandoff => "最近交接".into(),
        Msg::HeadingProgress => "最近進度".into(),
        Msg::Nothing => "（無）".into(),
        Msg::HandoffDone(text) => format!("已完成：{text}"),
        Msg::HandoffNext(text) => format!("下一步：{text}"),
        Msg::DecisionReason(text) => format!("理由：{text}"),
        Msg::ProgressFiles(text) => format!("檔案：{text}"),
        Msg::ProgressOld => "（這筆進度可能已過期）".into(),
        Msg::Failed(e) => match e {
            Error::UnknownProject(path) => {
                format!("錯誤：`{path}` 不屬於任何專案，請先執行 `tandra project add <path>`")
            }
            Error::DuplicateProject(path) => format!("錯誤：`{path}` 已經註冊過"),
            Error::NotFound(id) => format!("錯誤：這個專案沒有任務 #{id}"),
            Error::InUse(detail) => format!("錯誤：還在使用中（{detail}）"),
            Error::Invalid(detail) => format!("錯誤：輸入無效（{detail}）"),
            Error::Paused { id, .. } => {
                format!("錯誤：任務 #{id} 已暫停。若要恢復，請在桌面版的任務頁按「繼續」。")
            }
            Error::OldRecords { path, detail } => format!(
                "錯誤：無法從 {} 複製舊紀錄（{detail}）。請修復或移走該檔案後再試一次",
                path.display()
            ),
            Error::Db(e) => format!("錯誤：資料庫錯誤（{e}）"),
            Error::Io(e) => format!("錯誤：檔案錯誤（{e}）"),
        },
        Msg::RecordsCopied(old) => format!(
            "已把紀錄從 {} 複製到新位置。請立刻重新啟動所有 agent：還在執行的 agent 會繼續寫入舊檔。",
            old.display()
        ),
        Msg::HelpSetup => "讓 Claude Code、Codex、Antigravity 連上 Tandra".into(),
        Msg::HelpSetupProject => "專案資料夾（預設為目前資料夾）".into(),
        Msg::SetupChange { path, is_new: true } => format!("新檔案：{}", path.display()),
        Msg::SetupChange { path, is_new: false } => {
            format!("修改：{}（備份為 *.tandra-bak）", path.display())
        }
        Msg::SetupStep(step) => match step {
            Step::Command { new, hides_old: false } => format!("用 {new} 啟動 Tandra"),
            Step::Command { new, hides_old: true } => {
                format!("改用 {new} 啟動 Tandra（原值已隱藏）")
            }
            Step::NoArgs { old: 0 } => "設定空的參數清單".into(),
            Step::NoArgs { old } => format!("清空原有的 {old} 個參數（內容已隱藏）"),
            Step::Setting(line) => format!("新增 {line}"),
            Step::Rule(rule) => format!("允許 {rule}"),
            Step::Comment => "移除這些設定旁的註解（內容已隱藏）".into(),
            Step::Instructions { text, replace: true } => {
                format!("取代 Tandra 的指示（舊內容已隱藏），新內容：\n{text}")
            }
            Step::Instructions { text, replace: false } => {
                format!("在檔案結尾加上 Tandra 的指示：\n{text}")
            }
            Step::End => "移除原內容結尾的空白與空行".into(),
        },
        Msg::SetupOutcome { path, outcome } => {
            let path = path.display();
            match outcome {
                Outcome::Written { backup: Some(backup) } => {
                    format!("已更新    {path}\n          本次備份：{}", backup.display())
                }
                Outcome::Written { backup: None } => {
                    format!("已建立    {path}\n          原先沒有這個檔案")
                }
                Outcome::NoBackup => format!("失敗      {path}\n          無法備份，檔案沒有改動"),
                Outcome::NotReplaced { backup } => {
                    format!(
                        "失敗      {path}\n          檔案沒有改動；本次備份：{}",
                        backup.display()
                    )
                }
                Outcome::NotCreated { left: false } => {
                    format!("失敗      {path}\n          沒有建立檔案")
                }
                Outcome::NotCreated { left: true } => {
                    format!("失敗      {path}\n          原先沒有這個檔案，可能只寫了一部分")
                }
                Outcome::NotTried => format!("未嘗試    {path}"),
            }
        }
        Msg::SetupCompare => "請先比對檔案與備份，再決定要還原哪些內容。".into(),
        Msg::SetupReformat => "這個檔案的其他內容不變，但會重新排版。".into(),
        Msg::SetupUnregistered(path) => format!(
            "警告：{0} 還不是 Tandra 專案，agent 無法使用。請執行 `tandra project add \"{0}\"`。",
            path.display()
        ),
        Msg::SetupConfirm => "要寫入這些變更嗎？[y/N] ".into(),
        Msg::SetupProject(path) => format!("登記的專案：{path}"),
        Msg::SetupInstructions(path) => format!("指示檔寫入：{}", path.display()),
        Msg::SetupOtherFolder => "若要設定專案的根目錄，請取消，並在根目錄重新執行。".into(),
        Msg::SetupDone => "完成。請重新啟動各個 agent 以載入新設定。".into(),
        Msg::SetupCancelled => "已取消，沒有寫入任何檔案。".into(),
        Msg::SetupNothing => "已經設定好了，不需要變更。".into(),
        Msg::SetupNoServer(path) => format!(
            "錯誤：找不到 {}。請用 `cargo install --path crates/tandra-mcp` 安裝。",
            path.display()
        ),
        Msg::SetupNoHome => "錯誤：找不到你的使用者資料夾。".into(),
        Msg::SetupEnvIgnored(name) => {
            format!("警告：你設定了 {name}，但 setup 只會修改使用者資料夾內的預設位置。")
        }
        Msg::SetupFailed(e) => match e {
            SetupError::Malformed { path, detail } => {
                format!("錯誤：無法解析 {}（{detail}）", path.display())
            }
            SetupError::Unclear { path } => {
                format!("錯誤：無法說明 {} 會怎麼改，所以沒有寫入", path.display())
            }
            SetupError::Io { path, source } => {
                format!("錯誤：無法存取 {}（{source}）", path.display())
            }
            SetupError::Partial { written, source } => {
                format!("{}。已寫入：{}", zh_tw(Msg::SetupFailed(source)), list(written))
            }
            SetupError::ChangedSincePreview { path } => format!(
                "錯誤：{} 在預覽後被改動。沒有寫入任何檔案，請重新執行 `tandra setup`。",
                path.display()
            ),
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
