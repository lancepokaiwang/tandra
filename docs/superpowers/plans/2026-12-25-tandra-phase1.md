# Tandra 第一階段（共用紀錄）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude Code、Codex、Antigravity 透過同一份本機紀錄交接任務，使用者不需複製貼上。

**Architecture:** Rust workspace，三個 crate：`tandra-core`（SQLite 儲存與規則）、`tandra-mcp`（stdio MCP server）、`tandra-cli`（指令列與設定）。每個 agent 各啟動一個 MCP 程序，全部共用同一個 SQLite 檔。

**Tech Stack:** Rust、`rmcp` 3.x（features `server`、`transport-io`）、`rusqlite`（`bundled`）、`serde`/`serde_json`、`toml_edit`、`clap`、`directories`、`thiserror`、`tempfile`（測試）。

**Spec:** `docs/superpowers/specs/2026-12-25-tandra-design.md`（由「Tandra 設計規格」文件匯出 Markdown 放入 repo）

## Global Constraints

- 支援 Windows、macOS、Linux；三者都要在 CI 建置通過。手動測試以原生 Windows 為主，WSL 不在範圍。
- 授權 MIT。
- 資料庫放在使用者資料夾（`directories::ProjectDirs` 的 data dir），不放在任何 repo 內；環境變數 `TANDRA_DATA_DIR` 可覆寫。
- 不呼叫 AI 模型，不讀取或保存任何登入憑證，不做網路連線。
- 任務狀態固定四種：`todo`、`in_progress`、`waiting`、`done`。
- agent 名稱固定三種：`claude-code`、`codex`、`antigravity`。
- 修改任何使用者的設定檔或指示檔之前，一律先顯示變更並取得確認。
- MCP server 的 stdout 只能輸出協定訊息；log 一律寫到 stderr。
- 給人看的文字支援 `zh-TW` 與 `en`；給 agent 看的文字（工具說明、server instructions、指示區塊）一律英文。使用者輸入的內容原樣儲存。
- 每次任務狀態改變都記一筆事件（UTC 時間），供之後的全局統計使用。

## Review Focus

1. 多個 MCP 程序同時寫入：應全部成功，不出現 `database is locked`（Task 2）。
2. 同一資料夾的不同寫法（`C:\a\b`、`c:/a/b/`、子資料夾）：應對到同一個專案（Task 1）。
3. 未註冊的路徑：回傳錯誤並提示 `tandra project add`，不自動建立（Task 1、5）。
4. 既有設定檔含其他 MCP server，或格式損壞：保留其他內容；損壞時中止且檔案原封不動（Task 6）。
5. 紀錄累積很多：`get_project_context` 只回未完成任務、最近 5 筆交接、最近 10 筆決定（Task 3）。

## File Structure

```
Cargo.toml                      workspace
crates/tandra-core/src/lib.rs   公開 API 匯出
crates/tandra-core/src/db.rs    開啟資料庫、schema
crates/tandra-core/src/path.rs  路徑正規化
crates/tandra-core/src/project.rs
crates/tandra-core/src/task.rs
crates/tandra-core/src/record.rs  交接、決定、context
crates/tandra-mcp/src/main.rs   啟動
crates/tandra-mcp/src/tools.rs  六個工具
crates/tandra-cli/src/main.rs   指令
crates/tandra-cli/src/setup.rs  設定三個 agent
.github/workflows/ci.yml
README.md  LICENSE  docs/acceptance-phase1.md
```

---

### Task 1: 資料庫、路徑與專案

**Files:**
- Create: `Cargo.toml`, `crates/tandra-core/Cargo.toml`, `src/{lib,db,path,project}.rs`, `LICENSE`, `.gitignore`
- Test: `crates/tandra-core/tests/project.rs`

**Interfaces:**
- Produces:
  - `pub struct Store`；`Store::open(data_dir: &Path) -> Result<Store>`（檔名 `tandra.db`，`journal_mode=WAL`，`busy_timeout=5000`）
  - `pub fn normalize_path(raw: &str, case_insensitive: bool) -> String`
  - `Store::add_project(&self, name: &str, path: &str) -> Result<Project>`
  - `Store::list_projects(&self) -> Result<Vec<Project>>`
  - `Store::resolve_project(&self, path: &str) -> Result<Project>`（取路徑前綴最長者）
  - `pub struct Project { pub id: i64, pub name: String, pub path: String }`
  - `pub enum Error { UnknownProject(String), DuplicateProject(String), NotFound(i64), Invalid(String), Db(rusqlite::Error), Io(std::io::Error) }`

