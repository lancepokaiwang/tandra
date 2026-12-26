# 對話預設值、派工對話樹與等待提醒 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新對話以自動模式與上次選的模型開始、Tandra 工具不再詢問、派出的對話縮排在派工者底下、agent 在等使用者時一定有標示。

**Architecture:** 預設值由前端記住，後端在送出第一則訊息前依序套用。從屬關係由視窗寫入共用資料庫，前端用純函式組成樹。等待狀態在 `ChatState` 判斷，經現有的 `chats.now` → `merge` 傳到所有畫面。

**Tech Stack:** Rust（rusqlite、serde_json、toml_edit）、Tauri 2、React + TypeScript、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-26-chat-defaults-and-tree-design.md`

## Global Constraints

- 只自動放行 `tandra` 伺服器的工具，且只依工具回報的伺服器名稱判斷。
- 新對話每次都是自動模式；只記住使用者手動選的模型與強度；接續舊對話不變。
- 工具沒有列出的值不套用，也不顯示錯誤。
- 每個對話在列表剛好出現一次。
- 介面文字都要有 `zh-TW` 與 `en`（`i18n.ts`）；狀態不能只靠顏色。
- 程式註解用英文，風格與鄰近程式一致。不新增套件。
- commit 使用 repo 既有的 noreply 身分（`git -c user.name=… -c user.email=…`），不改 git 設定；訊息結尾加 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`。
- 不提交 `docs/ux-review/`，不推送。

## Review Focus

1. 工具還沒回報可選項目，使用者就送出訊息：訊息要等設定套用後才送出，而且不能卡住（Task 1）。
2. 訊息還在等設定時按「停止」：訊息退回輸入框，之後不會自己送出（Task 1）。
3. 名稱相近的伺服器 `tandra2` 或 `mcp__tandra2__x`：照常詢問（Task 2）。
4. 派工的對話被刪除，或紀錄互相指向：子對話仍出現一次（Task 5）。
5. 網址或程式碼裡的 `?`：不算提問（Task 6）。

## 檔案

| 檔案 | 責任 |
| --- | --- |
| `crates/tandra-workspace/src/chat/mod.rs` | 套用預設值、保留第一則訊息、`Dispatched` 事件 |
| `crates/tandra-workspace/src/chat/{claude,codex,acp}.rs` | 設定是否已知、放行 tandra、認出派工結果 |
| `crates/tandra-cli/src/setup.rs` | 允許規則 |
| `crates/tandra-core/src/link.rs`（新） | 派工與對話的紀錄 |
| `apps/desktop/src/tree.ts`（新） | 對話與紀錄組成樹 |
| `apps/desktop/src/question.ts`（新） | 判斷文字提問 |

---

### Task 1: 新對話的預設值

**Files:**
- Modify: `crates/tandra-workspace/src/chat/{mod,claude,codex,acp}.rs`、`crates/tandra-workspace/src/lib.rs`
- Modify: `apps/desktop/src-tauri/src/commands.rs`（`chat_open`）
- Modify: `apps/desktop/src/{api,chats,settings}.ts`、`components/{Chat,ProjectView,Editor}.tsx`
- Test: `chat/tests.rs`、`chats.test.ts`、`App.test.tsx`

**Interfaces（Produces）:**
- Rust：`#[derive(Deserialize)] pub struct Wish { pub kind: Kind, pub value: String }`（`Kind` 加上 `Deserialize`）；`Chats::open(…, helpers, wishes: Vec<Wish>, emit)`；`Translator::settings_known(&self) -> bool`
- TS：`type Defaults = { model?: string; effort?: string }`；`Settings.chatDefaults: Partial<Record<Subscription, Defaults>>`；`openChat(projectId, tool, resume, wishes: { kind: Setting['kind']; value: string }[], onEvents)`；`new Chats(projectId, defaults: (tool: Subscription) => Defaults)`

