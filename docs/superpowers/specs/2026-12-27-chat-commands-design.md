# 聊天視窗整合各家功能：第一階段設計

Tandra 任務 #37。使用者於 2026-12-27 在對話中同意方向、順序與本階段的設計。

## 目的

使用者希望在 Tandra 的聊天視窗裡，就能用到 Claude Code、Codex 與 Antigravity 自己提供的功能，不必回到各家的程式。

**分階段**

1. 斜線選單、`/goal`、Codex 持續模式（本文件）。
2. 對話中的定時任務，由 Tandra 統一計時。
3. 盤點其餘未整合的功能，列成清單讓使用者選。

**目標**

- 在訊息開頭打 `/` 就能看到並選用該家提供的指令與 skill。
- 三家都有的功能用同一個名稱，排在最前面。
- 看得出 AI 正朝目標持續工作或在休息，並能停下來。

**非目標**

- 只能在終端機畫面或各家自己的 app 裡使用的指令。
- 在 Claude Code 與 Antigravity 模擬持續模式。
- 自動放寬權限。

**算失敗的情況**：選單列出按了沒有作用的指令；持續模式被帶到新對話而多花用量；訊息因為 AI 在休息而一直送不出去。

## 方案

| 方案 | 好處 | 代價 |
| --- | --- | --- |
| **A. 使用各家即時回報的清單，Tandra 只補 Codex 缺的轉換**（採用） | 新的 plugin 與 skill 會自動出現 | 三家的格式不同，各需一段轉換 |
| B. Tandra 自己維護固定清單 | 實作簡單 | 各家一更新就過時，也看不到使用者自己的 skill |
| C. 在聊天視窗嵌入各家的終端機畫面 | 功能最完整 | 失去現有的聊天、權限詢問與派工整合 |

## 實測結果

2026-12-27，Windows，Claude Code 2.1.358、Codex 0.180.0、Antigravity 1.6.4。

- Claude Code：`initialize` 的回應有 `commands`（名稱、說明、參數提示），本機為 144 個。
- Antigravity：`available_commands_update` 送來 14 個，含 `goal`、`compact`、`plan`。
- Codex：`skills/list` 有 18 個 skill。打 `/` 開頭的文字只會被當成一般訊息，內建指令要改用專屬的方法。
- 持續模式是思考強度 `persistent`，本機只有 `gpt-6.3-astra` 提供。
- 休息是同一輪裡的 `sleep` 項目，開始時附 `durationMs`。整段休息期間這一輪都沒有結束。
- 休息中用 `turn/steer` 送訊息，AI 會立刻醒來回答，再繼續休息。`turn/interrupt` 可以在休息中停止。
- `model/list`、`skills/list`、`thread/goal/get`、`turn/steer` 不需要 `experimentalApi`；`thread/settings/update` 需要，因此不使用。

- 三家的 `/goal` 與 `/compact` 都能執行並正常結束。Claude Code 與 Antigravity 不回報目標狀態，所以沒有目標列。
- Codex 的 `thread/goal/set` 會自己開始一輪，每輪結束後立刻接著下一輪，直到目標完成。只中斷目前這一輪沒有用，要先把目標改成 `paused`。
- Codex 的模型與權限跟著 `turn/start` 送出，`thread/goal/set`、`review/start` 與 `thread/resume` 都帶不了。因此 `/goal` 依序送出：暫停的目標、帶著設定的 `turn/start`、啟用目標。實測能正常跑到 `complete`。
- `thread/compact/start` 是完整的一輪，有 `turn/started` 與 `turn/completed`。
- 計畫模式（`collaborationMode`）需要 `experimentalApi`，因此 Codex 不列出 `/plan`。

## 斜線選單

- `/` 是訊息的第一個字元，而且游標還在第一個詞裡時開啟。操作和 `@` 選單相同：上下鍵、Enter 或 Tab 選取、Esc 關閉。
- 選取後填入 `/名稱 `，不直接送出，讓使用者補上參數。
- 分兩組：「指令」與「Skills」。常用的 `goal`、`compact`、`plan`、`review` 在最前面，其餘依各家的順序。只列出該家支援的。
- 每列顯示名稱、說明與參數提示。說明用各家的原文，常用指令則由 Tandra 提供中英文說明。
- 清單在工具啟動後才有。使用者點進輸入框時就會啟動，等待期間顯示「載入中」。
- Claude Code 的審查指令叫 `code-review`，沿用原名，和 `review` 排在同一位置。它的清單沒有 `plan`，由 Tandra 補上：把權限切到「只規劃」再送出內容。Antigravity 沒有審查指令，就不顯示。
- 不列出 `clear`：它會清掉對話，但畫面上的文字還在。要重新開始就開新對話。
- 使用者自己打出清單上沒有的 `/文字`，照原樣送出。

## Codex 的轉換

| 輸入 | 動作 |
| --- | --- |
| `/persistent 目標` | 開啟持續模式並送出目標。模型不支援時顯示原因，不送出 |
| `/goal 目標` | 模型支援時同 `/persistent`，否則用目標模式 |
| `/goal pause`、`resume`、`clear` | 控制目標模式的目標 |
| `/compact` | `thread/compact/start` |
| `/review [說明]` | `review/start`，沒有說明時審查尚未提交的變更。剛改過模型或權限而還沒送出過訊息時，改用一般訊息請它審查，才會套用這些設定 |
| `/skill 名稱` | 送出文字，並附上該 skill |

只有使用者自己送出的訊息會轉換。Tandra 交接與派工的文字不會。

## 持續模式

- 模型提供 `persistent` 時，在模型與思考強度旁顯示「∞ 持續模式」按鈕。`persistent` 不再列在思考強度選單裡。
- 開啟後思考強度鎖定，關閉後恢復原本的值。改選不支援的模型時自動關閉。
- 只對這個對話有效：不寫入上次的選擇，新對話與派工不會沿用。已經被記住的 `persistent` 也要忽略。
- 開關從下一則訊息起生效。執行中關閉時，同時停止這一輪。
- 狀態列顯示「工作中」或「休息中」與預計醒來的時間，並提醒可能消耗較多用量。
- 休息中送出的訊息直接插話，不排隊。需要新的一輪才能執行的指令，會先停止休息。
- 休息中的對話仍算「進行中」，關閉分頁或 Tandra 前照樣詢問。

## 目標列

- 目標模式進行中，在輸入框上方顯示目標、狀態與經過時間，以及「暫停／繼續」與「清除」。
- Codex 由 `thread/goal/updated` 與 `thread/goal/cleared` 更新，接續舊對話時用 `thread/goal/get` 取得。
- 按「停止」時，會先暫停目標再停止這一輪。
- 目標進行中，兩輪之間不算完成，也不發出完成通知。
- Claude Code 與 Antigravity 不回報目標狀態，不顯示目標列，也不從文字猜測。

## 我決定的細節

以下是實作上的選擇，使用者可以更改：休息中的訊息直接插話、不列出 `clear`、選取後不直接送出。

## 限制

- 介面文字都要有 `zh-TW` 與 `en`，狀態不能只靠顏色。
- 不新增套件。舊版工具沒有回報清單時，聊天照常可用。
- 權限詢問維持現狀。