- [ ] **Step 1: 寫失敗測試**

```rust
#[test]
fn normalizes_windows_variants() {
    let a = normalize_path(r"C:\Work\App\", true);
    let b = normalize_path("c:/work/app", true);
    assert_eq!(a, b);
}

#[test]
fn resolves_subfolder_to_longest_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("outer", "/w/a").unwrap();
    s.add_project("inner", "/w/a/sub").unwrap();
    assert_eq!(s.resolve_project("/w/a/sub/x").unwrap().name, "inner");
    assert_eq!(s.resolve_project("/w/a/y").unwrap().name, "outer");
}

#[test]
fn rejects_unknown_and_sibling_prefix() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("a", "/w/app").unwrap();
    assert!(matches!(s.resolve_project("/w/app-old"), Err(Error::UnknownProject(_))));
    assert!(s.list_projects().unwrap().len() == 1);
}

#[test]
fn rejects_duplicate_path() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path()).unwrap();
    s.add_project("a", "/w/app").unwrap();
    assert!(matches!(s.add_project("b", "/w/app/"), Err(Error::DuplicateProject(_))));
}
```

- [ ] **Step 2:** `cargo test -p tandra-core` → 預期編譯失敗（函式未定義）
- [ ] **Step 3:** 實作上述介面。`resolve_project` 以路徑「段落」比對前綴，不做單純字串前綴；`case_insensitive` 由呼叫端傳 `cfg!(any(windows, target_os = "macos"))`。
- [ ] **Step 4:** `cargo test -p tandra-core` → 全部通過
- [ ] **Step 5:** `git add . && git commit -m "feat(core): projects and path resolution"`

### Task 2: 任務

**Files:**
- Create: `crates/tandra-core/src/task.rs`
- Test: `crates/tandra-core/tests/task.rs`

**Interfaces:**
- Consumes: `Store`、`Project.id`
- Produces:
  - `pub enum Status { Todo, InProgress, Waiting, Done }`、`pub enum Agent { ClaudeCode, Codex, Antigravity }`（serde 字串同 Global Constraints）
  - `pub struct Task { id: i64, project_id: i64, title: String, description: String, status: Status, assignee: Option<Agent>, updated_at: String }`（欄位皆 `pub`）
  - `Store::create_task(&self, project_id: i64, title: &str, description: &str, assignee: Option<Agent>) -> Result<Task>`
  - `pub struct TaskPatch { title: Option<String>, description: Option<String>, status: Option<Status>, assignee: Option<Agent> }`（欄位皆 `pub`，derive `Default`；`None` 代表不變）
  - `Store::update_task(&self, project_id: i64, task_id: i64, patch: TaskPatch) -> Result<Task>`
  - `Store::list_tasks(&self, project_id: i64, include_done: bool) -> Result<Vec<Task>>`
  - `pub struct TaskEvent { task_id: i64, from: Option<Status>, to: Status, at: String }`（欄位皆 `pub`；`at` 為 RFC 3339 UTC）
  - `Store::task_events(&self, task_id: i64) -> Result<Vec<TaskEvent>>`（舊到新）；`create_task` 與改變狀態的 `update_task` 在同一個 transaction 寫入事件

- [ ] **Step 1: 寫失敗測試**

