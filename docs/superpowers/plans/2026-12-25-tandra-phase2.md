# Tandra 第二階段（桌面介面）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一個視窗切換多個專案，看檔案、看 git 變更、跑官方 CLI，不必另開檔案總管。

**Architecture:** 不含 Tauri 的邏輯（檔案、git、終端機、VS Code）放在 `tandra-workspace` crate，可直接用 `cargo test` 測。`apps/desktop/src-tauri` 只把它包成 Tauri 指令。前端是 React，只透過 `src/api.ts` 呼叫後端。

**Tech Stack:** Tauri 2.13（不用 3.0 alpha）、`tauri-plugin-dialog` 2、`portable-pty` 0.9、React 19、TypeScript、Vite、Vitest、`@xterm/xterm` 6。

**Spec:** `docs/superpowers/specs/2026-12-25-tandra-design.md`（「分階段功能」第 2 列）

## Global Constraints

- 支援 Windows、macOS、Linux，三者都要在 CI 建置。手動測試以原生 Windows 為主。
- 不呼叫 AI 模型，不讀取或保存登入憑證，Tandra 自己不連網。
- 不取代 VS Code 的編輯器：檔案只能看，不能改。
- 介面支援 `zh-TW` 與 `en`；漏翻譯要在編譯時失敗。使用者輸入的內容原樣顯示。
- 專案清單來自第一階段的 `Store`，不另存一份。
- 前端只能傳 `project_id` 與相對路徑；後端拒絕離開專案資料夾的路徑（`..`、絕對路徑、指到外面的連結）。
- 終端機只能啟動固定清單：`claude`、`codex`、`agy`、系統預設 shell。
- 測試只用暫存資料夾。
- 不在範圍：agent 狀態、一鍵交接、PR 列表（第三階段），統計與用量（第四、五階段）。

## Review Focus

1. 專案裡的連結指到專案外：不能讀到外面的檔案（Task 1）。
2. 很大的檔案、二進位檔、非 UTF-8 檔：不當掉，明確顯示原因（Task 1）。
3. 不是 git repo、還沒有 commit、檔名含空白或中文、改名：變更清單仍正確（Task 2）。
4. repo 自己的 git 設定要求執行外部程式（`fsmonitor`、外部 diff）：不執行（Task 2）。
5. 切換專案時，終端機繼續跑、輸出不遺失；關閉分頁會結束程式（Task 3、5）。

## File Structure

```
crates/tandra-workspace/src/lib.rs       公開 API、Error
crates/tandra-workspace/src/files.rs     列目錄、預覽
crates/tandra-workspace/src/git.rs       狀態、diff
crates/tandra-workspace/src/terminal.rs  PTY 工作階段
crates/tandra-workspace/src/editor.rs    開啟 VS Code
apps/desktop/src-tauri/                  Tauri 外殼與指令
apps/desktop/src/api.ts                  唯一呼叫後端的地方
apps/desktop/src/i18n.ts                 兩種語言的文字
apps/desktop/src/diff.ts                 解析 unified diff
apps/desktop/src/components/             ProjectList、ProjectView、FileTree、Preview、Changes、Terminals
```

---

### Task 1: 檔案列表與預覽

**Files:** Create `crates/tandra-workspace/{Cargo.toml,src/lib.rs,src/files.rs}`；Test `tests/files.rs`

**Produces:**
- `enum Error { Outside, NotFound, Git(String), Terminal(String), Editor(String), Io(io::Error) }`，`Error::code(&self) -> &'static str`（`outside`、`not_found`、`git`、`terminal`、`editor`、`io`）
- `resolve(root: &Path, rel: &str) -> Result<PathBuf>`：`rel` 以 `/` 分隔，空字串代表根目錄；canonicalize 後必須仍在 root 內
- `struct Entry { name: String, path: String, is_dir: bool }`；`list_dir(root, rel) -> Result<Vec<Entry>>`：資料夾在前，再依名稱（不分大小寫）；隱藏 `.git`
- `enum Preview { Text { text, truncated }, Image { data_url }, Binary { size }, TooLarge { size } }`（serde tag `kind`，snake_case）；`preview(root, rel) -> Result<Preview>`。文字上限 1 MiB（超過則截斷）；圖片 png/jpg/jpeg/gif/webp 上限 5 MiB（超過為 `TooLarge`）；前 8 KiB 含 NUL 為 `Binary`；其他非 UTF-8 以替代字元顯示

