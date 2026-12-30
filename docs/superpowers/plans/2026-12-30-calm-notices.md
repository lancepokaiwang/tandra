# 通知中心減量與「＋ 新對話」 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 派工成功不再吵使用者，等使用者的事固定在最上面，並能從「對話」列表直接開新對話。

**Architecture:** `Local.run` 標示最後一句來自派工的對話，`newsOf` 因此略過它的完成。`Runner` 回報真正有結果的派工，`App` 把它併成每專案一行。等使用者的事由即時狀態算出，不存。

**Tech Stack:** React 19、TypeScript、vitest。不動 Rust。

**Spec:** docs/superpowers/specs/2026-12-30-calm-notices-design.md

## Global Constraints

- 舊的 `tandra.notices` 資料照常可讀。
- 中英文文字都要有；README、使用說明與導覽同步。
- 不提交 `docs/ux-review/`、`tmp/`、`todo.md`；不推送。

## Review Focus

- 派工停下但沒有結果（stuck）→ 仍出現「等你回覆」。
- 派工的工具自行結束、沒有錯誤訊息 → 算失敗，不能無聲。
- 驗收退回 → 要通知。
- 使用者在派工的對話裡接著問 → 完成時照常通知。
- 處理完的任務 → 未讀數字跟著消失。

### Task 1: 規則（`notices.ts`、`agents.ts`、`chats.ts`、`dispatch.ts`）

**Produces:** `Local.run?: true`；`Finished = { task; kind; title; at }`；`News.kind` 加 `'returned'`、`Notice.kind` 加 `'dispatched'` 與 `runs?: Finished[]`；`collect(all, fresh): Notice[]`、`addFinished(all, project, run, id): Notice[]`、`settle(all, tasks): Notice[]`；`Runner` 的 `onOver(run: Claimed, result: Dispatch)`。

- [ ] 測試（`notices.test.ts`、`dispatch.test.ts`、`chats.test.ts`）：上面五點、同一對話只留一則、同一任務只算一項、24 小時、舊資料。先看它們失敗。
- [ ] 實作，測試通過。

### Task 2: 通知中心（`App.tsx`、`Notices.tsx`、`Agents.tsx`、`QuietChoice.tsx`、`i18n.ts`、`styles.css`）

- [ ] 測試（`calm.test.tsx`）：派工完成無聲且合併、點開到任務；等你處理在最上面且處理完消失；執行中收合；請勿打擾按鈕。先看它們失敗。
- [ ] 實作，更新受影響的舊測試。

### Task 3: 新對話（新 `NewChat.tsx`、`Editor.tsx`、`ProjectView.tsx`）

**Produces:** `NewChatButton({ disabled, onChat, className?, children })`，兩處共用。

- [ ] 測試：從「對話」分頁開 Codex 對話；資料夾不在時停用；一般聊天也有。實作。

### Task 4: 文件與驗證

- [ ] README、`guide.ts`、導覽、`docs/acceptance-calm-notices.md`；全部測試、`tsc`、`vite build`、淺深色畫面；獨立審查。
