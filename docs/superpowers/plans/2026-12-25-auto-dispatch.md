# 自動派工 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** agent 能以 MCP 把任務派給另一個 agent，由桌面 app 排隊、啟動、恢復並安排驗收。

**Architecture:** 派工的規則與狀態轉換全部在 `tandra-core`，以 SQLite 交易保證不重複。桌面後端提供指令，並用一個執行緒更新時間戳記與找出中斷的工作。前端定期認領派工，在既有的聊天中執行，再把聊天狀態回報給後端。

**Tech Stack:** Rust、rusqlite、rmcp、Tauri 2、React、TypeScript、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-25-auto-dispatch-design.md`

## Global Constraints

- 在分支 `feat/auto-dispatch` 的 worktree 工作。不推送、不發布、不碰 #13，也不改 `ux-dispatch` worktree。
- 不新增相依套件。
- 開關預設關閉。`create_task`、`add_handoff`、`update_task` 不建立派工。
- 開關、允許、取消、重試、直接通過不得出現在 MCP 或 CLI。
- 不變更也不代答權限詢問。
- 時間戳記每 10 秒更新，超過 60 秒視為中斷；每個專案最多 20 筆未結束的派工。
- 程式註解與 commit 訊息用英文，沿用現有風格；介面文字同時提供 zh-TW 與 en。
- commit 使用 repo 既有作者身分，以 `git -c user.name=… -c user.email=…` 單次指定，不寫入設定。
- 不執行會消耗額度的真實 agent 測試，除非使用者同意。

**驗證指令**：下文的「完整驗證」是指以下兩組，同時執行：

- Rust：`cargo test --locked && cargo clippy --all-targets --locked -- -D warnings`
- 前端（在 `apps/desktop`）：`npm test` 與 `npm run build` 同時執行。兩者通過後，才跑 `cargo test -p tandra-desktop --locked` 與對應的 clippy，因為它會包進建好的頁面。

預期：全部 exit 0。

## Review Focus

1. 兩個 app 視窗同時認領：只有一個成功（Task 2）。
2. 電腦睡眠後醒來，舊執行者才回報完成：不得覆蓋「中斷」或新的執行（Task 2）。
3. 使用者在執行中關閉聊天分頁：派工要變成失敗，不可永遠占住該 agent（Task 6）。
4. 專案資料夾已不存在：標為失敗，不可停在執行中（Task 6）。
5. 舊版資料庫或舊版 `tandra-mcp` 同時使用：原有功能照常運作（Task 1）。

## 檔案

| 檔案 | 責任 |
| --- | --- |
| `crates/tandra-core/src/dispatch.rs`（新） | 派工型別、規則、狀態轉換 |
| `crates/tandra-core/tests/dispatch.rs`（新） | 上述規則的測試 |
| `crates/tandra-core/src/{db,project,record,task,lib}.rs` | 資料表、開關、`latest_dispatch`、共用巨集 |
| `crates/tandra-mcp/src/tools.rs` | 兩個工具 |
| `apps/desktop/src-tauri/src/dispatch.rs`（新） | Tauri 指令與時間戳記執行緒 |
| `apps/desktop/src/dispatch.ts`（新） | 認領迴圈、聊天狀態轉成進度 |
| `apps/desktop/src/components/Dispatch.tsx`（新） | 狀態、按鈕與開關 |

---

### Task 1: 建立與授權派工

**Files:**
- Create: `crates/tandra-core/src/dispatch.rs`、`crates/tandra-core/tests/dispatch.rs`
- Modify: `crates/tandra-core/src/{db,project,record,task,lib}.rs`

**Interfaces — Produces:**

```rust
// text_enum! 改為 crate 內共用
DispatchStatus: Pending, Queued, Running, Waiting, Finished, Failed, Interrupted, Cancelled // snake_case 文字
DispatchKind: Work, Review
pub struct NewDispatch { pub task_id: i64, pub from: Agent, pub to: Agent, pub depends_on: Vec<i64> }
pub struct Dispatch {
    pub id: i64, pub project_id: i64, pub task_id: i64, pub kind: DispatchKind,
    pub work_id: Option<i64>,      // 驗收列指向執行列
    pub from: Agent, pub to: Agent, pub status: DispatchStatus,
    pub reason: Option<String>, pub attempts: i64, pub accepted: Option<bool>,
    pub depends_on: Vec<i64>, pub created_at: String, pub updated_at: String,
}
impl Store {
    pub fn dispatch_task(&self, project_id: i64, new: NewDispatch) -> Result<Dispatch>;
    pub fn set_auto_dispatch(&self, project_id: i64, on: bool) -> Result<()>;
    pub fn allow_dispatch(&self, project_id: i64, id: i64) -> Result<Dispatch>;
    pub fn cancel_dispatch(&self, project_id: i64, id: i64) -> Result<Dispatch>;
}
Project.auto_dispatch: bool
TaskWithHandoff.latest_dispatch: Option<Dispatch>   // 最近的執行列；有驗收列時為驗收列
```

**資料表**：`dispatches` 含上述欄位，另有 `runner TEXT`、`seen_at TEXT`；`dispatch_dependencies(dispatch_id, task_id)`。`projects` 以 `add_column` 加入 `auto_dispatch INTEGER NOT NULL DEFAULT 0`。唯一性由此索引保證：

```sql
CREATE UNIQUE INDEX IF NOT EXISTS dispatches_active ON dispatches(task_id)
WHERE status IN ('pending', 'queued', 'running', 'waiting');
```

- [ ] **Step 1: 寫失敗的測試**

| 測試 | 斷言 |
| --- | --- |
| `needs_permission_by_default` | 新專案派工為 `Pending`；`allow_dispatch` 後為 `Queued` |
| `the_switch_allows_only_later_ones` | 關閉時建立 A，打開後建立 B：A 為 `Pending`、B 為 `Queued`；再關閉後 B 為 `Pending` |
| `other_writes_never_dispatch` | 打開開關後呼叫 `create_task`、`add_handoff(to)`、`update_task`，`latest_dispatch` 皆為 `None` |
| `one_active_dispatch_per_task` | 第二次回傳 `Error::Invalid`；取消第一筆後可再派 |
| `only_todo_tasks` | 對 `in_progress`、`waiting`、`done` 各回傳 `Error::Invalid` |
| `dependencies_are_checked` | 其他專案的任務為 `NotFound`；依賴自己，以及 A→B→A，皆為 `Invalid` |
| `at_most_twenty` | 第 21 筆為 `Invalid` |
| `cancel_only_before_or_after_a_run` | `Pending`、`Queued` 可取消；已 `Cancelled` 再取消為 `Invalid` |
| `opens_a_database_without_dispatches` | 用 27976ca 的 schema 建立含任務的資料庫，`Store::open` 後任務不變、`auto_dispatch` 為 false；以舊版 INSERT 欄位新增專案仍成功 |

- [ ] **Step 2: 確認失敗**：`cargo test -p tandra-core --test dispatch`，預期因缺少型別而無法編譯。
- [ ] **Step 3: 實作上述介面。** 循環檢查以遞迴 CTE 走訪未取消派工的依賴。所有寫入都用 `write_tx`。錯誤訊息用英文並說明怎麼做，例如 `task 7 is in_progress; call add_handoff first, which sets it to todo`。
- [ ] **Step 4: 確認通過**：`cargo test -p tandra-core`，預期全部通過。
- [ ] **Step 5: Commit**：`feat: record dispatches and who may start them`

### Task 2: 認領、進度、驗收與恢復

**Files:** Modify `crates/tandra-core/src/{dispatch,lib}.rs`、`crates/tandra-core/tests/dispatch.rs`

**Interfaces — Consumes:** Task 1。**Produces:**

```rust
pub struct Claimed { #[serde(flatten)] pub dispatch: Dispatch, pub title: String }
pub enum Progress { Working, Asking, Rested, Failed { reason: String } } // serde tag = "state", snake_case
pub struct Review { pub dispatch_id: i64, pub from: Agent, pub accept: bool, pub note: String }
impl Store {
    pub fn claim_dispatch(&self, runner: &str) -> Result<Option<Claimed>>;
    /// None：這個執行者已不再擁有這筆派工。
    pub fn report_dispatch(&self, id: i64, runner: &str, progress: Progress) -> Result<Option<Dispatch>>;
    pub fn review_dispatch(&self, project_id: i64, review: Review) -> Result<Dispatch>;
    pub fn accept_dispatch(&self, project_id: i64, work_id: i64) -> Result<Dispatch>;
    pub fn retry_dispatch(&self, project_id: i64, id: i64) -> Result<Dispatch>;
    pub fn beat(&self, runner: &str) -> Result<()>;
    pub fn interrupt_stale(&self, seconds: i64) -> Result<usize>;
    pub fn interrupt_runner(&self, runner: &str) -> Result<usize>;
}
```

- [ ] **Step 1: 寫失敗的測試**

| 測試 | 斷言 |
| --- | --- |
| `one_at_a_time_for_each_agent` | 兩筆給 codex（不同專案）、一筆給 claude-code：認領得到第一筆 codex 與 claude，第三次為 `None` |
| `two_windows_never_claim_the_same` | 兩個 `Store` 在兩個執行緒同時認領唯一一筆：恰好一個 `Some` |
| `a_blocked_one_does_not_hold_up_the_rest` | 第一筆依賴未完成，同 agent 的第二筆仍可認領 |
| `waits_until_the_dependency_is_accepted` | 依賴任務 `done` 但未驗收時為 `None`；驗收通過後可認領；未曾派工的依賴只需 `done` |
| `leaves_tasks_alone_that_somebody_has_begun` | 排隊後改成 `in_progress`：認領為 `None`，派工仍為 `Queued`；改成 `done`：變為 `Cancelled` |
| `rested_decides_by_the_task` | `Rested` 時任務未完成為 `Waiting`，之後 `Working` 回到 `Running`；任務 `done` 後 `Rested` 為 `Finished` |
| `finishing_asks_the_dispatcher_once` | 完成後恰有一筆 `Review`、`to` 為原派工者、`Queued`；重複回報不增加 |
| `review_accepts_or_returns` | 錯誤的 `from`、未執行中的驗收、退回卻無 `note` 皆為 `Invalid`；退回後任務為 `todo`、指派給原執行者，最新交接含 `note`，且沒有新的執行列 |
| `the_user_can_accept` | 驗收 `Failed` 或 `Queued` 時可直接通過，未啟動的驗收變為 `Cancelled` |
| `retry_starts_again` | `Failed`、`Interrupted` 重試後為 `Queued`、執行列的任務回到 `todo`，再次認領後 `attempts` 為 2；其他狀態為 `Invalid` |
| `a_lost_runner_cannot_report` | `interrupt_stale(-1)` 後，舊執行者回報為 `None`，狀態仍為 `Interrupted`；由另一個執行者重新認領後亦同 |
| `only_own_runs_are_interrupted` | `interrupt_runner("a")` 不影響 `b`；`beat("b")` 後 `interrupt_stale(60)` 為 0 |

- [ ] **Step 2: 確認失敗**：`cargo test -p tandra-core --test dispatch`
- [ ] **Step 3: 實作。** `attempts` 建立時為 0，每次認領加一。UPDATE 一律帶 `runner = ? AND status IN ('running','waiting')`。
- [ ] **Step 4: 確認通過**：`cargo test -p tandra-core && cargo clippy -p tandra-core --all-targets -- -D warnings`
- [ ] **Step 5: Commit**：`feat: claim, review and recover dispatches`

### Task 3: MCP 工具

**Files:** Modify `crates/tandra-mcp/src/tools.rs`、`crates/tandra-mcp/tests/stdio.rs`

**Interfaces — Consumes:** `dispatch_task`、`review_dispatch`。**Produces:** 同名 MCP 工具，參數見設計文件。

- [ ] **Step 1: 寫失敗的測試**
  - `lists_six_tools` 改為 `lists_eight_tools`，並確認沒有名稱含 `allow`、`retry`、`cancel`、`accept` 的工具。
  - `dispatch_waits_for_the_user`：回傳 `status` 為 `pending`，`list_tasks` 的 `latest_dispatch.id` 相同。
  - `dispatch_errors_are_tool_errors`：重複派工、未知依賴，以及對未執行的驗收呼叫 `review_dispatch`，都得到工具錯誤，之後 server 仍可回應。
- [ ] **Step 2: 確認失敗**：`cargo test -p tandra-mcp`
- [ ] **Step 3: 實作。** `dispatch_task` 的說明必須包含：只在使用者或任務要求派工時使用；Tandra 桌面 app 開著才會啟動，可能要等使用者允許；不要等待結果；不同 agent 在同一資料夾並行，會改到相同檔案的任務要用 `depends_on`；驗收會在新對話進行，所以要把驗收條件寫進任務描述。
- [ ] **Step 4: 確認通過**：`cargo test -p tandra-mcp`
- [ ] **Step 5: Commit**：`feat: let agents dispatch and review tasks`

### Task 4: 桌面後端

**Files:**
- Create: `apps/desktop/src-tauri/src/dispatch.rs`
- Modify: `apps/desktop/src-tauri/src/{main,commands}.rs`、`apps/desktop/src/api.ts`

**Interfaces — Produces**（Tauri 指令與對應的 `api.ts` 函式）：

| 指令 | 前端函式 |
| --- | --- |
| `dispatch_claim` | `claimDispatch(): Promise<Claimed \| null>` |
| `dispatch_report` | `reportDispatch(id: number, progress: Progress): Promise<Dispatch \| null>` |
| `dispatch_allow`、`dispatch_cancel`、`dispatch_retry`、`dispatch_accept` | `allowDispatch`、`cancelDispatch`、`retryDispatch`、`acceptDispatch`，皆為 `(projectId: number, id: number) => Promise<Dispatch>` |
| `set_auto_dispatch` | `setAutoDispatch(projectId: number, on: boolean): Promise<void>` |

`api.ts` 另輸出 `Dispatch`、`Claimed`、`Progress` 型別；`Project` 加 `auto_dispatch: boolean`，`Task` 加 `latest_dispatch: Dispatch | null`。

- [ ] **Step 1: 寫失敗的測試**（`dispatch.rs` 內）：`reload_interrupts_own_runs`：以暫存資料庫建立 `App`、認領一筆、呼叫 `close_all`，狀態為 `Interrupted`；`runner_names_differ`：兩個 `App` 的代號不同。
- [ ] **Step 2: 確認失敗**：先在 `apps/desktop` 執行 `npm ci`、`npm run build`，再執行 `cargo test -p tandra-desktop --locked`。
- [ ] **Step 3: 實作。** 代號為程序編號加上啟動時間與程序內計數。`close_all` 除了既有工作，也呼叫 `interrupt_runner`。`main.rs` 的 `setup` 啟動執行緒，每 10 秒依序執行 `beat`、`interrupt_stale(60)`；順序不可對調，否則睡眠醒來會中斷自己的工作。資料庫錯誤只略過該次。
- [ ] **Step 4: 確認通過**：同 Step 2 的 cargo 指令，外加對應的 clippy。
- [ ] **Step 5: Commit**：`feat: desktop commands for dispatches`

### Task 5: 派工畫面

**Files:**
- Create: `apps/desktop/src/components/Dispatch.tsx`
- Modify: `apps/desktop/src/components/{Tasks,ProjectView,Editor}.tsx`、`apps/desktop/src/{App.tsx,i18n.ts,styles.css,App.test.tsx}`

**Interfaces — Consumes:** Task 4 的 API。**Produces:**

```ts
DispatchView(props: { task: Task; tasks: Task[]; onAct: (act: DispatchAct) => void })
type DispatchAct = 'allow' | 'cancel' | 'stop' | 'retry' | 'accept' | 'open'
AutoDispatchSwitch(props: { project: Project; onChange: (on: boolean) => void })
```

按鈕依狀態顯示：`pending` 允許、取消；`queued` 取消；`running`、`waiting` 停止、開啟對話；`failed`、`interrupted` 重試、取消；執行列已完成但未驗收時，另有「通過」。

- [ ] **Step 1: 寫失敗的測試**
  - 每個狀態只出現上列按鈕，並顯示原因與未完成的依賴名稱。
  - 按「允許」恰好呼叫一次 `dispatch_allow`；連點兩下仍為一次。
  - 開關預設未勾選，切換時送出 `{ projectId, on: true }`，並以 `aria-describedby` 連到說明。
  - `queued` 時手動交接：先 `dispatch_cancel` 才 `chat_open`；取消被拒時不呼叫 `chat_open`，並顯示錯誤。
  - `running` 時交接按鈕停用，並有可讀的原因。
  - 英文介面顯示英文；`i18n.test.ts` 通過。
- [ ] **Step 2: 確認失敗**：`npx vitest run src/App.test.tsx`
- [ ] **Step 3: 實作。** 操作後重新載入任務。聊天的「交接…」在該任務有執行中的派工時同樣不得另外啟動。
- [ ] **Step 4: 確認通過**：`npm test` 與 `npx tsc --noEmit` 同時執行。
- [ ] **Step 5: Commit**：`feat: show and control dispatches`

### Task 6: 調度與執行

**Files:**
- Create: `apps/desktop/src/dispatch.ts`、`apps/desktop/src/dispatch.test.ts`
- Modify: `apps/desktop/src/{App.tsx,agents.ts,panes.ts,panes.test.ts,App.test.tsx}`、`apps/desktop/src/components/ProjectView.tsx`

**Interfaces — Consumes:** Task 4 的 API、`Chats`、`takeOver`。**Produces:**

```ts
progressOf(state: ChatState | undefined): Progress
useDispatches(projects: Project[] | undefined): Claimed[]      // App 使用，每 5 秒認領，直到得到 null
openBehind(panes: Panes, item: Shown): Panes                   // 加分頁，不改變目前分頁與焦點
askReview(run: Claimed, language: string): string
ProjectView props 新增 runs: Claimed[]
```

`progressOf`：`undefined` 為 `failed: closed`；`closed` 或 `error` 為 `failed` 加錯誤文字；`stopped` 為 `failed: stopped`；有 `asks` 為 `asking`；`isWorking` 為 `working`；其餘為 `rested`。依此順序判斷。

`askReview` 的內容：說明這是驗收而不是繼續實作；讀取任務描述與最新交接；檢查實際檔案與測試，不只相信交接文字；不要修改檔案；最後以派工編號呼叫 `review_dispatch`，退回時在 `note` 寫明要改什麼。任務名稱沿用 `takeOver` 的 JSON 跳脫。

- [ ] **Step 1: 寫失敗的測試**
  - `progressOf` 的每個分支，包含 helper 仍在執行時為 `working`。
  - `openBehind` 不改變目前分頁；沒有任何分頁時則顯示它。
  - 認領一筆後恰好一次 `chat_open` 與一次 `chat_send`，即使重新渲染；未開過的專案也會執行；選取的專案不變。
  - 驗收派工送出含 `review_dispatch` 與派工編號的指示；`attempts` 大於 1 時，指示提醒檢查前次留下的變更。
  - 詢問權限時回報 `asking`，且沒有呼叫 `chat_answer`；回答後回報 `working`。
  - 關閉聊天分頁後回報 `failed`；`chat_open` 被拒亦同；兩者只回報一次。
  - 專案資料夾不存在或專案不在清單：回報 `failed`，不呼叫 `chat_open`。
  - 後端回傳 `null` 後，不再為該次執行回報。
  - 按「停止」會呼叫 `chat_interrupt`，並回報 `failed: stopped`。
- [ ] **Step 2: 確認失敗**：`npx vitest run src/dispatch.test.ts src/panes.test.ts src/App.test.tsx`
- [ ] **Step 3: 實作。** `App` 認領後把專案加入 `visited`，不改 `selected`。每次執行以 `id:attempts` 識別並只啟動一次。進度在狀態改變時回報，並每 5 秒重送，因為任務可能在回合結束後才變成 `done`。
- [ ] **Step 4: 確認通過**：`npm test` 與 `npx tsc --noEmit` 同時執行。
- [ ] **Step 5: Commit**：`feat: run dispatched tasks in chats`

### Task 7: 說明文件與整體驗證

**Files:** Modify `README.md`；Create `docs/acceptance-dispatch.md`

- [ ] **Step 1: README** 新增「自動派工」：打開開關、請 agent 派工的範例句、各狀態與按鈕、設計文件的「已知限制」，以及更新時需重新安裝 `tandra-mcp` 並重啟 agent。
- [ ] **Step 2: 驗收清單** 沿用 `acceptance-phase2.md` 的格式，結果欄先填「待測」。項目：兩個 agent 並行；同一 agent 排隊；依賴；權限詢問；停止與重試；執行中關閉 app 再開啟；驗收通過與退回；關閉開關；未安裝的 agent。
- [ ] **Step 3: 執行完整驗證**，記下實際結果。
- [ ] **Step 4: 用 mock IPC 在瀏覽器檢視畫面**：1280×820 與 800×500，中英文各一次。
- [ ] **Step 5: Commit**：`docs: automatic dispatch`
- [ ] **Step 6: 整個分支的程式碼審查**，修正後重跑完整驗證。
- [ ] **Step 7:** 以 `add_handoff` 寫下結果、未測項目與合併順序（先 `worktree-ux-dispatch`，再本分支）。實機驗收通過前，任務不設為 `done`。
