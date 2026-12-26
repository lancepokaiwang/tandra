# 自動更新：設計

狀態：方向與下列行為已在對話中核准（2026-12-25）。標「我的決定」的項目是寫文件時補上的。

## 目的

在 GitHub 發佈新的 release 後，已安裝 Tandra 的人自動拿到新版，不必重新編譯。

## 目標

- 推版本標籤（例如 `v0.2.0`）後，GitHub Actions 打包 Windows、macOS、Linux 的安裝檔，放進 release **草稿**。使用者按下發佈後，更新才會送出。
- 桌面 app 啟動時與之後每 6 小時檢查一次，在背景下載，並用簽章驗證檔案。
- 下載好後顯示「重新啟動並更新」。不按的話，關閉 Tandra 時安裝。不打斷進行中的終端機和聊天。
- 視窗、`tandra`、`tandra-mcp` 一起更新。執行中的 agent 重開後才用到新版。
- 設定裡有目前版本、「立即檢查」與自動更新開關（預設開啟）。

## 不做

- 不購買 Windows 與 Apple 的簽章憑證，第一次安裝時系統會警告。
- 不自動更新從原始碼編譯的版本。它們要手動安裝一次安裝檔。
- 不自動執行 `tandra setup`：它會改 agent 的設定檔，必須由使用者確認。
- 不做測試版頻道、降版、差異下載。

## 不可以發生

- 更新中斷進行中的 AI 工作，或留下不能用的 `tandra-mcp`。
- 安裝簽章不符的檔案。
- 開關關掉後，仍自動連網或在關閉時安裝。

## 做法的選擇

| 做法 | 取捨 | 結果 |
| --- | --- | --- |
| 公開這個 repo，更新直接讀它的 release | 最簡單；原始碼與歷史會公開 | **採用（使用者選擇）** |
| 另開只放安裝檔的公開 repo | 原始碼維持私有；多一個 repo 和一組權杖 | 不採用 |
| 讓使用者用 `gh` 登入後下載 | repo 可維持私有；每個使用者都要有 repo 權限 | 不採用 |

## 技術決定（我的決定）

- 使用 Tauri 官方的 `tauri-plugin-updater`，只在 Rust 端呼叫，不開放給網頁。
- 更新網址：`https://github.com/lancepokaiwang/tandra/releases/latest/download/latest.json`。草稿和 pre-release 不會被當成 latest。
- 安裝檔格式：Windows 用 NSIS（裝在使用者資料夾，不需要系統管理員），macOS 用 dmg（Apple 晶片與 Intel 各一），Linux 用 x86_64 AppImage。不提供 deb，因為它每次更新都要輸入密碼。
- `tandra` 與 `tandra-mcp` 隨安裝檔附上，名稱是 `bundled-tandra` 與 `bundled-tandra-mcp`。桌面 app 啟動時把它們複製到資料夾的 `bin`（Windows 是 `%USERPROFILE%\.tandra\bin`），agent 使用那一份。原因：
  - Windows 不能覆寫執行中的程式，而 agent 會一直開著 `tandra-mcp`。執行中的檔案可以改名，所以先改名再放新檔。
  - AppImage 每次執行的路徑都不同，agent 需要固定的路徑。
- 執行檔旁邊有 `bundled-tandra-mcp` 才算是安裝版，也才會啟用更新。
- 版本號只寫在根目錄 `Cargo.toml`。標籤與它不符時，打包會失敗。
- 打包工作一次跑一個，因為同時更新 `latest.json` 可能互相覆蓋。

## 需要使用者做的事

1. 看過歷史檢查結果後，把 repo 切換成公開。
2. 備份更新用的私鑰與密碼。遺失後，已安裝的使用者收不到更新。
3. 每次發佈：改版本號、推標籤，等打包全部成功後，在 GitHub 按下發佈。

## 公開前的檢查結果（2026-12-25）

- 以常見格式搜尋全部 git 歷史，沒有找到 GitHub、Anthropic、OpenAI、AWS、Google、Slack 的金鑰或私鑰檔。這不能保證沒有其他格式的秘密。
- 部分 commit 的作者或提交者欄位是私人信箱，公開後任何人都看得到。
- 既有的 PR 標題、內容與 Actions 紀錄也會一併公開。
