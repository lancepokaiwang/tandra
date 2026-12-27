# 斜線選單、目標與持續模式 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 聊天視窗打 `/` 可以選用各家的指令與 skill，並能使用 `/goal` 與 Codex 的持續模式。

**Architecture:** 三個 translator 把各家的清單、目標與休息狀態轉成共用的 `ChatEvent`，前端只認得這些事件。Codex 的斜線指令在 `codex.rs` 轉成 app-server 的方法；Claude Code 與 Antigravity 照原文送出。持續模式是思考強度 `persistent`，由前端以獨立按鈕呈現，不寫入記憶。

**Tech Stack:** Rust（serde_json）、Tauri 2、React + TypeScript、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-27-chat-commands-design.md`

## Global Constraints

- 不自動放寬權限，權限詢問維持現狀。
- 只有使用者自己送出的訊息會轉換斜線指令；交接與派工的文字不會。
- `persistent` 不寫入上次的選擇，新對話與派工不沿用，已記住的也忽略。
- 工具沒有回報清單時，聊天照常可用。
- 介面文字都要有 `zh-TW` 與 `en`（`i18n.ts`）；狀態不能只靠顏色。
- 程式註解用英文，風格與鄰近程式一致。不新增套件。
- commit 使用 repo 既有的 noreply 身分（`git -c user.name=… -c user.email=…`），不改 git 設定；訊息結尾加 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`。不提交 `docs/ux-review/` 與 `todo.md`，不推送。

## Review Focus

1. 訊息以路徑開頭（`/usr/bin 是什麼`）：不是已知指令，照原樣送出（Task 3、5）。
2. 休息剛結束時插話，那一輪已經不在：訊息改開新的一輪，不會遺失（Task 4）。
3. 用注音等輸入法選字時按 Enter：不選取指令也不送出（Task 5）。
4. 持續模式開著時改選不支援的模型：自動關閉，不送出該模型不接受的強度（Task 4、6）。
5. `/goal` 附帶檔案：檔案清單要跟著目標一起送出（Task 3）。

## 檔案

| 檔案 | 責任 |
| --- | --- |
| `crates/tandra-workspace/src/chat/mod.rs` | 共用事件、`Translator` 的新方法、`Chats` 的入口 |
| `crates/tandra-workspace/src/chat/{claude,codex,acp}.rs` | 各家的清單、轉換、目標與休息 |
| `crates/tandra-workspace/src/chat/wishes.rs` | 轉送新方法，保留訊息是否由使用者輸入 |
| `apps/desktop/src-tauri/src/commands.rs`、`apps/desktop/src/api.ts` | 視窗與後端之間的呼叫 |
| `apps/desktop/src/slash.ts`（新） | 找出正在輸入的指令、排序、篩選（純函式） |
| `apps/desktop/src/chats.ts` | 指令、目標、休息的狀態，插話與持續模式 |
| `apps/desktop/src/components/SlashMenu.tsx`（新） | 選單畫面 |
| `apps/desktop/src/components/GoalBar.tsx`（新） | 目標列與持續模式的狀態列 |

---

### Task 1: 確認尚未驗證的協定行為

用臨時資料夾與最省的模型各跑一次，會用到少量三家的用量。探測程式放在暫存資料夾，不提交。每次執行在 60 秒內結束，三家同時跑。

**Files:**
- Modify: `docs/superpowers/specs/2026-12-27-chat-commands-design.md`（「實測結果」）

