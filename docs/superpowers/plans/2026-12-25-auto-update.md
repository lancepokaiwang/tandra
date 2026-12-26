# 自動更新 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 發佈 GitHub release 後，安裝版的 Tandra 自動下載、驗證並安裝新版。

**Architecture:** Tauri updater 在 Rust 端檢查與下載，把驗證過的檔案留在記憶體，等使用者按按鈕或關閉視窗時安裝。安裝檔附上 CLI 與 MCP server，app 啟動時複製到固定的 `bin`。推標籤後由 GitHub Actions 建立 release 草稿。

**Tech Stack:** Tauri 2.13、`tauri-plugin-updater` 2.14、React 19、Vitest、GitHub Actions、`tauri-apps/tauri-action`。

**Spec:** `docs/superpowers/specs/2026-12-25-auto-update-design.md`

## Global Constraints

- 更新網址：`https://github.com/lancepokaiwang/tandra/releases/latest/download/latest.json`
- 檢查時機：啟動時，之後每 6 小時。自動更新預設開啟。
- 附帶程式名稱：`bundled-tandra`、`bundled-tandra-mcp`；複製後是 `<default_data_dir()>/bin/tandra`、`tandra-mcp`（Windows 加 `.exe`）。
- 格式只有 `nsis`、`app`、`dmg`、`appimage`。
- 介面文字要有 zh-TW 與 en。網頁不取得任何 `updater:*` 權限。
- 私鑰與密碼不進 repo、不印在輸出裡。
- 工作在 `.claude/worktrees/auto-update` 的 `feat/auto-update`，不動主資料夾裡 Codex 的檔案。

## Review Focus

1. `tandra-mcp` 正在執行時更新：舊的繼續跑，新檔就位（Task 1 測試）。
2. 下載好後關掉開關再關閉 app：不安裝（Task 2 測試）。
3. 沒有網路或 GitHub 回應錯誤：自動檢查不跳錯誤，手動檢查才顯示（Task 3 測試）。
4. 從原始碼編譯的版本：不檢查，設定裡說明原因（Task 2、3 測試）。
5. 重複按「立即檢查」或與定時檢查同時發生：只下載一次（Task 2 測試）。

---

### Task 1: 附帶程式的複製

**Files:**
- Create: `apps/desktop/src-tauri/src/bundled.rs`（測試放在同檔）
- Modify: `apps/desktop/src-tauri/src/main.rs`

**Interfaces:**
- Produces: `bundled::source() -> Option<PathBuf>`（執行檔所在資料夾，僅當其中有 `bundled-tandra-mcp`）；`bundled::sync(source: &Path, bin: &Path) -> std::io::Result<()>`

- [ ] **Step 1: 寫失敗的測試**（`tempfile`）
  - `copies_both_programs_under_their_real_names`：`sync` 後 `bin` 有兩個檔，內容相同，沒有 `bundled-` 開頭的檔。
  - `leaves_equal_files_alone`：第二次 `sync` 後修改時間不變。
  - `replaces_a_program_that_is_running`：把測試執行檔自己複製成 `bin/tandra-mcp` 並以 `--ignored wait_for_kill` 啟動（一個 `#[ignore]`、睡 30 秒的測試），`sync` 成功、新內容就位、子程序仍在執行；測試最後結束子程序。
  - `removes_leftovers`：`bin` 裡沒有人使用的 `tandra-mcp.old-1` 在 `sync` 後消失。
  - `is_executable`（`#[cfg(unix)]`）：權限是 `0o755`。
- [ ] **Step 2:** `cargo test -p tandra-desktop bundled`，預期編譯失敗。
- [ ] **Step 3: 實作。** 先刪得掉的 `*.old-*` 就刪，刪不掉略過。內容不同才處理：用 `fs::read`／`fs::write` 寫到 `bin` 裡的暫存檔（不用 `fs::copy`，它在 macOS 會連隔離標記一起複製），把現有檔改名為 `<name>.old-<n>`（第一個沒用過的 n），再把暫存檔改名就位；最後一步失敗時把舊檔改回來。
- [ ] **Step 4:** 在 `main()` 建立視窗前執行 `sync`；失敗只 `eprintln!`，不阻止啟動。`bin` 是 `default_data_dir()?.join("bin")`。
- [ ] **Step 5:** 測試通過，`cargo clippy -p tandra-desktop --all-targets -- -D warnings` 沒有警告，commit。

### Task 2: Rust 端的更新

**Files:**
- Create: `apps/desktop/src-tauri/src/update.rs`（測試放在同檔）
- Modify: `apps/desktop/src-tauri/Cargo.toml`、`Cargo.lock`、`src/main.rs`、`tauri.conf.json`