```rust
#[test]
fn new_task_is_todo_and_done_is_hidden() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "修 bug", "中文說明", None).unwrap();
    assert_eq!(t.status, Status::Todo);
    s.update_task(p, t.id, TaskPatch { status: Some(Status::Done), ..Default::default() }).unwrap();
    assert!(s.list_tasks(p, false).unwrap().is_empty());
    assert_eq!(s.list_tasks(p, true).unwrap()[0].description, "中文說明");
}

#[test]
fn empty_title_and_foreign_task_are_rejected() {
    let (s, p) = store_with_project();
    assert!(matches!(s.create_task(p, "  ", "", None), Err(Error::Invalid(_))));
    let other = s.add_project("o", "/w/o").unwrap().id;
    let t = s.create_task(p, "x", "", None).unwrap();
    assert!(matches!(s.update_task(other, t.id, TaskPatch::default()), Err(Error::NotFound(_))));
}

#[test]
fn edits_title_and_description_only() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "舊標題", "舊說明", Some(Agent::Codex)).unwrap();
    let u = s.update_task(p, t.id, TaskPatch {
        title: Some("新標題".into()), description: Some("新說明".into()), ..Default::default() }).unwrap();
    assert_eq!((u.title.as_str(), u.description.as_str()), ("新標題", "新說明"));
    assert_eq!((u.status, u.assignee), (Status::Todo, Some(Agent::Codex)));
    let blank = TaskPatch { title: Some("  ".into()), ..Default::default() };
    assert!(matches!(s.update_task(p, t.id, blank), Err(Error::Invalid(_))));
}

#[test]
fn records_an_event_per_status_change() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    let start = TaskPatch { status: Some(Status::InProgress), ..Default::default() };
    s.update_task(p, t.id, start).unwrap();
    let same = TaskPatch { status: Some(Status::InProgress), ..Default::default() };
    s.update_task(p, t.id, same).unwrap();
    let e = s.task_events(t.id).unwrap();
    assert_eq!(e.iter().map(|e| e.to).collect::<Vec<_>>(), vec![Status::Todo, Status::InProgress]);
}

#[test]
fn concurrent_writers_do_not_lock() {
    let dir = tempfile::tempdir().unwrap();
    let p = Store::open(dir.path()).unwrap().add_project("a", "/w/a").unwrap().id;
    let handles: Vec<_> = (0..3).map(|_| {
        let path = dir.path().to_owned();
        std::thread::spawn(move || {
            let s = Store::open(&path).unwrap();
            for i in 0..100 { s.create_task(p, &format!("t{i}"), "", None).unwrap(); }
        })
    }).collect();
    for h in handles { h.join().unwrap(); }
    assert_eq!(Store::open(dir.path()).unwrap().list_tasks(p, true).unwrap().len(), 300);
}
```

`store_with_project() -> (Store, i64)` 放在 `tests/common/mod.rs`，temp dir 需在測試期間保留。

- [ ] **Step 2:** `cargo test -p tandra-core --test task` → 失敗
- [ ] **Step 3:** 實作介面。
- [ ] **Step 4:** 同一指令 → 通過
- [ ] **Step 5:** `git add . && git commit -m "feat(core): tasks"`

### Task 3: 交接、決定、專案 context

**Files:**
- Create: `crates/tandra-core/src/record.rs`
- Test: `crates/tandra-core/tests/record.rs`

**Interfaces:**
- Consumes: Task 2 的型別
- Produces:
  - `pub struct NewHandoff { task_id: i64, from: Agent, to: Option<Agent>, done: String, next: String }`
  - `Store::add_handoff(&self, project_id: i64, h: NewHandoff) -> Result<Handoff>`（`to` 有值時把任務 `assignee` 改成 `to`，狀態改 `todo`）
  - `Store::add_decision(&self, project_id: i64, content: &str, reason: &str) -> Result<Decision>`
  - `Store::context(&self, project_id: i64) -> Result<Context>`；`Context { project, tasks, handoffs, decisions }`，全部可序列化，新到舊排序

- [ ] **Step 1: 寫失敗測試**

```rust
#[test]
fn handoff_reassigns_task() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", Some(Agent::ClaudeCode)).unwrap();
    s.add_handoff(p, NewHandoff { task_id: t.id, from: Agent::ClaudeCode,
        to: Some(Agent::Codex), done: "寫完解析器".into(), next: "補測試".into() }).unwrap();
    let c = s.context(p).unwrap();
    assert_eq!(c.tasks[0].assignee, Some(Agent::Codex));
    assert_eq!(c.handoffs[0].next, "補測試");
}

#[test]
fn context_is_bounded() {
    let (s, p) = store_with_project();
    let t = s.create_task(p, "x", "", None).unwrap();
    for i in 0..20 {
        s.add_handoff(p, NewHandoff { task_id: t.id, from: Agent::Codex, to: None,
            done: format!("{i}"), next: "n".into() }).unwrap();
        s.add_decision(p, &format!("d{i}"), "r").unwrap();
    }
    let c = s.context(p).unwrap();
    assert_eq!((c.handoffs.len(), c.decisions.len()), (5, 10));
    assert_eq!(c.handoffs[0].done, "19");
    s.update_task(p, t.id, TaskPatch { status: Some(Status::Done), ..Default::default() }).unwrap();
    assert!(s.context(p).unwrap().tasks.is_empty());
}
```

