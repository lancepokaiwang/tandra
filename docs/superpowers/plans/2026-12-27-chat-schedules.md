# 對話中的定時任務 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** AI 能在對話裡安排之後的訊息，由 Tandra 計時並送回同一個對話；只需授權一次。

**Architecture:** MCP 工具只檢查並回傳計畫，聊天串流認出它的回答並發出事件（與 `dispatch_task` 相同）。視窗把計畫存成現有的 `Schedule`，多一個 `chat` 欄位。時間到時，由專案頁找到或在背景重新開啟該對話再送出。

**Spec:** docs/superpowers/specs/2026-12-27-chat-schedules-design.md

## Global Constraints

- 舊的 `tandra.schedules` 資料照常可用；沒有 `chat` 的排程仍開新對話。
- 每幾分鐘最少 5；寬限 10 分鐘；先記錄再執行。
- 只辨識 `tandra` 伺服器的工具回答，歷史重播不算。
- 不提交 `docs/ux-review/` 與 `todo.md`；不推送。

## Review Focus

- 休眠的分頁、已結束的工具、終端機裡的對話，各自收到定時訊息時的行為。
- 使用者停止後留在佇列的定時訊息，不能讓之後的都被略過。
- 內容以 `/` 開頭，或 AI 給了過去的時間。
- 兩個計畫在同一輪出現；授權前對話關閉。
- `/schedule` 不能觸發 Claude Code 自己的雲端 `schedule`。

### Task 1: 工具與事件（Rust）

**Files:** `crates/tandra-core/src/schedule.rs`（新）、`crates/tandra-mcp/src/tools.rs`、`crates/tandra-workspace/src/chat/{mod,claude,codex,acp,tests}.rs`

**Produces:** `Plan { message, when: When }`；`When::{In{minutes}, At{time}, Every{minutes}, Weekly{days,time}}`（JSON `kind`）；`ChatEvent::Schedule(Plan)`、`Unschedule{id: Option<String>}`、`Timer{id, cron, message, once, on}`。

- [ ] 測試時間檢查：恰好一種、分鐘範圍、`at` 為本地時間且不含時區、`days` 0–6、`time` 為 HH:MM。
- [ ] 測試三家各自認出兩個工具，失敗、別的伺服器與重播都不算；Claude Code 的 `CronCreate`、`CronDelete`。
- [ ] 實作，`cargo test --locked`，commit。

### Task 2: 規則與文字（TS）

**Files:** `apps/desktop/src/schedules.ts`、`schedules.test.ts`、`api.ts`

**Produces:** `Rule` 加 `{kind:'minutes', every}`；`Schedule.chat?: string`；`fromPlan(plan, place, now): Schedule | null`；`timerText(schedule)`、`timerIn(text)`；`askToSchedule(text)`、`spoken(text)`。

- [ ] 測試後實作，commit 併入 Task 3。

### Task 3: 聊天的狀態

**Files:** `apps/desktop/src/chats.ts`、`chats.test.ts`、`settings.ts`

**Produces:** 狀態 `plans`、`planning`、`ownTimers`；`Chats.allowPlans(key)`、`refusePlans(key)`、`remind(key, id, text)`；`Memory` 加 `maySchedule`、`allowSchedules`、`schedule`、`unschedule`；設定 `selfSchedule`。

- [ ] 測試：未授權出現卡片；授權後與 `/schedule` 直接建立；忙碌排隊；同一個不堆積；停止後仍送出；已結束的先重新開啟；commit。

### Task 4: 畫面

**Files:** `components/{Chat,Composer,TimerBar,ProjectView,SchedulesPage,SettingsDialog}.tsx`、`App.tsx`、`i18n.ts`、`slash.ts`、`styles.css`、新測試 `timers.test.tsx`

- [ ] 測試：授權卡、定時列與取消、`/schedule` 表單、時間到時在背景開啟對話、對話不存在時移除、終端機中略過；實作，commit。

### Task 5: 完整驗證

- [ ] 平行執行所有測試、clippy、build；三家實機；README 與 `docs/acceptance-chat-schedules.md`；獨立審查一次並修正；commit。