- [ ] **Step 1: 寫後端的失敗測試**，用 `tests.rs` 現有的 `run(script)` 方式或直接測 `Chat::with`：
  - `wishes_are_applied_before_the_first_message`：Claude，願望依序為 model、effort、mode=auto；寫給工具的行依序是 `set_model`、`apply_flag_settings`、`set_permission_mode`、使用者訊息。
  - `a_wish_that_is_not_offered_is_left_out`：模型沒有 `supportsAutoMode` 時不寫 `set_permission_mode`，沒有 `Problem`，訊息照常送出。
  - `codex_waits_for_its_models_before_it_applies_wishes`：`thread/start` 的回應之後還不送訊息；`model/list` 回應（或錯誤）之後，`turn/start` 帶有 `approvalsReviewer: "auto_review"`。
  - `antigravity_without_settings_still_gets_the_message`：沒有 `configOptions` 時訊息照送。
  - `a_message_that_waits_for_wishes_can_be_stopped`：`interrupt` 產生 `Unsent`，之後的設定事件不再送出訊息。
- [ ] **Step 2:** `cargo test -p tandra-workspace chat` → 新測試 FAIL
- [ ] **Step 3: 實作。** `State` 加上 `wishes: VecDeque<Wish>`、`held: Vec<String>`、`settings: Vec<Setting>`、`asked: bool`。每次翻譯器工作後：
  1. 有 `Settings` 事件就更新 `settings`，並清除 `asked`。
  2. `settings_known()` 且不在等回應時，取出下一個願望。`settings` 裡同類設定有這個選項且現值不同才呼叫 `set`；`Model` 與 `Effort` 設 `asked = true` 等下一個 `Settings`，`Mode` 是最後一個，不等。
  3. 願望用完就依序送出 `held`。

  `send` 在願望未用完時放進 `held`。`settings_known`：Claude 是收到 `get_settings` 的回應或錯誤，Codex 是收到 `model/list` 的回應或錯誤，ACP 是 `session` 已有值。`resume` 有值時忽略願望。
- [ ] **Step 4:** `cargo test -p tandra-workspace` → PASS
- [ ] **Step 5: 寫前端的失敗測試**（`App.test.tsx`，沿用 `newChat`、`sent`）：
  - `a new chat starts in auto mode with what the user chose last`：第一次 `chat_open` 的 `wishes` 是 `[{ kind: 'mode', value: 'auto' }]`；在下拉選單選模型 `m2` 後再開新對話，`wishes` 是 model=`m2`、mode=`auto`。
  - `a mode or a change by the tool is not remembered`：選 `plan`，或收到 `settings` 事件，都不改變下一次的 `wishes`。
  - `an earlier conversation keeps its settings`：接續對話時 `wishes` 是 `[]`。
  - `a dispatch starts in auto mode`：派工的 `chat_open` 帶有 mode=`auto`。
- [ ] **Step 6:** `npx vitest run`（在 `apps/desktop`）→ 新測試 FAIL
- [ ] **Step 7: 實作。** `Chats.open` 在 `resume === null` 時依 model、effort、mode 組成 `wishes`。`Chat.tsx` 的 `onChange` 對 model 與 effort 另呼叫 `onSettings` 儲存。`settings.ts` 的 `read()` 只接受已知工具與字串值。
- [ ] **Step 8:** `npx vitest run && npx tsc --noEmit`、`cargo test -p tandra-desktop` → PASS
- [ ] **Step 9: Commit** `feat: start new chats in auto mode with the model that was chosen last`

### Task 2: 在 Tandra 的對話放行 tandra 工具

**Files:**
- Modify: `chat/{claude,codex,acp}.rs`；Test: `chat/tests.rs`

