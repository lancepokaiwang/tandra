# 聊天視窗其餘功能 Implementation Plan

**Goal:** 在聊天視窗提供設計列出的 10 項功能。

**Architecture:** 翻譯層把三家的訊息轉成共用事件，視窗的請求走同一個指令 `chat_act`。分出對話是在開啟對話時附上起點，由各家自己的 fork 完成。

**Spec:** `docs/superpowers/specs/2026-12-27-chat-features-design.md`

## 實測結果（2026-12-27）

- Claude Code 2.1.358：訊息可自帶 `uuid`；`--resume <id> --fork-session --resume-session-at <uuid>` 只保留到那則為止；`rewind_files` 在重新開啟後仍有效，需要環境變數 `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1`；`side_question`、`get_context_usage`、`generate_session_title`、`rename_session` 可用。這個版本沒有列出 `TodoWrite`，仍支援它的格式。
- Codex 0.180：`thread/fork` 的 `lastTurnId` 可用；工作中可以另開唯讀、不留紀錄的 fork，需要 `excludeTurns: true`。
- Antigravity 1.6.4：`usage_update` 有用量與上限，`session_info_update` 有標題；`session/fork` 後用 `session/load` 取得內容，可跨程序。因此容量與標題也支援 Antigravity，比設計多。

## Global Constraints

- 沒有介面就不顯示。不弄丟對話或檔案。還原檔案前一定先列出並由使用者確認。
- 介面文字都有英文與繁體中文。不送出使用者的個人資料。
- 每項先寫會失敗的測試。

## Interfaces

事件：`usage {used,size}`、`todo {steps:[{text,state: pending|active|done}]}`、`titled {title}`、`anchor {message|null, before|null, restore|null}`（`message` 為 null 表示剛送出的那則）、`restored {message, files, done, error}`、`aside {id, text, error}`、`picture {id, path}`、`servers {servers:[{name, state: failed|needs_login, error, can_connect}]}`。

請求：`Act = restore {message, dry} | aside {id, question} | name {name} | title {about} | connect {server}`。開啟對話多一個 `fork: {upto|null} | null`。

## Tasks

1. 翻譯層與指令（Rust）：以上事件、請求與 fork，三家各自的測試。
2. 視窗第一批：容量、待辦、標題與改名。
3. 視窗第二批：從這裡重來（含還原檔案）、分出、`/btw`。
4. 視窗第三批：圖片、變更上的留言、外部工具狀態、封存。
5. 獨立審查、修正、實機驗收、`docs/acceptance-chat-features.md`、README。

## Review Focus

- 對話剛開始就分出，或原對話正在工作時分出。
- 使用者改過的名稱被自動標題蓋掉。
- 還原檔案時 AI 正在工作。
- `/btw` 的回答混入主對話，或主對話結束後才回來。
- 封存的對話有定時訊息或正在工作。
