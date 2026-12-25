# 第一階段實機驗收

環境：原生 Windows。以下項目需要登入各個 app，由使用者在自己的電腦上執行。

狀態只填「通過」或「失敗」，並寫下看到的畫面；還沒做的維持「未測」。

## 準備

1. 依 [README](../README.md#安裝) 安裝 `tandra` 與 `tandra-mcp`。
2. 在一個測試專案執行 `tandra project add .` 與 `tandra setup`，看過變更後輸入 `y`。
3. 完全關閉並重新開啟每個 app。

## 1. 列得出六個工具

`get_project_context`、`list_tasks`、`create_task`、`update_task`、`add_handoff`、`add_decision`

| App | 狀態 | 看到的畫面 |
| --- | --- | --- |
| Claude Code 桌面 app | 未測 | |
| Claude Code VS Code 擴充 | 未測 | |
| Codex app | 未測 | |
| Antigravity app | 未測 | |

## 1b. 三個 app 用的是同一個資料庫

從 Microsoft Store 安裝的 app，寫到 `%APPDATA%` 的檔案可能被 Windows 轉到該 app 的私有資料夾。每個 app 開著時，請它用 tandra 建立一個任務，再執行：

```powershell
tandra task list
Get-ChildItem "$env:LOCALAPPDATA\Packages\*\LocalCache\Roaming\tandra" -ErrorAction SilentlyContinue
```

第一個指令要看得到剛才的任務，第二個指令要沒有任何輸出。只要有一項不符就停止使用，資料位置需要修改。

| App | 狀態 | 看到的畫面 |
| --- | --- | --- |
| Claude Code 桌面 app | 未測 | |
| Codex app | 未測 | |
| Antigravity app | 未測 | |

## 2. Claude Code 寫交接

在 Claude Code 說「做一半，交接給 Codex」，再執行 `tandra context`。

| 檢查 | 狀態 | 看到的畫面 |
| --- | --- | --- |
| 看得到該筆交接 | 未測 | |

## 3. 其他 agent 接手

只說「接手目前的工作」，全程不貼上交接內容。

| App | 狀態 | 說出的下一步 |
| --- | --- | --- |
| Codex | 未測 | |
| Antigravity | 未測 | |

## 4. 設定檔位置

任一 app 讀不到設定時，記下它實際使用的設定檔位置，再修正 `crates/tandra-cli/src/setup.rs` 的路徑與測試。

| App | 實際位置 |
| --- | --- |
| | |