- [ ] **Step 1: 寫失敗測試**
  - `claude_allows_the_tools_of_tandra`：`can_use_tool` 的 `mcp__tandra__update_task` → 寫出 `behavior: "allow"` 且 `updatedInput` 等於輸入，沒有 `Ask` 事件。`mcp__tandra2__x` 與 `Bash` 仍有 `Ask`。
  - `codex_allows_the_tools_of_tandra`：`mcpServer/elicitation/request`，`serverName: "tandra"`、`_meta.codex_approval_kind: "mcp_tool_call"` → 寫出 `action: "accept"`，沒有 `Ask`。`serverName: "tandra2"`，或 `serverName` 是 `tandra` 但不是工具核准，仍有 `Ask`。
- [ ] **Step 2:** `cargo test -p tandra-workspace chat` → FAIL
- [ ] **Step 3: 實作**，回應格式與現有 `answer` 的「允許」相同。
- [ ] **Step 4: 查 Antigravity。** 用測試專案跑一次 `agy acp`，請它呼叫 tandra 的 `list_tasks`，記下 `session/request_permission` 的原始 JSON。有獨立的伺服器欄位才加入放行與測試 `antigravity_allows_the_tools_of_tandra`（同樣包含 `tandra2`）；否則不改 `acp.rs`，在規格的表格寫明查到的結果。這一步會用到少量額度。
- [ ] **Step 5:** `cargo test -p tandra-workspace` → PASS
- [ ] **Step 6: Commit** `feat: let agents use the tools of Tandra without asking`

### Task 3: setup 寫入允許規則

**Files:**
- Modify: `crates/tandra-cli/src/setup.rs`；Test: `crates/tandra-cli/tests/setup.rs`

- [ ] **Step 1: 寫失敗測試**
  - `setup_allows_the_tools_of_tandra`：三個檔案分別得到 `mcp__tandra__*`、`default_tools_approval_mode = "approve"`、`mcp(tandra/*)`。
  - `rules_of_the_user_stay`：既有的 `allow`、`deny`、`ask` 與順序不變；Codex 已有 `default_tools_approval_mode = "prompt"` 時不改。
  - `rules_are_added_once`：套用後再規劃一次，沒有變更。
  - `a_permission_list_of_another_kind_is_refused`：`permissions.allow` 是字串時回傳 `Malformed`，不寫入任何檔案。
  - 沒有 `~/.gemini/antigravity-cli` 資料夾時，不規劃那個檔案。
- [ ] **Step 2:** `cargo test -p tandra-cli` → FAIL
- [ ] **Step 3: 實作** `edit_rules(text: &str, rule: &str) -> Result<String, String>`，並加入 `plan_setup` 的檔案清單；`edit_toml` 補上核准設定。既有測試中寫死的檔案數量一併更新。
- [ ] **Step 4:** `cargo test -p tandra-cli` → PASS
- [ ] **Step 5: Commit** `feat: let setup allow the tools of Tandra in terminals`

### Task 4: 記錄派工與對話的關係

**Files:**
- Create: `crates/tandra-core/src/link.rs`、`crates/tandra-core/tests/link.rs`
- Modify: `crates/tandra-core/src/{db,lib}.rs`、`chat/{mod,claude,codex,acp}.rs`、`src-tauri/src/{dispatch,main}.rs`、`apps/desktop/src/{api,chats,dispatch}.ts`、`ProjectView.tsx`
- Test: 另加 `chat/tests.rs`、`dispatch.test.ts`、`chats.test.ts`

**Interfaces（Produces）:**
```rust
// attempt 0 is the conversation that dispatched the work.
// dispatch_conversations(dispatch_id, attempt, conversation, PRIMARY KEY (dispatch_id, attempt))
pub struct DispatchLink {
    pub dispatch_id: i64, pub task_id: i64, pub title: String, pub kind: DispatchKind,
    pub agent: Agent, pub conversation: String, pub parent: Option<LinkParent>,
}
pub struct LinkParent { pub agent: Agent, pub conversation: String }
impl Store {
    pub fn link_dispatch(&self, project_id: i64, id: i64, attempt: i64, conversation: &str) -> Result<()>;
    pub fn dispatch_links(&self, project_id: i64) -> Result<Vec<DispatchLink>>;
}
```
- Rust 事件：`ChatEvent::Dispatched { id: i64 }`；TS：`{ type: 'dispatched'; id: number }`
- TS：`linkDispatch(projectId, id, attempt, conversation)`（指令 `dispatch_link`）、`listDispatchLinks(projectId): Promise<DispatchLink[]>`（指令 `dispatch_links`）
- `new Chats(projectId, defaults, onDispatched: (id: number, conversation: string) => void)`