**Interfaces:**
- Consumes: `bundled::source()`
- Produces（Tauri commands）：
  - `update_status() -> Status`
  - `update_check() -> Result<Status, CommandError>`：檢查，有新版就下載，完成後才回傳。錯誤代碼 `"update"`。
  - `update_auto(on: bool)`：關閉 app 時是否安裝，初始值 `false`。
  - `update_restart() -> Result<(), CommandError>`
  - `Status { version: String, supported: bool, ready: Option<String> }`，`ready` 是已下載的版本。
- Produces: `Pending<T>`，與 Tauri 無關、可單獨測試：`async fn check<F>(&self, find: F) -> Result<(), E>`、`take(&self) -> Option<T>`、`take_on_exit(&self) -> Option<T>`、`set_auto(&self, bool)`

- [ ] **Step 1: 寫失敗的測試**，以假的 `find` 測 `Pending`
  - `two_checks_download_once`：兩個同時的 `check` 只呼叫 `find` 一次。
  - `a_failed_check_can_be_repeated`
  - `exit_installs_only_when_automatic`：預設與 `set_auto(false)` 時 `take_on_exit()` 是 `None`；`set_auto(true)` 時是 `Some`。
  - `installs_only_once`：`take()` 之後 `take_on_exit()` 是 `None`。
- [ ] **Step 2:** 確認失敗，再實作 `Pending`。`check` 全程持有 async mutex；已有下載好的版本就直接回傳，不再檢查。
- [ ] **Step 3: 接上 plugin。** 加 `tauri-plugin-updater = "2.14"`。`tauri.conf.json` 的 `plugins.updater` 填 `endpoints` 與 `pubkey`（由 Task 4 Step 1 產生，先做那一步），`windows.installMode` 是 `passive`。
  - `supported` 等於 `bundled::source().is_some()`；不支援時 `update_check` 不連網，直接回傳狀態。
  - 用 `updater_builder().on_before_exit(..)` 呼叫 `App::close_all()`，因為 Windows 的 `install()` 會直接結束程式，不觸發 `RunEvent::Exit`。
  - `update_restart`：`take()` 後 `install()`，再 `app.restart()`（Windows 不會走到這行）。安裝失敗時把下載內容放回去並回傳錯誤。
  - `RunEvent::Exit`：先 `close_all()`，再對 `take_on_exit()` 的結果執行 `update.restart_after_install(false).install(bytes)`，錯誤只 `eprintln!`。
- [ ] **Step 4:** 測試與 clippy 通過，commit。

### Task 3: 介面

**Files:**
- Create: `apps/desktop/src/updates.ts`
- Modify: `src/api.ts`、`src/settings.ts`、`src/i18n.ts`、`src/App.tsx`、`src/components/ProjectList.tsx`、`src/components/SettingsDialog.tsx`、`src/styles.css`
- Test: `src/App.test.tsx`

**Interfaces:**
- Consumes: Task 2 的四個 commands
- Produces: `Settings.autoUpdate: boolean`（預設 `true`）；`useUpdates(auto: boolean): { status?: UpdateStatus; checking: boolean; error: unknown; check(): void; restart(): void }`

- [ ] **Step 1: 寫失敗的測試**（`mockIPC`、假計時器）
  - 啟動時呼叫 `update_auto {on: true}` 與 `update_check` 各一次；6 小時後再呼叫一次 `update_check`。
  - 儲存的設定是 `autoUpdate: false` 時，呼叫 `update_auto {on: false}`，不呼叫 `update_check`。
  - `ready: '0.2.0'` 時側邊欄出現「重新啟動並更新」，按下後呼叫 `update_restart`；`ready: null` 時沒有。
  - 自動檢查失敗時畫面沒有 `alert`；在設定按「立即檢查」失敗時出現錯誤。
  - `supported: false` 時設定顯示說明，沒有「立即檢查」與開關。
- [ ] **Step 2: 實作。** 文字：

| 鍵 | zh-TW | en |
| --- | --- | --- |
| `updateRestart` | 重新啟動並更新 | Restart and update |
| `updateRestartHint(v)` | 更新到 {v}。進行中的終端機和聊天會關閉。 | Updates to {v}. Running terminals and chats will close. |
| `autoUpdate` | 自動更新 | Automatic updates |
| `autoUpdateHint` | 在背景下載新版，關閉 Tandra 時安裝。 | Downloads new versions in the background and installs them when you close Tandra. |
| `version` | 版本 | Version |
| `updateCheck` / `updateChecking` | 立即檢查 / 檢查中… | Check now / Checking… |
| `updateNone` | 已是最新版 | Up to date |
| `updateUnsupported` | 這是從原始碼編譯的版本，不會自動更新。 | This version was built from source and does not update itself. |
| 錯誤 `update` | 無法更新 | Could not update |