- [ ] **Step 1: Codex。** 不帶 `experimentalApi`，記錄事件順序：(a) `thread/goal/set` 帶 `objective: "Reply with the word done"` 後是否自己出現 `turn/started`；(b) `thread/compact/start` 是否有 `turn/started` 與 `turn/completed`；(c) `review/start` 帶 `{"type":"custom","instructions":"Reply with the word ok"}`；(d) `turn/start` 帶 `collaborationMode` 是否被拒絕。
- [ ] **Step 2: Claude Code 與 Antigravity。** 送出 `/goal Reply with the word done` 與 `/compact`，記錄是否正常結束（`result`／`stopReason`），以及有沒有目標狀態的事件。
- [ ] **Step 3: 把結果寫進 spec，取代「尚未驗證」那一段。** 判斷規則：(a) 不會自己開始時，Task 3 在設定成功後用 `turn/start` 送出目標文字；(d) 被拒絕時，Codex 不列出 `/plan`；沒有目標事件的那一家不顯示目標列。`/goal` 在某一家無法執行時，從該家的清單移除並告訴使用者。
- [ ] **Step 4: Commit** — `docs: record how the tools run goals`

### Task 2: 三家的指令清單

**Files:**
- Modify: `mod.rs`、`claude.rs`、`codex.rs`、`acp.rs`
- Test: `crates/tandra-workspace/src/chat/tests.rs`

**Interfaces:**
- Produces:

```rust
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Command { pub name: String, pub description: Option<String>, pub hint: Option<String>, pub skill: bool }
// ChatEvent
Commands { commands: Vec<Command> },   // all of them, replaces the earlier list
```

- [ ] **Step 1: 寫失敗的測試**
  - `claude_lists_its_commands`：`initialize` 回應的 `commands` 為 `compact`（`builtin: true`、`argumentHint: "<x>"`）、`clear`、`pdf:pdf`（空的 `argumentHint`）。預期依序為 `plan`（補上的）、`compact`（`hint: Some("<x>")`、`skill: false`）、`pdf:pdf`（`hint: None`、`skill: true`），沒有 `clear`。
  - `codex_lists_its_commands_and_skills`：THREAD 回應後寫出 `{"id":"skills","method":"skills/list","params":{"cwds":[root]}}`；回應含一個 `enabled: true` 與一個 `enabled: false` 的 skill。預期清單為內建的 `goal`、`compact`、`review`（Task 1 允許時加 `plan`）加上啟用的 skill；模型清單有 `persistent` 時多一個 `persistent`。
  - `codex_reads_its_skills_again`：收到 `skills/changed` 後再次寫出 `skills/list`。
  - `antigravity_lists_its_commands`：`available_commands_update` 在 `session/new` 回應之前或之後到達，都會產生一次 `Commands`。
  - `a_tool_without_commands_goes_on`：`skills/list` 回傳錯誤時，只有內建指令，沒有 `Problem` 或 `Idle`。
- [ ] **Step 2:** `cargo test -p tandra-workspace --locked lists_its` → FAIL
- [ ] **Step 3: 實作。** Claude 的 `skill` 是 `builtin != true`。Codex 把 skill 的 `name → path` 留在 `skills: HashMap<String, String>`，說明優先用 `shortDescription`。內建指令的 `description` 為 `None`，由前端翻譯。
- [ ] **Step 4:** `cargo test -p tandra-workspace --locked` → PASS
- [ ] **Step 5: Commit** — `feat: list the commands of each tool`

### Task 3: 送出斜線指令與目標

**Files:**
- Modify: `mod.rs`、`wishes.rs`、`claude.rs`、`codex.rs`、`commands.rs`、`api.ts`
- Test: `tests.rs`

**Interfaces:**
- Consumes: `Codex::skills`（Task 2）
- Produces:

```rust
pub struct Goal { pub objective: String, pub status: GoalStatus, pub seconds: u64 }
pub enum GoalStatus { Active, Paused, Blocked, UsageLimited, BudgetLimited, Complete }  // snake_case
pub enum GoalAction { Pause, Resume, Clear }                                            // snake_case
// ChatEvent
Goal { goal: Option<Goal> },
// Translator, both with a default body
fn send_typed(&mut self, text: &str, out: &mut Out) { self.send(text, out) }
fn goal(&mut self, _action: GoalAction, _out: &mut Out) {}
// Chats
pub fn send(&self, id: u32, text: &str, typed: bool) -> Result<()>
pub fn goal(&self, id: u32, action: GoalAction) -> Result<()>
```