- [ ] **Step 1: 寫 core 的失敗測試**：`a_link_names_task_kind_and_parent`、`each_attempt_keeps_its_conversation`（兩次嘗試得到兩筆）、`a_review_has_the_parent_of_its_work`、`without_a_dispatcher_there_is_no_parent`、`the_first_link_of_an_attempt_stays`（重複寫入不覆蓋、不報錯）、`another_project_cannot_link`（錯誤）、`an_old_database_gets_the_table`。
- [ ] **Step 2:** `cargo test -p tandra-core` → FAIL；實作（`INSERT OR IGNORE`；上層取 `coalesce(work_id, id)` 的 attempt 0，其 agent 是該執行列的 `from_agent`）；再跑 → PASS
- [ ] **Step 3: 寫翻譯器的失敗測試** `a_dispatch_is_told_with_its_id`：Claude 的 `mcp__tandra__dispatch_task` 結果與 Codex 的 `mcpToolCall`（`server: "tandra"`、`tool: "dispatch_task"`）內容為 `{"id":7,…}` 時產生 `Dispatched { id: 7 }`；失敗的呼叫、其他工具與載入的歷史不產生。Antigravity 依 Task 2 Step 4 的結果決定；認不出時派出的對話會放在任務名稱底下。
- [ ] **Step 4:** 實作 → `cargo test -p tandra-workspace` PASS
- [ ] **Step 5: 寫前端的失敗測試**：派工的聊天收到 `ready` 後呼叫一次 `dispatch_link`，`attempt` 等於 `attempts`；`dispatched` 事件呼叫 `dispatch_link`，`attempt` 為 0；`dispatch_link` 失敗時派工照常進行。
- [ ] **Step 6:** 實作 → `npx vitest run && npx tsc --noEmit`、`cargo test -p tandra-desktop` PASS
- [ ] **Step 7: Commit** `feat: remember which conversation dispatched which`

### Task 5: 對話樹

**Files:**
- Create: `apps/desktop/src/tree.ts`、`apps/desktop/src/tree.test.ts`
- Modify: `components/Conversations.tsx`、`i18n.ts`、`styles.css`；Test: `App.test.tsx`

**Interfaces（Produces）:**
```ts
export type Node = { key: string; at: number; children: Node[] } & (
  | { type: 'conversation'; conversation: Conversation; link: DispatchLink | null }
  | { type: 'task'; id: number; title: string }
)
export function buildTree(conversations: Conversation[], links: DispatchLink[]): Node[]
```

- [ ] **Step 1: 寫 `buildTree` 的失敗測試**：沒有紀錄時與現在的順序相同；執行與驗收在派工者底下；多層；上層不在列表時放進任務群組，同一任務共用一個群組；`at` 是自己與所有子項的最大值，並依此由新到舊排序；A→B→A 循環時每個對話剛好出現一次；上層與子項屬於不同工具也能對上。
- [ ] **Step 2:** `npx vitest run src/tree.test.ts` → FAIL；實作 → PASS
- [ ] **Step 3: 寫畫面的失敗測試**：巢狀的 `ul` 裡有子對話，顯示「執行 #21」或「驗收 #20」；收合按鈕有 `aria-expanded`，收合後子對話消失、再按恢復；依工具排序時子對話跟著派工者；讀取紀錄失敗時列表照常平列；刪除派工者後子對話移到任務群組。
- [ ] **Step 4: 實作。** 收合狀態放在 `ProjectView`，切換分頁時保留。縮排每層 14px，最多三層。文字：`執行 / Work`、`驗收 / Review`、`展開 / Expand`、`收合 / Collapse`。
- [ ] **Step 5:** `npx vitest run && npx tsc --noEmit` → PASS
- [ ] **Step 6: Commit** `feat: show dispatched conversations below the one that dispatched them`

