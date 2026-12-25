# Tandra

讓 Claude Code、Codex、Antigravity 共用同一份任務與交接紀錄，你不用再當傳話筒。

*Tandra is a local tool that lets Claude Code, Codex and Antigravity share tasks and handoffs through MCP. The command line supports Traditional Chinese and English.*

目前完成的是第一階段（共用紀錄）：指令列與 MCP server。桌面介面在後續階段。整體設計見[設計規格](docs/superpowers/specs/2026-12-25-tandra-design.md)。

## 安裝

需要 [Rust](https://rustup.rs/) 最新穩定版與 C 編譯器（Windows 請裝 Visual Studio Build Tools 的「使用 C++ 的桌面開發」）。

```sh
git clone https://github.com/lancepokaiwang/tandra.git
cd tandra
cargo install --locked --path crates/tandra-cli
cargo install --locked --path crates/tandra-mcp
```

兩個都要裝，而且要在同一個資料夾；`cargo install` 預設就是如此。

## 開始使用

```sh
cd 你的專案
tandra project add .   # 註冊專案
tandra setup           # 設定三個 agent
```

`tandra setup` 會先列出每個變更，你輸入 `y` 才寫入。既有檔案會先備份成 `<原檔名>.tandra-bak`，之後再有變更則依序是 `.tandra-bak.2`、`.tandra-bak.3`。備份是整份複製：設定檔若含 token，備份也會有；專案裡的 `AGENTS.md.tandra-bak` 請不要 commit。

| 檔案 | 寫入內容 |
| --- | --- |
| `~/.claude.json` | Claude Code 的 MCP 設定 |
| `~/.codex/config.toml` | Codex 的 MCP 設定 |
| `~/.gemini/config/mcp_config.json` | Antigravity 的 MCP 設定 |
| 專案的 `AGENTS.md` | 給 agent 的指示（沒有就建立） |
| 專案的 `CLAUDE.md` | 同一段指示（只在檔案已存在時加入） |

寫入後重新啟動各個 agent。之後 agent 開工時會讀取紀錄，停下前會寫交接；你可以直接說「接手目前的工作」。

## 指令

```sh
tandra context                          # 未完成任務、最近的交接與決定
tandra project list
tandra task add "修正登入" --desc "說明"
tandra task list --all                  # 包含已完成的任務
tandra task update 1 --status waiting   # todo、in_progress、waiting、done
```

語言依序取自 `--lang`、`TANDRA_LANG`、系統語系，可用 `zh-TW` 或 `en`。

## 資料存放位置

紀錄存在使用者資料夾的 `tandra.db`（SQLite），不會寫進你的 repo。Tandra 不連網，也不會把登入憑證寫進紀錄。

| 系統 | 位置 |
| --- | --- |
| Windows | `%APPDATA%\tandra\data` |
| macOS | `~/Library/Application Support/tandra` |
| Linux | `~/.local/share/tandra` |

設定 `TANDRA_DATA_DIR` 可以改用其他資料夾。指令列與 agent 啟動的 MCP server 必須看到相同的值。

## 開發

```sh
cargo test --workspace
cargo clippy --workspace -- -D warnings
```

## 授權

[MIT](LICENSE)
