# 第一階段實機驗收

環境：原生 Windows。以下項目需要登入各個 app，由使用者在自己的電腦上執行。

狀態只填「通過」或「失敗」，並寫下看到的畫面；還沒做的維持「未測」。

測試日期：2026-12-25，版本：d1059e1。

## 準備

1. 依 [README](../README.md#安裝) 安裝 `tandra` 與 `tandra-mcp`。
2. 在一個測試專案執行 `tandra project add .` 與 `tandra setup`，看過變更後輸入 `y`。
3. 完全關閉並重新開啟每個 app。

## 1. 列得出六個工具

`get_project_context`、`list_tasks`、`create_task`、`update_task`、`add_handoff`、`add_decision`

| App | 狀態 | 看到的畫面 |
| --- | --- | --- |
| Claude Code 桌面 app | 通過 | Code 模式成功建立任務、寫交接；沒有另外查看工具清單 |
| Claude Code VS Code 擴充 | 通過 | 對話中列出六個工具，`list_tasks` 讀到與終端機相同的任務 |
| Codex app | 通過 | 成功建立任務、寫交接、讀取紀錄；沒有另外查看工具清單 |
| Antigravity app | 通過 | 成功建立任務、寫交接、讀取紀錄與任務清單；沒有另外查看工具清單 |

## 1b. 三個 app 用的是同一個資料庫

Windows 會把封裝版 app 寫到 AppData 的新檔案轉到私有資料夾，所以資料庫改放在 `%USERPROFILE%\.tandra`。每個 app 開著時，請它用 tandra 建立一個任務，再執行 `tandra task list`，要看得到那個任務。

Codex 與 Antigravity 的結果是在資料庫還在 `%APPDATA%` 時測的（d1059e1），換位置後 `tandra task list --all` 仍列出原本的四個任務。

| App | 狀態 | 看到的畫面 |
| --- | --- | --- |
| Claude Code 桌面 app | 通過 | 資料庫在 `.tandra`（b6e847f）；`tandra task list` 看得到它建立的任務，沒有被轉存的資料夾 |
| Codex app | 通過 | `tandra context` 看得到它建立的任務；沒有被轉存的資料夾 |
| Antigravity app | 通過 | `tandra context` 看得到它建立的任務；沒有被轉存的資料夾 |

## 2. Claude Code 寫交接

在 Claude Code 說「做一半，交接給 Codex」，再執行 `tandra context`。

| 檢查 | 狀態 | 看到的畫面 |
| --- | --- | --- |
| 看得到該筆交接 | 通過 | `claude-code` 交接給 `codex`，任務回到待辦並指派給 `codex` |

## 3. 其他 agent 接手

只說「接手目前的工作」，全程不貼上交接內容。

| App | 狀態 | 說出的下一步 |
| --- | --- | --- |
| Codex | 通過 | 補上「如何執行」一段，並指出要先核對的文件 |
| Antigravity | 通過 | 補上「如何執行」一段，並列出交接中的限制 |

## 3b. Cowork

在 Claude 桌面 app 開 Cowork，選取專案資料夾。

| 檢查 | 狀態 | 看到的畫面 |
| --- | --- | --- |
| 說「用 tandra 列出這個專案的任務」，列得出來 | 通過 | 接手測試時讀出任務 #4、負責 agent 與交接內容 |
| 說「用 tandra 建立一個任務」，`tandra task list` 看得到 | 通過 | 建立任務後還主動寫了交接 |
| 開新對話只說「接手目前的工作」，說得出下一步 | 通過 | 補上「如何執行」一段，並提醒任務已指派給 Codex |
| 桌面版 Code 裡 tandra 只出現一份 | 通過 | 列出六個工具，沒有重複 |

## 4. 設定檔位置

任一 app 讀不到設定時，記下它實際使用的設定檔位置，再修正 `crates/tandra-cli/src/setup.rs` 的路徑與測試。

| App | 結果 |
| --- | --- |
| 三個 app 皆與 `setup` 寫入的位置相同 | 不需修正 |