- [ ] **Step 3:** `npm test` 與 `npm run build` 通過，commit。

### Task 4: 打包與 release 流程

**Files:**
- Create: `.github/workflows/release.yml`、`apps/desktop/src-tauri/tauri.release.conf.json`、`apps/desktop/scripts/bundle-programs.mjs`
- Modify: `apps/desktop/src-tauri/tauri.conf.json`（移除 `version`，改讀 `Cargo.toml`）、`apps/desktop/.gitignore`（`src-tauri/binaries/`）

- [ ] **Step 1: 產生金鑰。** `npm run tauri signer generate -- -w ~/.tauri/tandra.key`，使用隨機密碼，密碼存到 `~/.tauri/tandra.password`。用 stdin 把兩者設成 repo 的 secrets `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。公鑰填入 `tauri.conf.json`。
- [ ] **Step 2: `tauri.release.conf.json`**：`bundle.externalBin` 是 `["binaries/bundled-tandra", "binaries/bundled-tandra-mcp"]`、`createUpdaterArtifacts: true`、`targets: ["nsis", "app", "dmg", "appimage"]`、`macOS.signingIdentity: "-"`。獨立成檔，因為 `externalBin` 的檔案不存在時，一般的 `cargo test` 會編譯失敗。
- [ ] **Step 3: `bundle-programs.mjs [target]`**：以 `cargo build --release --locked --target <target>` 編譯兩個程式，複製成 `binaries/bundled-<name>-<target>[.exe]`。沒給 target 時用 `rustc --print host-tuple`。
- [ ] **Step 4: `release.yml`**：觸發 `push: tags: ['v*']`，`permissions: contents: write`。
  - `check`：標籤不等於 `v` 加上 `cargo metadata` 裡 `tandra-desktop` 的版本時失敗。
  - `test`：以 `workflow_call` 重用 `ci.yml`（在 `ci.yml` 加上這個觸發；`concurrency` 移到不影響被呼叫時的寫法）。
  - `bundle`：需要前兩者；`max-parallel: 1`、`fail-fast: true`；`windows-latest`、`macos-latest` 的 `aarch64-apple-darwin` 與 `x86_64-apple-darwin`、`ubuntu-22.04`。使用 `tauri-apps/tauri-action@2bdb93444bec41549fade7826d20ae1631b599eb # v1.0.1`，`projectPath: apps/desktop`、`tagName: ${{ github.ref_name }}`、`releaseDraft: true`、`generateReleaseNotes: true`、`updaterJsonPreferNsis: true`、`args: --config src-tauri/tauri.release.conf.json --target …`。只有這個步驟拿得到私鑰。
- [ ] **Step 5:** 在本機以 release 設定編譯 NSIS，確認產生 `*-setup.exe` 與 `.sig`；確認沒有 `binaries/` 時 `cargo test -p tandra-desktop` 仍通過。Commit。

### Task 5: 實際更新一次，並改文件

**Files:**
- Modify: `README.md`、`docs/acceptance-phase2.md`

- [ ] **Step 1: 本機端到端測試。** 用另一個名稱 `Tandra Update Test`、另一個 identifier 和獨立的 `TANDRA_DATA_DIR`，編譯 0.1.0 與 0.1.1，更新網址指向 `127.0.0.1`。安裝 0.1.0，確認：
  - 自動下載後出現按鈕；按下後變成 0.1.1 並重新開啟。
  - 不按、直接關閉：安裝 0.1.1，且不會自己重新開啟。
  - 期間保持一個 `tandra-mcp` 執行中：它沒有中斷，`bin` 裡已是新版。
  - 竄改安裝檔一個位元組：拒絕安裝，仍是 0.1.0。
  - 結束後解除安裝測試版，刪除測試資料夾。
- [ ] **Step 2: README。** 安裝改以 release 的安裝檔為主，原始碼編譯移到後面；寫明首次安裝的安全警告、agent 用 `<資料夾>/bin/tandra setup` 登記、原本以 `cargo install` 安裝的人要重新執行一次；新增「自動更新」與「發佈新版」（改版本號、推標籤、等打包全部成功、按發佈）；「Tandra 自己不連網」改為只會連到 GitHub 檢查更新，可以關閉。
- [ ] **Step 3: 驗收表**加上 Step 1 的項目，並標明 macOS 與 Linux 的更新尚未實機測試。
- [ ] **Step 4:** 執行全部測試與 clippy，commit，推送並開 PR。

### 之後由使用者操作

合併 PR → 備份私鑰與密碼 → 切換 repo 為公開 → 推 `v0.1.0` 標籤 → 檢查草稿後發佈。
