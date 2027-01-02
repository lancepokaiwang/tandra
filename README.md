# Tandra

讓 Claude Code、Codex、Antigravity 共用同一份任務與交接紀錄，你不用再當傳話筒。

*Tandra is a local tool that lets Claude Code, Codex and Antigravity share tasks and handoffs through MCP. The command line supports Traditional Chinese and English.*

目前有共用紀錄（指令列與 MCP server）和[桌面介面](#桌面介面)的第一版。整體設計見[設計規格](docs/superpowers/specs/2026-12-25-tandra-design.md)。

## 安裝

### 1. 安裝 Tandra

從 [GitHub 的最新版本](https://github.com/lancepokaiwang/tandra/releases/latest)下載：

| 系統 | 檔案 |
| --- | --- |
| Windows | `Tandra_<版本>_x64-setup.exe` |
| macOS（Apple 晶片） | `Tandra_<版本>_aarch64.dmg` |
| macOS（Intel） | `Tandra_<版本>_x64.dmg` |
| Linux（x86_64） | `Tandra_<版本>_amd64.AppImage` |

安裝檔沒有向 Microsoft 或 Apple 購買簽章，所以第一次開啟時系統會警告：

- **Windows**：在 SmartScreen 視窗按「其他資訊」→「仍要執行」。
- **macOS**：先開啟一次，再到「系統設定」→「隱私權與安全性」按「強制打開」。
- **Linux**：先執行 `chmod +x Tandra_*.AppImage`。

裝好後**開啟 Tandra 一次**。它會把 `tandra`（你用的指令）和 `tandra-mcp`（由 agent 啟動）放進固定的資料夾，之後也由它更新：

| 系統 | 資料夾 |
| --- | --- |
| Windows | `%USERPROFILE%\.tandra\bin` |
| macOS | `~/Library/Application Support/tandra/bin` |
| Linux | `~/.local/share/tandra/bin` |

想直接輸入 `tandra`，請把這個資料夾加進 PATH；否則用完整路徑執行。

也可以[從原始碼編譯](#從原始碼編譯)，但那樣不會自動更新。

### 2. 安裝 agent

至少需要一個：

| Agent | 安裝連結 |
| --- | --- |
| Claude Code 桌面 app | [claude.com/download](https://claude.com/download) |
| Claude Code VS Code 擴充 | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code) |
| Codex（ChatGPT 桌面 app） | [Windows 安裝說明](https://learn.chatgpt.com/docs/windows/windows-app)、[其他系統](https://learn.chatgpt.com/docs) |
| Antigravity | [antigravity.google/download](https://antigravity.google/download) |

### 3. 連接你的專案與 agent

如果有裝 Claude 桌面 app，請先完全關閉它，避免它覆寫設定檔。

第一次開啟 Tandra 時，「開始使用」會帶你完成三步：連接 AI 帳號、加入專案、連接共用紀錄。之後也能在「設定」的「共用紀錄」查看每個 AI 是否已連接。寫入前會先列出每個變更。已經能啟動的 `tandra-mcp` 會保留原本的路徑，要換成另一份請用下面的指令。

也可以改用指令：

```sh
cd 你的專案
tandra project add .   # 註冊專案
tandra setup           # 設定三個 agent
```

`tandra` 不在 PATH 時，Windows 的 PowerShell 寫成 `& "$HOME\.tandra\bin\tandra.exe" setup`。

以前用 `cargo install` 安裝的人，改用安裝檔後要以新資料夾裡的 `tandra` 重新執行一次 `setup`，agent 才會改用會自動更新的那一份。舊的可以用 `cargo uninstall tandra-cli tandra-mcp` 移除，先關閉所有 agent。

`tandra setup` 會先列出每個變更，你輸入 `y` 才寫入：

| 檔案 | 寫入內容 |
| --- | --- |
| `~/.claude.json` | Claude Code 的 MCP 設定 |
| `~/.claude/settings.json` | 允許 Claude Code 使用 Tandra 的工具，不必每次詢問 |
| `~/.codex/config.toml` | Codex 的 MCP 設定，並允許使用 Tandra 的工具（已自訂核准方式時不改） |
| `~/.gemini/config/mcp_config.json` | Antigravity 的 MCP 設定 |
| `~/.gemini/antigravity-cli/settings.json` | 允許 Antigravity CLI 使用 Tandra 的工具（有安裝才寫入） |
| `claude_desktop_config.json` | Claude 桌面 app 的 Cowork（Windows、macOS；有安裝才寫入） |
| 專案的 `AGENTS.md` | 給 agent 的指示（沒有就建立） |
| 專案的 `CLAUDE.md` | 同一段指示（只在檔案已存在時加入） |

要寫入專案的指示時，確認前會並列「登記的專案」與「指示檔寫入」的位置。在專案的子資料夾執行時，兩者不同：指示會寫進子資料夾。要設定整個專案，請取消並在根目錄重新執行。

既有檔案會先備份成 `<原檔名>.tandra-bak`，之後再有變更則依序是 `.tandra-bak.2`、`.tandra-bak.3`。備份是整份複製：設定檔若含 token，備份也會有；專案裡的 `AGENTS.md.tandra-bak` 請不要 commit。

### 4. 重新啟動 agent

完全關閉再開啟每個 agent，它們才會載入新設定。接著請 agent「用 tandra 列出這個專案的任務」，有回應就代表連上了。

之後 agent 開工時會讀取紀錄，停下前會寫交接。換另一個 agent 時，說「接手目前的工作」就好。

### 在 Cowork 使用

- Claude 桌面 app 必須開著，Cowork 才連得到 tandra。
- 開工時要選取你註冊過的專案資料夾。
- Cowork 寫的紀錄會標成 `claude-code`。
- 如果它沒有主動讀取紀錄，直接說「先用 tandra 讀取目前的工作」。

### 自動更新

Tandra 開啟時與之後每 6 小時檢查一次 GitHub 上的新版本，在背景下載並驗證簽章：

- 下載好後，左下角出現「重新啟動並更新」。按下去會關閉進行中的終端機和聊天。
- 不按的話，關閉 Tandra 時自動安裝。同時開著其他 Tandra 視窗時不會安裝，等最後一個關閉。
- `tandra` 和 `tandra-mcp` 在下次開啟 Tandra 時一起更新。執行中的 agent 不會中斷，重新開啟後才用到新版。
- 可以在「設定」關閉自動更新，背景中的下載也會停止；或按「立即檢查」。

### 常見問題

| 狀況 | 處理方式 |
| --- | --- |
| `linker 'link.exe' not found` | 缺少 C++ 編譯工具，見[從原始碼編譯](#從原始碼編譯) |
| 找不到 `tandra` 指令 | 用完整路徑執行，或把[安裝 Tandra](#1-安裝-tandra) 列出的資料夾加進 PATH。從原始碼編譯的在 `~/.cargo/bin` |
| `setup` 說找不到 `tandra-mcp` | 先開啟 Tandra 一次。從原始碼編譯的話，還沒安裝 `crates/tandra-mcp` |
| agent 回報專案不存在 | 在專案資料夾執行 `tandra project add .` |
| `setup` 警告 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME` | 你改過設定檔位置，需要把同樣的內容手動加到該位置 |

## 桌面介面

左下角的「使用說明」有各項功能的用法，可以搜尋，也能直接前往對應的畫面；按 `F1` 或用 `Ctrl+K` 搜尋也找得到。「開始導覽」會用 6 個步驟介紹畫面，不會更改任何設定。

左側的「聊天」用來開不屬於任何專案的對話，這些對話的檔案放在 Tandra 資料夾的 `chats`。

「總覽」列出所有專案的分支與變更數，以及等你處理、進行中和待辦的任務；正在等你回覆的對話也列在「等你處理」。任務來自 agent 寫入的共用紀錄。

最近的交接與決定也列在這裡。各個區塊可以拖曳換位置、拉右下角改大小，也可以用方向鍵移動、按住 Shift 加方向鍵改大小。「還原版面」會回到預設。

專案的「對話」分頁列出你在這個資料夾與 Claude Code、Codex、Antigravity 的對話，點一下就能看內容並繼續聊，也可以按右鍵改在終端機接續。列表最上方的「新對話」可以直接開始新的對話。Tandra 平常只讀取這些工具存在本機的紀錄，不會上傳。在對話上按右鍵可以刪除：Claude Code 的檔案會移到資源回收筒，Codex 與 Antigravity 由它們自己的指令永久刪除。Claude Code 預設只保留 30 天的對話。

由 Tandra 派出的對話會縮排在派工的對話底下，標示「執行」或「驗收」與任務編號，預設收合，點箭頭就能展開。從終端機派出，或派工的對話已經刪除時，改放在任務名稱底下。更新前的對話沒有這項紀錄，會依開頭的訊息放到任務名稱底下。在派工的對話或任務名稱上按右鍵，可以一次刪除整組對話，任務本身會保留。還有對話在執行時不能整組刪除。

「任務」分頁把需要你處理的放在最上面，包含等你允許的派工，可以直接在列表按「允許」。

- 按「＋」可以自己新增任務，總覽也有「新增任務」。
- 任務裡的「經過」列出它的狀態變更、交接與派工；列表最下方的「決定」是這個專案的所有決定。
- 大任務和它的小任務會放在一起，並標出順序、進度，以及在等哪一個任務。編號相同的步驟可以同時進行。這些關係由 AI 用 `create_task` 或 `update_task` 的 `parent_id` 與 `after` 寫入。你也可以在任務的「編輯」裡改「屬於」和「要先完成」。
- 每個任務都顯示編號，「完成」預設收合。
- **暫停**：任務可以寫下原因後暫停，AI 也能這樣做。暫停的任務不會派工，按「繼續」就能接著做。正在執行的 AI 不會被中斷。
- **完成條件**：一行一項的檢查清單，AI 和你都能勾選，列表會顯示完成幾項。
- **儲存進度**：AI 可以記下做到哪裡、下一步和改過的檔案，每次都留在「經過」裡。專案裡的檔案可以直接點開。
- **專案記事**：列表最下方，記這個專案的環境、慣例和踩過的坑，之後的對話會先讀到。AI 會寫，你也可以新增、修改、刪除。
- AI 可以用關鍵字搜尋任務、交接、進度、決定和記事。這些功能需要新版的 `tandra-mcp`，更新後要重新開啟對話。
- 任務可以開啟處理它的對話，在對話上方也能返回任務。更新前從「交接給」開始的對話沒有這項紀錄。

「排程」可以讓 Claude Code、Codex 或 Antigravity 在指定時間開新對話工作。只有 Tandra 開著時才會執行，錯過超過 10 分鐘就略過。同一個排程上一次的對話還在工作，或在等你允許或選擇時，這一次會略過並通知你；AI 沒有啟動成功時也會通知。Codex 與 Claude 應用程式存在這台電腦的排程也會列出，但只能看；雲端排程和 Antigravity 的排程讀不到。

也可以在對話裡安排之後的工作：直接說「十分鐘後再看一次」「每天九點檢查 PR」，或輸入 `/schedule 說明`。時間到時，訊息會送回同一個對話；對話已關閉就在背景重新開啟，AI 正在忙就排隊。

- 第一次會問你是否允許，之後三家 AI 都直接建立，不再詢問。可以在「設定」的「一般」關閉。這不會放寬對話本身的權限。
- 輸入框上方會列出這個對話的定時訊息，可以取消。重複的定時不再需要時，AI 也會自己停止。
- 只輸入 `/schedule` 會開啟表單。重複的間隔最短 5 分鐘。
- AI 需要新版的 `tandra-mcp`，更新後要重新開啟對話。

也可以使用 Claude 的雲端對話：在專案的「對話」分頁按「雲端…」。

- 從清單選，或貼上連結，把雲端對話接回這台電腦的終端機。請先提交變更，資料夾可能會切換分支。
- 把工作送到雲端執行，每次送出前都會先確認內容、儲存庫與分支。從 Tandra 送出的會留在列表裡。
- 都是用官方的 `claude --teleport` 與 `claude --cloud`，需要登入 claude.ai 帳號，專案裡也要有 git 儲存庫。
- 三家都沒有讓其他應用程式列出雲端對話或雲端排程的方式，所以 Tandra 不會列出它們。「排程」頁有前往 Claude 雲端排程網頁的按鈕。

對話裡還可以：

- **從這裡重來**：滑過自己的訊息，開一個保留之前內容的新對話，原本的不變。Claude Code 還能把它改過的檔案一起還原，會先列出檔案。Antigravity 不支援。
- **分出新對話**：在對話或分頁上按右鍵，用同一段內容試另一種做法。兩個對話共用同一個資料夾。
- **`/btw 問題`**：順便問一下，不打斷工作，也不留在對話裡。Claude Code 與 Codex 可用。
- **改名與封存**：在對話上按右鍵。Claude Code 的新對話會自動取標題，可以在設定關閉。封存的對話有新內容時會自動回來。
- **變更上的留言**：在「變更」點行號寫意見，再一起放進對話的輸入框。
- 輸入框下方會顯示對話容量，以及需要登入或連不上的外部工具；AI 有列待辦時會顯示進度。

檔案會開在分頁裡：單擊是暫時分頁，會被下一個檔案取代；雙擊則固定下來。分頁右上角的按鈕能在另一側並排開啟。Markdown、SVG 與網頁（`.html`、`.htm`）檔案可以切換「預覽」。Markdown 的預覽不會載入網路上的圖片，也不會執行檔案裡的 HTML。

網頁的預覽會執行它的 JavaScript，也可以連網；專案裡的 CSS、圖片和程式會一起載入，改變後會自動更新，這時會回到網頁的開頭，填到一半的內容會消失。網頁要連到外面的網站時，Tandra 會先問你，再用瀏覽器開啟。網頁在隔離的框架裡，不能使用 Tandra 的功能，也讀不到專案外的檔案和名稱以 `.` 開頭的檔案（例如 `.env`）。但它能讀取專案裡的 JavaScript、CSS 和圖片，並傳到網路上，所以請不要預覽來路不明的網頁。限制：`localStorage` 的內容不會保存，cookie 與 `alert` 等對話框、新視窗、下載沒有作用，用路徑切換頁面的單頁應用程式可能無法運作，讀取專案裡的 JSON 也會被擋下；這些情況請改用瀏覽器開啟。

AI 在聊天裡提到檔案時，常只寫檔名或路徑的後半段。點下去時，Tandra 會從它用過的檔案、它所在的資料夾和整個專案裡找：只有一個就直接開啟；有好幾個，或和 AI 寫的完整路徑不同時，就讓你選；都沒有時會在聊天裡說明。資料夾會在檔案總管顯示。

文字檔可以直接修改，按 `Ctrl+S` 儲存，`Ctrl+F` 搜尋。還沒儲存的內容會留著，關閉分頁前會先問你。如果檔案在你修改期間被 AI 或其他程式改過，儲存時會請你選擇，不會直接覆蓋。

按 `Ctrl+K`（macOS 是 `⌘K`）或左側欄的「搜尋」，可以找專案、任務、所有專案的對話、目前專案的檔案與常用動作；搜尋框在視窗上方，用方向鍵選擇、`Enter` 開啟、`Esc` 關閉；還沒輸入時，先列出等你處理的事、執行中的對話（最多 5 個）和最近的對話。焦點在終端機裡時，按鍵會交給終端機。檔案、任務和對話列表上方也能篩選。對話還有未完成的工作時，標題旁會有小圓環與「2/5」：開著的對話看它自己的待辦清單，其他的看它派出或正在做的任務；按「未完成」只顯示這些。

「變更」裡的程式碼依語言上色，圖片會並排顯示修改前後。差異上方的按鈕可以跳到上一處或下一處改動、切到上一個或下一個變更的檔案，或直接編輯那個檔案。專案資料夾和往下四層以內的子資料夾如果有 git repository，會分開列出。

清單在顯示時約每 2 秒更新一次，沒有顯示時約每 5 秒更新一次數量；視窗沒有焦點時更久。按「重新整理」、回到視窗，或聊天裡的 AI 做完一回合時，會立刻更新。

「變更」清單下方的「歷史」用線圖列出 commit、分支與合併：

- 預設顯示所有本機分支和它們對應的遠端分支，可以改成只看目前分支。空心圓點是目前所在的 commit。每次列出 50 筆，按「載入更多」繼續。
- 點一個 commit 會開分頁，顯示完整訊息、作者、時間和改過的檔案，再點檔案看差異。合併的 commit 是和第一個上層 commit 比較。
- 有好幾個 repository 時各有自己的歷史，預設收合。專案只是大 repository 裡的一個資料夾時，列出的是整個 repository 的歷史。
- 只能看，不能切換分支、合併或復原。遠端分支是上次 fetch 時的狀態，Tandra 不會自己連線。

聊天視窗會啟動你電腦上已安裝並登入的官方程式，Tandra 不會讀取你的登入資料。

- 用量算在你自己的訂閱或 API 金鑰上，新對話一律以自動模式（auto）開始，一般操作由工具自己判斷，不逐項問你。模型不支援自動模式時，維持它原本的詢問方式。
- 輸入框下方可以改模型、思考強度和權限。模型和思考強度會依工具分別記住，下次的新對話沿用；權限只影響這個對話。接續以前的對話時不會更動。完全跳過詢問的模式不在選單裡。
- 如果環境變數裡有 `ANTHROPIC_API_KEY`，Claude Code 會改用金鑰計費。
- AI 需要許可時，聊天裡會出現「允許」和「拒絕」。Claude Code 還有「拒絕並說明…」，可以直接告訴它改成怎麼做；Codex 與 Antigravity 沒有提供這個功能。Tandra 自己的工具會直接放行。
- AI 超過 20 秒還沒啟動時，聊天裡會提醒你，並可展開最近的錯誤輸出。Tandra 不會因此中斷它。
- 第一次使用某個工具前，先在「設定」的「連接」按「連接」，完成登入。GitHub 也在這裡連接。
- 「設定」的「MCP 與 skills」列出三家 AI 在所有專案都能用的 MCP 伺服器與 skills，可以新增、修改、停用、刪除，或複製給另一家。寫入設定前會先讓你看過並備份原檔；金鑰一律顯示成 `••••`。新增 skill 可以用資料夾或 GitHub 網址，安裝前先看得到內容。
- Claude Code 在聊天視窗裡不會詢問是否信任資料夾，請只加入你信任的專案。
- 同一個對話不要同時在別的地方繼續，例如 VS Code 外掛。
- 輸入 `@` 可以挑選專案裡的檔案。按迴紋針、拖曳檔案進來，或直接貼上圖片，都能附加檔案。圖片以外的檔案不能用貼上的。
- AI 忙碌時送出的訊息會先排隊，做完目前的事後依序送出。按「立即插入」會打斷 AI，馬上送出那一則。上一回合被停止或失敗時，排隊會暫停，由你決定何時繼續。
- AI 回完訊息後會列出可能的回覆，按下去只會填進輸入框，你可以改了再送。Claude Code 會另外提供它自己的建議，這會用到少量額度。
- 在 Windows 上，輸入框旁會顯示目前輸入的是中文還是英文。
- 訊息開頭打 `/` 會列出這個 AI 的指令與 skill，用上下鍵選擇，按 Enter 填入。`/goal 目標` 會讓 AI 持續工作到目標完成；Codex 會顯示目標與進度，可以暫停或清除。清單由各家程式提供，只能在終端機使用的指令不會列出。
- Codex 的模型支援時，可以打開「∞ 持續模式」，或輸入 `/persistent 目標`。AI 會長時間工作，中間自己休息；休息時傳訊息會立刻收到。它可能消耗多很多用量，所以只對目前的對話有效，不會帶到新對話。
- 連續的步驟會收合成一行，點一下就能展開。對話裡提到的本機檔案可以點開，每則訊息和每個程式碼區塊都能一鍵複製。

「通知」由上到下是「等你處理」、「執行中」（平常收合）和「最近」，涵蓋已加入專案裡的 AI，包含在 VS Code 或各家桌面 app 裡執行的。AI 的狀態有三種：

- **等你回覆**：AI 需要你核准或回答才能繼續。側邊欄的專案、對話列表和聊天分頁也會標示，直到你回覆為止。
  - 在 Tandra 的聊天裡，AI 只用文字提問也算：依最後一段有沒有問號判斷，偶爾會誤判。
  - 派工停下來卻沒有結果時也會標示。已經有結果的派工，最後用問句結尾不算。
- **執行中**，以及**已停下**：這一輪已經做完。已停下的不列在「通知」。
- Claude Code 的狀態來自官方指令 `claude agents --json`，Codex 與 Antigravity 的狀態來自它們在本機的紀錄。Tandra 只讀取，不會更改設定。
- Codex 要求核准時，在它的桌面 app、VS Code 擴充和終端機裡都會顯示「等你回覆」。核准後如果指令要跑比較久，約 10 秒內才會變回「執行中」。在 Tandra 以外，只看得到「要求提高權限的指令」這一種核准。設定為自動審查（`auto_review`）時由 Codex 自己決定，不會顯示「等你回覆」。
- 做到一半就被強制關掉的 Antigravity，最多會顯示「執行中」一小時。macOS 和 Linux 上的 Codex 在下次啟動前也可能這樣。
- 超過一小時沒有寫入紀錄的 Codex 對話不會顯示狀態，即使它還在等你回覆。
- Antigravity 等你回覆超過一小時，就不再列出。

在 Tandra 的聊天裡，「等你處理」會附上 AI 問了什麼，不用逐一點進去；這段文字不會存下來。

任務等你允許、等你回答，或派工失敗停下時，也會列在「等你處理」，點一下就開啟那個任務。處理完就自動消失。

「最近」裡，同一個對話只留最新一則。派工成功完成時沒有提示音、系統通知和未讀數字，每個專案合併成一行「派工完成 N 項」，展開就能看是哪些任務；新的完成時，超過 24 小時的會移除。派工失敗、停下來等你，或驗收退回工作時，照常通知；你自己停止的不會。最近 50 則在重新開啟後仍會保留。

Tandra 在背景時，對話需要你處理或已完成，會跳出系統通知並播放提示音，兩者都能在設定關閉，喇叭與耳機各有音量；「等你處理」、「完成」、「失敗」各有 20 個音效可以選擇與試聽。通知會寫出是哪個專案的哪個對話，以及 AI 回覆的開頭或它問的問題；在 Tandra 以外執行的 AI 只寫狀態。在 Windows 上點系統通知會帶出 Tandra 並開啟那個對話或任務；Tandra 關閉後，留在通知中心的舊通知就不會跳轉。macOS 與 Linux 請從「通知」開啟。

在「通知」右上角可以開啟「請勿打擾」，選 30 分鐘、1 小時、4 小時、自訂時間，或直到你關閉。期間沒有提示音和系統通知，通知清單照常更新。

在 Windows 上，Tandra 會依目前的輸出裝置選擇喇叭或耳機音量。裝置類型由驅動程式提供，有些 USB 耳機會自稱喇叭；這時在「設定 → 通知 → 輸出裝置」選「耳機」，之後會記住。macOS 與 Linux 請在同一處自己切換。

聊天的輸入框上方會顯示 AI 正在執行、等你回覆，或背景還有工作在執行。**子代理與背景工作**也列在這裡，點一下可以看它的過程和輸出，結束後仍然可以看：

- Claude Code：子代理和背景指令都可以個別停止。重新打開以前的對話時，也看得到當時的子代理。
- Codex：子代理可以個別停止，背景指令目前只能查看，還不能停止。重新打開以前的對話時，也看得到當時的子代理。
- Antigravity：沒有提供這些資訊，所以不會顯示。

子代理需要許可時，聊天裡會問你，並標明是哪一個子代理，主對話已經回覆完也一樣。

總覽的**開啟中的 PR** 會列出各專案在 GitHub 上還沒合併的 PR，專案裡的「PR」分頁只列出該專案的。點一下會在瀏覽器開啟。

- 需要安裝 [GitHub CLI](https://cli.github.com)，並用 `gh auth login` 登入。Tandra 只執行 `gh pr list`，不會讀取你的登入資料。
- 畫面開著時每 5 分鐘更新一次，在專案裡按重新整理會立刻更新；讀取失敗時保留上次的列表，1 分鐘後再試。每個專案最多列出 50 個。
- 如果 `gh` 用的權杖沒有權限讀取檢查結果，仍會列出 PR，只是不顯示檢查是否通過。
- 不支援 GitLab 等其他服務。

**交接**有兩種方式，都會開啟新的聊天，自動讓下一個 AI 接手：

- 在任務裡按「交接給」：按下後立即送出，依最新的交接內容接手。如果任務仍在等你回覆，接手的 AI 會先確認問題是否已解決，還沒解決就保留「等你處理」並問你。
- 在聊天下方按「交接…」：先由目前的 AI 寫下交接，再啟動下一個。
  - Tandra 會核對交接是不是由這個對話寫下。無法確認時會列出任務讓你選，選擇之前不會啟動任何 AI。舊版 `tandra-mcp` 不支援核對，請依[自動更新](#自動更新)重新安裝。

工具啟動失敗時，還沒送達的訊息會留在輸入框，按「重新連線」後由你決定要不要再送。

「用量限制」顯示各訂閱用掉多少、何時重設。數字由各家的官方工具提供，Tandra 不讀取登入憑證，也不消耗額度：

- 開著總覽時自動查詢，每 10 分鐘更新一次，也可以隨時按更新。
- Antigravity 的官方沒有明確允許其他程式定期呼叫它的指令。介意的話，請不要在 PATH 裡安裝 `agy`。

「統計與帳單」有兩部分：

- **統計**：各專案與各 AI 完成的任務數，以及任務處於「進行中」的時間。
- **AI 帳單**：依這台電腦上的 Claude Code、Codex 與 Antigravity 紀錄，估算 token 如果按 API 單價計費要多少錢。僅供娛樂，不是真實帳單。只存 token 數、模型名稱、資料夾與紀錄檔的路徑，以及避免重複計算的識別碼，不存對話內容，也不會上傳。
  - 帳單以曆月計算，每月 1 日 00:00（電腦的時區）開始新的一期。舊月份會保留，可以從右上角的選單切換。
  - 每月總數存在 Tandra 的資料夾（`tokens.db`），工具清掉舊紀錄後仍會保留。開始使用前就已清掉的紀錄無法計算。
  - 依專案分段並附小計，再依工具與模型系列（例如 Claude Opus）列出各版本。
  - 單價可以自行修改。單價表裡沒有價格的模型標示「未定價」，不計入合計。
  - 按「分享」可以把帳單複製成圖片或存成 PNG。預設以「專案 1」代替專案名稱，要顯示請自行勾選。Tandra 不會上傳圖片。
  - Antigravity 的紀錄格式沒有公開說明，Tandra 會檢查數字加總是否吻合，不吻合的對話不計入，不會猜測。

點進專案可以看檔案、看 git 變更、看任務與交接內容、看過去的 AI 對話，可以直接和 Claude Code、Codex、Antigravity 聊天，下方則是終端機，預設收合。切換專案時，其他專案的終端機會繼續跑。右上角可以用 VS Code 或電腦上找到的其他編輯器與終端機開啟專案。

「新增專案」可以加入現有的資料夾，也可以建立全新專案。建立時可以選一個 AI 一起規劃：它會先問幾個問題，再把計畫寫進 README.md 並建立第一批任務，你同意之前不會寫程式。不選 AI 就只建立資料夾、README.md 和 git。

專案清單與 `tandra project list` 相同。在專案、任務、檔案、變更、預覽和終端機上按右鍵有更多功能，例如重新命名或刪除。從 Tandra 移除專案不會刪除資料夾。左側欄平常收合，滑鼠移過去就會展開，也可以固定。專案和上方的項目可以拖曳排序，也可以按右鍵上移、下移；專案能放進資料夾，上方的項目能隱藏，在「設定 → 外觀與配色」顯示回來。專案圖示會自動從專案裡找，也可以按右鍵自選；找不到時，可以選「用 AI 設計圖示…」，讓 Claude、Codex 或 Antigravity 畫 4 個來挑。建立全新專案時也能這樣設計圖示。左側欄下方的圓環是各家 AI 用量還剩多少。左下角的「設定」可以連接與管理各家 AI、調整通知，以及改語言、終端機字級和動畫。「外觀與配色」有 9 組配色，也能自選主色，還可以調整版面密度、圓角和介面字級。專案的「檔案、變更、任務、對話、PR」分頁顯示成圖示，可以拖曳排序，或按右鍵移動、隱藏；設定裡可以改成一律顯示文字。

關閉時不會無聲中斷工作：

- 關閉還在工作的對話分頁時，可以選擇停止，或讓它在背景繼續。背景的對話從「通知」的「執行中」找回，做完一段時間後會自動結束。
- 關閉還有程式在執行的終端機，或在有工作進行時關閉視窗、更新 Tandra，都會先問你。用 `⌘Q` 結束 macOS 版時不會詢問。
- 沒送出的訊息和排隊中的訊息會留在這台電腦。重新開啟 Tandra 後，分頁會恢復，但 AI 不會自動啟動，要點對話的分頁或按「繼續這個對話」才會接續。排隊的訊息也要你按下才送出。

只用鍵盤時：

- 終端機裡的 Tab 會交給程式，用來補全。按 `Ctrl+Shift+↑` 離開到終端機的分頁，按 `Ctrl+Shift+↓` 或在分頁上按 Enter 回到同一個終端機。終端機上方也有提示。
- 焦點在文件分頁上時，用左右鍵、Home、End 切換。關閉後焦點會移到相鄰的分頁。

## 自動派工

讓一個 AI 把任務派給另一個 AI：Tandra 排隊、啟動聊天，做完後請原派工者驗收，你不用在中間傳話。只有桌面介面開著時才會執行。

### 開始使用

1. 照[自動更新](#自動更新)更新 Tandra 並重啟 agent，舊版沒有派工工具。從原始碼編譯的人，指令、`tandra-mcp` 與桌面介面都要重新編譯。
2. 對任一個 AI 說明要派什麼，例如：
   - 「用 tandra 把任務 #3 派給 Codex。」
   - 「建兩個任務：API 派給 Codex，說明文件派給 Antigravity，文件要等 API 完成。」
3. 在專案的「任務」分頁點開任務，按「允許」。

「任務」分頁上方的**自動派工**開關預設關閉，每個專案各自設定：

- 開啟後，新的派工不用你允許就會開始；之前已經在等你允許的，仍然要按「允許」。AI 可以接著派工，會持續消耗額度。
- 關閉後，還沒開始的派工都退回等你允許。執行中的不受影響，它做完後的驗收也照常開始；要停下請按「停止」。
- 允許一筆派工，包含它做完後的那次驗收。

同一個 AI 一次只做一筆（跨專案也是），不同的 AI 可以同時做。有依賴的派工，要等那些任務完成才開始；派過工的任務還要驗收通過。派工在背景分頁開啟聊天，不會搶走你正在看的畫面，AI 需要許可時一樣在聊天裡問你。

### 狀態

| 狀態 | 意思 |
| --- | --- |
| 等你允許 | 按「允許」才會開始 |
| 排隊中 | 等這個 AI 有空，或等依賴完成；有人把任務改成「進行中」或「等你處理」時，也會停在這裡。驗收則會等任務是「完成」才開始 |
| 執行中 | AI 工作中，包含背景工作 |
| 等你回覆 | AI 在等你回答；或回合結束了但任務還沒完成，請在聊天裡接著說 |
| 已完成 | 這次執行結束 |
| 失敗 | 出錯、被停止、聊天關閉或無法啟動（例如沒安裝那個 AI），任務裡寫著原因 |
| 已中斷 | 執行到一半，桌面 app 被關掉或重新載入 |
| 已取消 | 不會再執行 |

停止、失敗或中斷時，如果任務已經完成（驗收則是已經有結果），會記為「已完成」；完成的工作照常驗收。

做完後由原派工者用新的對話驗收，狀態前面會多「驗收：」。結果是**通過**或**退回**；退回的任務回到待辦，原因寫成給執行者的交接，不會自動重派。

驗收開始前，你可以在執行者的聊天裡繼續修改。任務不是「完成」時，驗收會先等著，也不能通過；任務再次完成後才會開始。

### 按鈕

| 按鈕 | 作用 |
| --- | --- |
| 允許 | 讓等待中的派工開始排隊 |
| 取消 | 放棄還沒開始、失敗或中斷的派工 |
| 停止 | 停掉執行中的工作，記為失敗（任務已完成，或驗收已有結果時除外） |
| 開啟對話 | 看這筆派工的聊天，可以直接接手 |
| 重試 | 失敗或中斷後再排隊一次。別的 AI 正在處理這項任務時不會出現 |
| 通過 | 你自己驗收。任務已完成但沒通過時出現：例如還沒驗收、被退回，或執行後來失敗、中斷、取消。通過之前，依賴它的任務會一直等 |

- 「停止」與「開啟對話」只在執行這筆派工的視窗出現。
- 按「停止」或聊天裡的停止，都會結束那個聊天的工具。聊天還留在畫面上，可以重新連線。
- 開始新的一次之前，Tandra 會先結束同一個視窗裡上一次的工具。你在終端機接續的對話，Tandra 不知道，也不會結束。
- 派工還沒開始時按「交接給」，會先取消派工；執行中不能交接。排隊時任務被交接給別的 AI，輪到它時也會取消。

### 已知限制

- 驗收是原派工者的**新對話**，看不到原本的對話，需要的資訊要寫在任務與交接裡。
- 同時執行的 AI 共用同一個資料夾。會改到相同檔案的任務，請設成依賴。
- 每個專案最多 20 筆未結束的派工。
- 視窗長時間隱藏時，啟動可能稍慢。
- 按「重新啟動並更新」會關閉聊天，執行中的派工會變成「已中斷」，重新開啟後可以按「重試」。

設計細節見[自動派工設計](docs/superpowers/specs/2026-12-25-auto-dispatch-design.md)。

## 指令

```sh
tandra context                          # 未完成任務（完整說明）、最近的交接與決定
tandra project list
tandra task add "修正登入" --desc "說明"
tandra task list --all                  # 包含已完成的任務
tandra task show 1                      # 一件任務的說明、完成條件、最近的交接與進度
tandra task update 1 --status waiting   # todo、in_progress、waiting、done
```

清單會在狀態後面標出 `[已暫停]` 或 `[你已暫停]`。標題裡的換行等控制字元會寫成 `\n` 這樣的文字，所以一件任務一定只占一行。已暫停的任務要在桌面版的任務頁按「繼續」，才能改成進行中。

語言依序取自 `--lang`、`TANDRA_LANG`、系統語系，可用 `zh-TW` 或 `en`。

## 資料存放位置

紀錄存在使用者資料夾的 `tandra.db`（SQLite），不會寫進你的 repo。Tandra 自己只會連到 GitHub 檢查和下載更新，可以在設定關閉，也不會把登入憑證寫進紀錄；PR、用量和聊天是透過你已安裝的官方工具連線。

| 系統 | 位置 |
| --- | --- |
| Windows | `%USERPROFILE%\.tandra` |
| macOS | `~/Library/Application Support/tandra` |
| Linux | `~/.local/share/tandra` |

Windows 版不放在 AppData，因為 Windows 會替 Claude 桌面 app 這類封裝程式另存一份私有檔案，紀錄就無法共用。舊版放在 `%APPDATA%\tandra\data` 的紀錄，會在第一次執行新版時自動複製過來，舊檔會保留。更新時若有 agent 沒關，它之後的紀錄會寫進舊檔，新版看不到。

設定 `TANDRA_DATA_DIR` 可以改用其他資料夾。指令列與 agent 啟動的 MCP server 必須看到相同的值。

## 從原始碼編譯

這樣編譯的版本不會自動更新。

### 前置需求

| 需要 | 用途 | 安裝連結 |
| --- | --- | --- |
| Git | 下載原始碼 | [git-scm.com](https://git-scm.com/downloads) |
| Rust 最新穩定版 | 編譯 | [rustup.rs](https://rustup.rs/) |
| C++ 編譯工具 | 編譯內建的 SQLite | 見下方各系統說明 |

**Windows**

1. 安裝 Git。
2. 從 [rustup.rs](https://rustup.rs/) 下載並執行 `rustup-init.exe`。
3. 如果它說缺少 Visual C++ 工具，選擇自動安裝。這會安裝 Visual Studio Community，個人使用免費。
4. 其他選項用預設值，完成後關掉終端機再重新開啟。

想自己安裝 C++ 工具的話，從 [Visual Studio 下載頁](https://visualstudio.microsoft.com/downloads/)取得安裝程式，勾選「使用 C++ 的桌面開發」。細節見 [rustup 的 Windows 說明](https://rust-lang.github.io/rustup/installation/windows-msvc.html)。

**macOS**

```sh
xcode-select --install   # Git 與 C++ 編譯工具
```

接著依 [rustup.rs](https://rustup.rs/) 首頁的指令安裝 Rust，再重新開啟終端機。

**Linux（Debian、Ubuntu）**

```sh
sudo apt install build-essential curl git
```

接著依 [rustup.rs](https://rustup.rs/) 首頁的指令安裝 Rust，再重新開啟終端機。

**確認**：下面兩個指令都要顯示版本號。

```sh
git --version
cargo --version
```

### 指令與 MCP server

```sh
git clone https://github.com/lancepokaiwang/tandra.git
cd tandra
cargo install --locked --path crates/tandra-mcp
cargo install --locked --path crates/tandra-cli
```

兩個都要裝：`tandra` 是你用的指令，`tandra-mcp` 由 agent 啟動。它們會裝在同一個資料夾（預設是 `~/.cargo/bin`），`tandra setup` 靠這點找到 `tandra-mcp`。

確認安裝成功：

```sh
tandra --version
```

### 桌面介面的編譯

除了[前置需求](#前置需求)，還需要：

| 需要 | 用途 | 安裝連結 |
| --- | --- | --- |
| Node.js 24 以上 | 編譯介面 | [nodejs.org](https://nodejs.org/) |
| `claude`、`codex`、`agy` 指令 | 只需要你會用到的 | [Claude Code](https://code.claude.com/docs)、[Codex](https://learn.chatgpt.com/docs)、[Antigravity](https://antigravity.google/download) |
| VS Code | 選用，修改檔案 | [code.visualstudio.com](https://code.visualstudio.com/) |

- **Windows**：需要 WebView2，Windows 11 已內建。
- **Linux（Debian、Ubuntu）**：

  ```sh
  sudo apt install libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  ```

在 `tandra` 資料夾裡編譯：

```sh
cd apps/desktop
npm ci
npm run tauri build -- --no-bundle
```

第一次需要幾分鐘。完成後，執行檔在 `tandra` 資料夾的 `target/release/tandra-desktop`（Windows 是 `target\release\tandra-desktop.exe`），可以直接執行或建立捷徑。

### 更新從原始碼編譯的版本

先完全關閉所有 agent。還在執行的 agent 用的是舊版，Windows 也無法覆寫執行中的 `tandra-mcp`。再到 `tandra` 資料夾執行：

```sh
git pull
cargo install --locked --path crates/tandra-mcp
cargo install --locked --path crates/tandra-cli
```

## 發佈新版

1. 改根目錄 `Cargo.toml` 的 `version`，執行 `cargo check` 更新 `Cargo.lock`，合併到 `main`。
2. 推標籤，例如 `git tag v0.2.0`，再 `git push origin v0.2.0`。標籤和版本不符時會失敗。
3. 等 GitHub Actions 的 Release 全部成功，再到 Releases 檢查草稿，按下發佈。發佈後使用者才會收到更新。只有部分成功時不要發佈。

打包需要 repo 的 secrets `TAURI_SIGNING_PRIVATE_KEY` 與 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。私鑰和密碼請另外備份：遺失後，已安裝的 Tandra 不會接受之後的更新，使用者必須重新手動安裝。

在本機打包（在 `apps/desktop` 執行，需要同名的環境變數）：

```sh
node scripts/bundle-programs.mjs
npm run tauri build -- --config src-tauri/tauri.release.conf.json
```

## 開發

```sh
cargo test
cargo clippy --all-targets -- -D warnings
```

桌面介面（需要先執行 `npm ci`）：

```sh
cd apps/desktop
npm test
npm run tauri dev                # 開發模式
npm run build                    # 編譯下面的 Rust 程式前需要
cargo test -p tandra-desktop
```

## 授權

[MIT](LICENSE)

Claude、Codex 和 Antigravity 的圖示取自 [Lobe Icons](https://github.com/lobehub/lobe-icons)（MIT 授權），商標屬於各公司所有。