- [ ] **Step 2:** `cargo test -p tandra-core --test record` → 失敗
- [ ] **Step 3:** 實作；`add_handoff` 用 transaction，狀態有改變時同樣寫入 `TaskEvent`；排序以自增 id 為準。
- [ ] **Step 4:** 通過
- [ ] **Step 5:** `git add . && git commit -m "feat(core): handoffs, decisions, context"`

### Task 4: 指令列

**Files:**
- Create: `crates/tandra-cli/Cargo.toml`, `src/main.rs`（binary 名稱 `tandra`）, `src/i18n.rs`
- Test: `crates/tandra-cli/tests/cli.rs`

**Interfaces:**
- Consumes: Task 1–3
- Produces 指令：
  - `tandra project add <path> [--name <n>]`（name 預設為資料夾名稱；路徑先轉絕對路徑）
  - `tandra project list`
  - `tandra context [path]`（預設目前資料夾）
  - `tandra task add <title> [--desc <d>]`、`tandra task list [--all]`、`tandra task update <id> [--status <s>] [--title <t>] [--desc <d>]`
  - `tandra_core::default_data_dir() -> PathBuf`（讀 `TANDRA_DATA_DIR`，Task 5 共用）
  - `pub enum Lang { ZhTw, En }`、`pub fn detect_lang(flag: Option<&str>, env: Option<&str>, system: Option<&str>) -> Lang`（優先序：`--lang`、`TANDRA_LANG`、系統語系；`zh-TW`／`zh-Hant` 開頭為 `ZhTw`，其餘 `En`）
  - `pub fn t(lang: Lang, msg: Msg) -> String`；`Msg` 是 enum，`match` 不寫萬用分支，漏翻譯就編譯失敗。系統語系用 `sys-locale` 取得

- [ ] **Step 1: 寫失敗測試**：用 `std::process::Command` 與 `env!("CARGO_BIN_EXE_tandra")`，設 `TANDRA_DATA_DIR` 為 temp dir。`add_then_list`：`project add <tmp>` 成功後 `project list` 的 stdout 含資料夾名稱。`unknown_project_hints_add`：在未註冊資料夾執行 `context`，exit code 非 0 且 stderr 含 `tandra project add`。`picks_language`（`i18n.rs` 單元測試）：`detect_lang(Some("en"), Some("zh-TW"), None) == Lang::En`、`detect_lang(None, None, Some("zh-Hant-TW")) == Lang::ZhTw`、`detect_lang(None, None, Some("fr-CA")) == Lang::En`。
- [ ] **Step 2:** `cargo test -p tandra-cli` → 失敗
- [ ] **Step 3:** 用 `clap` derive 實作。
- [ ] **Step 4:** 通過
- [ ] **Step 5:** `git add . && git commit -m "feat(cli): project and task commands"`

### Task 5: MCP server

**Files:**
- Create: `crates/tandra-mcp/Cargo.toml`, `src/{main,tools}.rs`
- Test: `crates/tandra-mcp/tests/stdio.rs`

**Interfaces:**
- Consumes: `Store`、`default_data_dir()`
- Produces 六個工具。**每個工具都必填 `project_path`**（agent 傳入自己的工作資料夾；不依賴 server 程序的工作目錄）。

| 工具 | 其他參數 |
|---|---|
| `get_project_context` | 無 |
| `list_tasks` | `include_done?: bool` |
| `create_task` | `title`, `description?`, `assignee?` |
| `update_task` | `task_id`, `title?`, `description?`, `status?`, `assignee?` |
| `add_handoff` | `task_id`, `from`, `to?`, `done`, `next` |
| `add_decision` | `content`, `reason` |

回傳 JSON 文字；`core::Error` 轉成工具錯誤（`isError`），不可讓程序結束。

- [ ] **Step 1:** 先讀 `rmcp` 所用版本在 docs.rs 的 server 與 `#[tool]` 範例，再寫程式。
- [ ] **Step 2: 寫失敗測試**：啟動 binary，經 stdin 逐行送 JSON-RPC `initialize`、`notifications/initialized`、`tools/list`、`tools/call`。
  - `lists_six_tools`：名稱集合等於上表六個。
  - `handoff_roundtrip_across_processes`：程序一 `create_task` 後 `add_handoff`（`from: claude-code`, `to: codex`），結束；程序二呼叫 `get_project_context`，回傳含相同的 `done`、`next`。
  - `unknown_project_is_tool_error`：回應 `isError == true` 且訊息含 `tandra project add`，之後的 `tools/list` 仍有回應。