- [ ] **Step 1: 寫失敗測試**：`lists_folders_first_and_hides_git`、`rejects_paths_outside_the_project`（`..`、`a/../..`、絕對路徑、指到外面的連結，皆為 `Error::Outside`）、`previews_text_with_limit`（1 MiB + 1 byte 的檔案 `truncated == true`，且多位元組字元不會切壞）、`detects_binary_and_images`、`missing_file_is_not_found`
- [ ] **Step 2:** `cargo test -p tandra-workspace` → 編譯失敗
- [ ] **Step 3:** 實作
- [ ] **Step 4:** 同一指令 → 通過
- [ ] **Step 5:** commit `feat(workspace): file listing and preview`

### Task 2: git 狀態與 diff

**Files:** Create `src/git.rs`；Test `tests/git.rs`

**Produces:**
- `enum ChangeKind { Added, Modified, Deleted, Renamed, Untracked, Conflicted }`（snake_case）
- `struct FileChange { path: String, old_path: Option<String>, kind: ChangeKind }`
- `struct GitStatus { branch: Option<String>, changes: Vec<FileChange> }`；`git_status(root) -> Result<Option<GitStatus>>`（不是 repo 為 `None`）
- `struct Diff { text: String, truncated: bool }`；`git_diff(root, path: &str, old_path: Option<&str>) -> Result<Diff>`：相對 HEAD 的 unified diff，上限 1 MiB；未追蹤的檔案與沒有 commit 的 repo 以「全部新增」呈現

使用系統的 `git`，參數一律帶 `--no-optional-locks -c core.fsmonitor=false -c core.quotepath=false`，diff 另帶 `--no-ext-diff --no-textconv --no-color`；路徑放在 `--` 之後並加 `:(literal)`。專案是 repo 子資料夾時，只列該資料夾內的變更，路徑相對於專案。Windows 啟動時不跳出主控台視窗。

- [ ] **Step 1: 寫失敗測試**：`plain_folder_has_no_status`、`reports_every_kind_of_change`（含空白與中文檔名、改名的 `old_path`）、`project_inside_a_larger_repo`、`repo_without_commits`、`diff_shows_added_and_removed_lines`、`untracked_file_diff_is_all_added`、`repo_settings_cannot_run_programs`（設定 `core.fsmonitor` 與 `diff.external` 指向會建立標記檔的腳本，標記檔不得出現）
- [ ] **Step 2:** 失敗 → **Step 3:** 實作 → **Step 4:** 通過
- [ ] **Step 5:** commit `feat(workspace): git status and diff`

### Task 3: 終端機與 VS Code

**Files:** Create `src/terminal.rs`、`src/editor.rs`；Test `tests/terminal.rs`

**Produces:**
- `enum Program { Claude, Codex, Antigravity, Shell }`（`claude`、`codex`、`antigravity`、`shell`）
- `struct Terminals`；`open(&self, root: &Path, program: Program, cols: u16, rows: u16, on_event: impl Fn(TerminalEvent) + Send + 'static) -> Result<u32>`；`write(&self, id, &[u8])`、`resize(&self, id, cols, rows)`、`close(&self, id)`；`Drop` 時關閉全部
- `enum TerminalEvent { Output(Vec<u8>), Exit(Option<u32>) }`：`Exit` 一定最後送、只送一次
- `open_in_vscode(root: &Path) -> Result<()>`

啟動方式：Windows 用 `cmd.exe /D /C <name>`（可執行 `.exe` 與 npm 的 `.cmd`），shell 用 `powershell.exe`（有 `pwsh` 就用它）；macOS、Linux 用 `$SHELL -l -i -c "exec <name>"`，這樣從 Dock 啟動也找得到 CLI。VS Code：Windows 從 PATH 找到 `code.cmd` 後直接執行旁邊的 `Code.exe`，路徑不經過 shell；macOS 用 `open -a "Visual Studio Code"`；Linux 用 `code`。