```ts
send(text: string, typed: boolean): Promise<void>
goal(action: 'pause' | 'resume' | 'clear'): Promise<void>
```

- [ ] **Step 1: 寫失敗的測試**
  - `codex_translates_what_the_user_types`，逐項比對寫出的方法與參數：`/compact` → `thread/compact/start`；`/review` → `review/start`、`{"type":"uncommittedChanges"}`；`/review focus on x` → `{"type":"custom","instructions":"focus on x"}`；`/pdf make it` → `turn/start`，`input` 含原文字與 `{"type":"skill","name":"pdf","path":…}`。
  - `codex_starts_a_goal`：目前模型沒有 `persistent` 時，`/goal fix it` → `thread/goal/set`、`objective: "fix it"`；有 `persistent` 時 → `turn/start`、`effort: "persistent"`、文字 `fix it`，並發出 `Settings`，其中強度為 `persistent`。
  - `a_goal_keeps_its_files`：`"/goal fix it\n\nAttached files:\n- C:/a.png"` 的目標包含檔案清單。
  - `persistent_needs_a_model_that_has_it`：`/persistent x` 在不支援的模型上只產生 `Unsent` 與 `Problem`，不寫出任何東西。
  - `what_is_no_command_is_a_message`：`/usr/bin 是什麼`、`/`、`/unknown x` 都以原文 `turn/start`。
  - `only_what_the_user_types_is_a_command`：`send("/compact")` 以原文 `turn/start`。
  - `a_command_waits_for_the_settings`：透過 `Wishing` 在設定套用前 `send_typed("/compact")`，套用後才寫出 `thread/compact/start`。
  - `codex_tells_of_its_goal`：`thread/goal/updated`（`status: "usageLimited"`、`timeUsedSeconds: 90`）→ `Goal`；`thread/goal/cleared` → `Goal { goal: None }`；其他 thread 的不算。
  - `a_goal_of_an_earlier_conversation_is_asked_for`：帶 `resume` 時寫出 `thread/goal/get`，回應轉成 `Goal`。
  - `the_goal_can_be_paused`：`Pause`／`Resume` → `thread/goal/set` 帶 `status: "paused"`／`"active"`；`Clear` → `thread/goal/clear`。錯誤只產生 `Problem`，不產生 `Idle`。
  - `claude_plans_first`：`/plan x` → 先寫 `set_permission_mode: plan`，再送出文字 `x`。
- [ ] **Step 2:** `cargo test -p tandra-workspace --locked` → 新測試 FAIL
- [ ] **Step 3: 實作。** 名稱是 `/` 後到第一個空白為止，須與清單上的名稱完全相同。控制用的請求使用文字 id（`"goal"`、`"skills"`），因為數字 id 的錯誤會結束這一輪。`Wishing::held` 改為 `Vec<(String, bool)>`。`chat_send` 增加 `typed`，新增 `chat_goal` 並在 `main.rs` 註冊。
- [ ] **Step 4:** `cargo test -p tandra-workspace --locked` 與 `cargo test -p tandra-desktop --locked` 同時執行 → PASS
- [ ] **Step 5: Commit** — `feat: run the commands of Codex from the chat`

### Task 4: 休息與插話

**Files:**
- Modify: `mod.rs`、`wishes.rs`、`codex.rs`、`commands.rs`、`api.ts`
- Test: `tests.rs`

**Interfaces:**
- Produces:

```rust
// ChatEvent. `until` is in milliseconds since 1970.
Resting { until: Option<i64> },
Awake,
// Translator, with a default body
fn steer(&mut self, text: &str, out: &mut Out) { self.send(text, out) }
// Chats
pub fn steer(&self, id: u32, text: &str) -> Result<()>
```