### Task 6: 等你回答的提醒

**Files:**
- Create: `apps/desktop/src/question.ts`、`apps/desktop/src/question.test.ts`
- Modify: `chats.ts`、`dispatch.ts`、`components/{Conversations,Editor}.tsx`、`styles.css`
- Test: `chats.test.ts`、`dispatch.test.ts`、`App.test.tsx`

**Interfaces（Produces）:**
- `asksInText(markdown: string): boolean`
- `ChatState.asking: boolean`（文字提問）、`ChatState.stuck: boolean`（派工沒有結果）；`Chats.setStuck(key: string, stuck: boolean)`；`needsUser(state: ChatState): boolean`

- [ ] **Step 1: 寫 `asksInText` 的失敗測試**

```ts
test.each([
  ['要用 A 還是 B？', true],
  ['Done.\n\nShould I push it?', true],
  ['要刪掉嗎？請告訴我。', true],
  ['1. 用 A？\n2. 用 B？', true],
  ['為什麼會壞？因為少了檢查。\n\n已經修好。', false],
  ['見 https://a.b/?q=1', false],
  ['用 `a ? b : c` 改寫了。', false],
  ['結果：\n\n```ts\na ? b : c\n```', false],
  ['', false],
])('%s', (text, asks) => expect(asksInText(text)).toBe(asks))
```

- [ ] **Step 2:** `npx vitest run src/question.test.ts` → FAIL；實作（先移除程式碼區塊、行內程式碼與網址，再看最後一個非空段落）→ PASS
- [ ] **Step 3: 寫狀態的失敗測試**：忙碌中的回合以提問結束時 `asking` 為真；有錯誤、被停止或只是載入歷史時為假；`send`、`working`、`closed` 都會清除 `asking` 與 `stuck`；派工回報 `rested` 而回應是 `waiting` 時 `stuck` 為真，`finished` 時為假。
- [ ] **Step 4: 寫畫面的失敗測試**：agent 以「要用 A 還是 B？」結束後，對話列表、分頁、專案列表與總覽都有「等你回覆」，回覆後都消失；背景分頁也有標示；收合的群組在子對話等待時有「等你回覆」。
- [ ] **Step 5: 實作。** `chats.now` 以 `needsUser(state)`（`asks`、`offer`、`asking`、`stuck` 任一）決定 `waiting`。分頁加上現有的等待顏色與 `agentStates.waiting` 文字。
- [ ] **Step 6:** `npx vitest run && npx tsc --noEmit` → PASS
- [ ] **Step 7: Commit** `feat: mark every chat that waits for an answer`

### Task 7: 文件與整體檢查

**Files:**
- Modify: `README.md`、`docs/superpowers/specs/2026-12-25-auto-dispatch-design.md`（權限模式那一句改為連到新規格）
- Create: `docs/acceptance-chat-tree.md`

- [ ] **Step 1:** README 補上：新對話的預設值、對話樹、何時顯示「等你回覆」、更新後要重新執行 `tandra setup`。
- [ ] **Step 2:** 寫實機驗收清單：三個工具各開一次新對話並確認模式、各呼叫一次 tandra 工具、一次含驗收的派工、一次文字提問。註明會消耗額度。
- [ ] **Step 3:** 全部跑過：`cargo test --locked`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test -p tandra-desktop --locked`、`cargo clippy -p tandra-desktop --all-targets --locked -- -D warnings`，以及 `apps/desktop` 的 `npm test`、`npm run build` → 全部通過
- [ ] **Step 4:** 啟動除錯版，用隔離的 `TANDRA_DATA_DIR` 檢查寬窄視窗與深淺主題下的對話樹。
- [ ] **Step 5: Commit** `docs: chat defaults, the conversation tree and waiting marks`