- [ ] **Step 1: 寫失敗測試**（用 `Program::Shell`）：`runs_in_the_project_folder_and_echoes_input`、`reports_exit_once_and_last`、`closing_ends_the_program`、`sessions_are_independent`、`unknown_session_is_an_error`
- [ ] **Step 2:** 失敗 → **Step 3:** 實作 → **Step 4:** 通過
- [ ] **Step 5:** commit `feat(workspace): terminal sessions and VS Code`

### Task 4: Tauri 外殼

**Files:** Create `apps/desktop/src-tauri/**`、`apps/desktop/{package.json,index.html,vite.config.ts,tsconfig.json}`；Modify `Cargo.toml`（加入 workspace；`default-members` 只含 `crates/*`，沒有 GUI 相依套件也能跑 `cargo test`）

**Produces 指令**（錯誤一律為 `{ code, detail }`）：
`list_projects() -> { id, name, path, exists }[]`、`add_project(path)`、`list_dir(projectId, path)`、`preview(projectId, path)`、`git_status(projectId)`、`git_diff(projectId, path, oldPath)`、`terminal_open(projectId, program, cols, rows, onOutput: Channel, onExit: Channel) -> id`、`terminal_write(id, data)`、`terminal_resize(id, cols, rows)`、`terminal_close(id)`、`open_in_vscode(projectId)`

- 會碰檔案或 git 的指令用 `async`，不卡住視窗。
- CSP：`default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src ipc: http://ipc.localhost`。權限只開 core 與 dialog 的 open。
- [ ] **Step 1: 寫失敗測試**（`src-tauri/src/commands.rs`）：`projects_report_missing_folders`、`unknown_project_is_an_error`、`errors_serialize_with_code_and_detail`
- [ ] **Step 2～4:** 失敗 → 實作 → 通過，且 `npm run tauri build -- --no-bundle` 成功
- [ ] **Step 5:** commit `feat(desktop): Tauri shell`

### Task 5: 介面

**Files:** Create `apps/desktop/src/**`；Test `src/*.test.ts(x)`

- 左側：專案列表與「新增專案」（系統的選資料夾視窗）。資料夾不存在的專案標示出來。
- 中間：「檔案」與「變更」兩個分頁。檔案樹逐層載入。
- 右側：檔案預覽或 diff。頂端有「用 VS Code 開啟」。
- 下方：終端機分頁；按鈕啟動 Claude Code、Codex、Antigravity、終端機。
- 每個開過的專案保留自己的畫面，切換時只隱藏，終端機不中斷。
- 變更清單在視窗有焦點時每 3 秒更新，回到視窗時立即更新。
- 語言：預設依系統，右下可切換並記住。深淺色跟隨系統。
- `parseDiff(text: string): DiffLine[]`，`DiffLine { kind: 'add' | 'del' | 'context' | 'hunk' | 'meta', text, oldNo?, newNo? }`
- [ ] **Step 1: 寫失敗測試**：`parseDiff` 的行號與種類（含內容以 `---`、`+++` 開頭的行）、`detectLanguage`、`switching projects keeps each view mounted`、`file tree loads a folder once opened`、`backend errors are shown in the chosen language`、`missing project folder is marked`
- [ ] **Step 2～4:** `npm test` 失敗 → 實作 → 通過，`npm run build` 通過型別檢查
- [ ] **Step 5:** commit `feat(desktop): project window`

### Task 6: 實際執行、CI 與文件

- [ ] **Step 1:** 用暫存資料夾與兩個示範專案啟動真正的 app，逐項操作：切換專案、看檔案、看 diff、開終端機並輸入指令、切走再切回。截圖檢查。
- [ ] **Step 2:** CI 加一個 job，在三個平台執行 `npm ci`、`npm test`、`npm run build`、桌面 crate 的 test 與 clippy；Ubuntu 先安裝 Tauri 需要的系統套件。
- [ ] **Step 3:** README 加上桌面介面的需求、啟動與建置方式；新增 `docs/acceptance-phase2.md`。
- [ ] **Step 4:** commit `ci: build the desktop app; docs: phase 2`