```ts
steer(text: string): Promise<void>
```

- [ ] **Step 1: 寫失敗的測試**
  - `codex_says_when_it_rests`：`item/started` 的 `sleep`（`startedAtMs: 1000`、`durationMs: 15500`）→ `Resting { until: Some(16500) }`；`item/completed` → `Awake`；兩者都不產生 `Tool`。helper 的 `sleep` 不產生這兩種事件。
  - `codex_can_be_spoken_to_while_it_rests`：`steer("hi")` → `turn/steer`，`expectedTurnId` 為目前這一輪。
  - `nothing_is_lost_if_the_turn_has_just_ended`：沒有進行中的一輪時，`steer` → `turn/start`；`turn/steer` 回傳錯誤時，同一段文字改用 `turn/start` 送出一次。
  - `a_model_without_persistent_mode_ends_it`：強度為 `persistent` 時 `set("model", 不支援的模型)`，下一次 `turn/start` 的 `effort` 是該模型的預設強度，`Settings` 也是。
- [ ] **Step 2:** `cargo test -p tandra-workspace --locked` → 新測試 FAIL
- [ ] **Step 3: 實作。** 送出 `turn/steer` 時以文字 id `steer:<n>` 記住文字，收到回應後移除。
- [ ] **Step 4:** 同一指令 → PASS
- [ ] **Step 5: Commit** — `feat: speak to Codex while it rests`

### Task 5: 斜線選單

**Files:**
- Create: `apps/desktop/src/slash.ts`、`apps/desktop/src/slash.test.ts`、`apps/desktop/src/components/SlashMenu.tsx`
- Modify: `api.ts`、`chats.ts`、`Composer.tsx`、`i18n.ts`、`styles.css`
- Test: `apps/desktop/src/chats.test.ts`、`apps/desktop/src/features.test.tsx`

**Interfaces:**
- Produces:

```ts
export type Command = { name: string; description: string | null; hint: string | null; skill: boolean }
// ChatState
commands: Command[] | null            // null until the tool has listed them
// slash.ts
export function slashAt(text: string, cursor: number): string | null
export function findCommands(all: Command[], query: string): Command[]
```

- [ ] **Step 1: 寫失敗的測試**

```ts
expect(slashAt('/go', 3)).toBe('go')
expect(slashAt('/', 1)).toBe('')
expect(slashAt('/goal fix', 9)).toBeNull()
expect(slashAt('a /go', 5)).toBeNull()
expect(slashAt('/goal', 0)).toBeNull()
```

  - `findCommands`：空字串時順序為 `goal`、`persistent`、`compact`、`plan`、`review`、`code-review`，接著其餘指令，最後是 skill；`rev` 找到 `review`、`code-review` 與 `superpowers:requesting-code-review`，開頭相符的在前。
  - 元件：打 `/` 出現兩組；上下鍵加 Enter 填入 `/goal ` 而且沒有呼叫 `chat_send`；Esc 關閉後 Enter 會送出；`isComposing` 時 Enter 沒有作用；`commands` 為 `null` 時顯示「載入中」；`/usr/bin x` 可以送出。
  - `chats`：使用者送出與佇列送出的 `typed` 為 `true`；`start`、`run`、`tandra` 為 `false`。
- [ ] **Step 2:** 在 `apps/desktop` 執行 `npx vitest run src/slash.test.ts src/chats.test.ts src/features.test.tsx` → FAIL
- [ ] **Step 3: 實作。** `SlashMenu` 沿用 `.mentions` 的樣式與 `listbox` 的無障礙標記，鍵盤處理和 `@` 共用 `Composer` 的 `keys`。相符程度沿用 `mentions.ts` 的 `rank`。常用指令的說明放在 `t.commands`，鍵為指令名稱，沒有時用各家的原文。
- [ ] **Step 4:** 同一指令 → PASS，再執行 `npm run build` → 沒有型別錯誤
- [ ] **Step 5: Commit** — `feat: choose commands with a slash`

