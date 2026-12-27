# GitHub 連結、MCP 與 skills：設計

Tandra 任務（#38 的第 4 批），對應 todo.md 的 11、23。使用者於 2026-12-27 同意。

## 目的

在一個地方看到並管理各家 AI 的 MCP 伺服器與 skills，並引導使用者連接 GitHub。

**不做**：線上商店或推薦清單；自動更新 skills；專案層級的 MCP 與 skills。

**不能發生**：設定檔壞掉或遺失使用者的其他設定；畫面或預覽露出金鑰；沒有看過就執行別人的程式；誤刪 Tandra 自己的 MCP 或外掛附帶的項目；使用者改過的 skill 被更新蓋掉而找不回來。

## 功能

1. **GitHub（11）**。設定的「AI 連接」改名為「連接」，加上 GitHub 卡片：沒有安裝、尚未連接、已連接與帳號。沒有設定好時列出三個步驟。用官方的 `gh` 登入，Tandra 不讀取憑證。
2. **MCP（23）**。設定新增「MCP 與 skills」。一列一個伺服器，三家各一個按鈕，看得出啟用、停用或沒有。可以新增到一家或多家、修改、停用、啟用、刪除、複製給另一家。每次都先列出會改哪個檔案的哪些內容，確認後才寫入。
3. **skills（23）**。列出使用者層級的 skills 與說明。從資料夾或 GitHub 網址新增，先顯示來源、檔案清單與 `SKILL.md`。可以編輯 `SKILL.md`、停用、啟用、刪除（到資源回收筒）。從 GitHub 裝的可以檢查更新；使用者改過時先提醒，舊的一份留在 Tandra 的資料夾。
4. **標示**。`tandra` 與外掛附帶的項目只能看。

## 各家的做法（官方文件，2026-12-27 查）

| | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| MCP 檔案 | `~/.claude.json` 的 `mcpServers` | `~/.codex/config.toml` 的 `mcp_servers` | `~/.gemini/config/mcp_config.json` 的 `mcpServers` |
| 停用 MCP | 只能逐專案，所以由 Tandra 收起來 | `enabled = false` | `"disabled": true` |
| skills 資料夾 | `~/.claude/skills` | `~/.agents/skills`、`~/.codex/skills` | `~/.agents/skills`、`~/.gemini/config/skills` |
| 停用 skill | `settings.json` 的 `skillOverrides` 設為 `off` | `[[skills.config]]` | 沒有，所以由 Tandra 收起來 |

`~/.agents/skills` 由 Codex 與 Antigravity 共用，停用時兩家一起停用，所以由 Tandra 收起來。

## 做法的選擇

- **直接改設定檔（採用）**，而不是用 `claude mcp add` 等指令。指令會把金鑰放進命令列，看不到會改什麼，也不能修改或停用。代價是格式改變時 Tandra 要跟著改。這和「共用紀錄」的連接方式相同。
- **由隨附的 `tandra` 程式讀寫（採用）**，和「共用紀錄」相同；它保留 JSON 的順序與數字，也保留 TOML 的註解。
- **金鑰**：環境變數與標頭的值、參數與網址裡像金鑰的部分，離開 `tandra` 程式前就換成 `••••`。使用者沒有改的，寫入時放回原本的值。