- [ ] **Step 3:** `cargo test -p tandra-mcp` → 失敗
- [ ] **Step 4:** 實作。server instructions 寫明：開工先呼叫 `get_project_context`；開始做某任務時用 `update_task` 設為 `in_progress`，做完設為 `done`；停下或做完前呼叫 `add_handoff`。
- [ ] **Step 5:** `cargo test -p tandra-mcp` → 通過
- [ ] **Step 6:** `git add . && git commit -m "feat(mcp): stdio server with six tools"`

### Task 6: `tandra setup`

**Files:**
- Create: `crates/tandra-cli/src/setup.rs`
- Test: `crates/tandra-cli/tests/setup.rs`

**Interfaces:**
- Produces:
  - `pub struct Change { path: PathBuf, before: Option<String>, after: String }`
  - `pub fn plan_setup(home: &Path, project: &Path, mcp_bin: &Path) -> Result<Vec<Change>>`（只計算，不寫入）
  - `pub fn apply(changes: &[Change]) -> Result<()>`（既有檔案先複製成 `<原檔名>.tandra-bak`）
  - 指令 `tandra setup [project]`：印出每個變更，輸入 `y` 才寫入；提示文字經 `t(lang, …)`

| 檔案 | 寫入內容 |
|---|---|
| `<home>/.claude.json` | `mcpServers.tandra = {"command": <bin>, "args": []}` |
| `<home>/.codex/config.toml` | `[mcp_servers.tandra]`，`command`、`args = []` |
| `<home>/.gemini/config/mcp_config.json` | `mcpServers.tandra = {"command": <bin>, "args": []}` |
| `<project>/AGENTS.md` | 指示區塊（沒有檔案就建立） |
| `<project>/CLAUDE.md` | 只有檔案已存在時才加指示區塊 |

指示區塊（固定文字，重跑時整段取代）：

```
<!-- tandra:start -->
Before you start, call tandra get_project_context with this project's folder as project_path.
When you start a task, set it to in_progress with update_task; set it to done when finished.
Before you stop, call add_handoff with what is done and what comes next.
<!-- tandra:end -->
```

- [ ] **Step 1: 寫失敗測試**（`home`、`project` 都用 temp dir）
  - `preserves_other_servers`：三個設定檔預先放入另一個 server `other`（TOML 另含一行註解），套用後 `other` 與註解仍在。
  - `idempotent`：套用兩次後，第二次 `plan_setup` 回傳空陣列。
  - `malformed_config_aborts`：`.claude.json` 內容為 `{oops`，`plan_setup` 回傳 `Err` 且訊息含檔名；檔案內容不變。
  - `claude_md_only_when_present`：沒有 `CLAUDE.md` 時，變更清單不含它。
- [ ] **Step 2:** `cargo test -p tandra-cli --test setup` → 失敗
- [ ] **Step 3:** 實作；JSON 用 `serde_json`（啟用 `preserve_order`），TOML 用 `toml_edit`。
- [ ] **Step 4:** 通過
- [ ] **Step 5:** `git add . && git commit -m "feat(cli): setup for three agents"`

### Task 7: CI、README、實機驗收

**Files:**
- Create: `.github/workflows/ci.yml`, `README.md`, `docs/acceptance-phase1.md`

- [ ] **Step 1:** CI matrix `windows-latest`、`macos-latest`、`ubuntu-latest`，跑 `cargo test --workspace` 與 `cargo clippy --workspace -- -D warnings`。
- [ ] **Step 2:** README：用途、安裝（`cargo install --path crates/tandra-cli` 與 `crates/tandra-mcp`）、`project add`、`setup`、資料存放位置、MIT。
- [ ] **Step 3:** 在原生 Windows 實機驗收，結果逐項記在 `docs/acceptance-phase1.md`（通過／失敗＋看到的畫面）：
  1. `tandra setup` 後，Claude Code（桌面 app 與 VS Code 擴充各一次）、Codex app、Antigravity app 都列得出 tandra 的六個工具。
  2. 在 Claude Code 說「做一半，交接給 Codex」，`tandra context` 看得到該筆交接。
  3. 在 Codex 與 Antigravity 只說「接手目前的工作」，兩者都能說出下一步，全程沒有貼上交接內容。
  4. 某個 app 讀不到設定時，記下它實際使用的設定檔位置，修正 Task 6 的路徑表與測試。
- [ ] **Step 4:** `git add . && git commit -m "ci: three-platform build; docs: phase 1 acceptance"`