### Task 6: 持續模式與目標列

**Files:**
- Create: `apps/desktop/src/components/GoalBar.tsx`
- Modify: `chats.ts`、`Chat.tsx`、`i18n.ts`、`styles.css`、`README.md`（「聊天」一節）
- Test: `chats.test.ts`、`features.test.tsx`

**Interfaces:**
- Consumes: 事件 `goal`、`resting`、`awake`；`Chat.steer`、`Chat.goal`
- Produces:

```ts
// ChatState
goal: Goal | null
resting: { until: number | null } | null
calmEffort: string | null             // the last effort that was not persistent
// chats.ts
export const canPersist = (state: ChatState): boolean
export const isPersistent = (state: ChatState): boolean
// Chats
persist(key: string, on: boolean): void
goal(key: string, action: 'pause' | 'resume' | 'clear'): void
```

- [ ] **Step 1: 寫失敗的測試（`chats.test.ts`）**
  - `persist(true)` 呼叫 `chat.set('effort', 'persistent')`，而且沒有呼叫 `memory.choose`；`persist(false)` 恢復先前的強度，沒有先前的值時用 `medium`，再沒有就用第一個選項。
  - 執行中 `persist(false)` 同時呼叫 `interrupt`。
  - `memory.chosen` 回傳 `effort: 'persistent'` 時，新對話的 `wishes` 沒有強度。
  - 休息中 `submit` 呼叫 `steer`，訊息直接出現在對話中，`queue` 為空；工作中則照舊排隊。
  - 休息中送出 `/compact`：排進佇列並立刻停止休息，之後送出。
  - Codex 的 `/goal pause`、`/goal resume`、`/goal clear` 呼叫 `chat.goal`，不新增訊息，執行中也一樣。其他工具照原文送出。
  - `idle`、`closed`、`unsent` 會清除 `resting`；休息中 `goesOn` 為 `true`。
- [ ] **Step 2: 寫失敗的測試（`features.test.tsx`）**
  - 沒有 `persistent` 選項時不顯示按鈕；有的時候按鈕帶 `aria-pressed`，強度選單沒有這個選項，開啟時選單停用。
  - 休息中顯示「休息中」與時間；工作中顯示「工作中」；兩者都有「關閉」與用量提醒。
  - 目標列顯示目標與狀態文字；`paused` 顯示「繼續」，`active` 顯示「暫停」，`complete` 只有「清除」。
- [ ] **Step 3:** `npx vitest run src/chats.test.ts src/features.test.tsx` → FAIL
- [ ] **Step 4: 實作。** 按鈕放在 `.choices`，狀態列放在 `Composer` 上方。文字：「持續模式」／`Persistent mode`、「休息中，預計 {時間} 醒來」／`Resting until {time}`、「可能消耗較多用量」／`Can use much more of your limits`。
- [ ] **Step 5:** 同一指令 → PASS
- [ ] **Step 6: Commit** — `feat: show goals and persistent mode`

### Task 7: 完整驗證

**Files:**
- Create: `docs/acceptance-chat-commands.md`

- [ ] **Step 1: 分成互不影響的部分同時執行。** `cargo test --locked` 後接 `cargo clippy --all-targets --locked -- -D warnings`（兩者共用 target，要依序）；同時在 `apps/desktop` 執行 `npm test` 與 `npm run build`。再執行 `cargo test -p tandra-desktop --locked` 與 `cargo clippy -p tandra-desktop --all-targets --locked -- -D warnings`。預期全部通過。
- [ ] **Step 2: 啟動 app 實測。** 三家各開一個對話：選單有內容、`/compact` 有作用；Codex 開啟持續模式、休息中插話、關閉；改開新對話時沒有沿用。
- [ ] **Step 3: 把結果與還沒測的項目寫進驗收文件，commit** — `docs: record the acceptance of chat commands`
