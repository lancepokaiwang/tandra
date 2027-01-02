import type { IconName } from './components/Icon'
import type { Language } from './i18n'
import type { PlaceId, TabId } from './sidebar'

export type SettingsPage = 'general' | 'looks' | 'accounts' | 'extensions' | 'records' | 'notices' | 'terminal' | 'updates'
/** Where a part of the help can lead. */
export type Go = { place: PlaceId } | { tab: TabId } | { settings: SettingsPage }
export type Part = { id: string; title: string; text: string; go?: Go }
export type Topic = { id: string; icon: IconName; title: string; parts: Part[] }

/** The parts that have every word, in their topics. Without a word it is nothing. */
export function topicsFor(topics: Topic[], query: string): Topic[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  return topics.flatMap((topic) => {
    const parts = topic.parts.filter((part) => {
      const all = `${topic.title}\n${part.title}\n${part.text}`.toLowerCase()
      return words.every((word) => all.includes(word))
    })
    return parts.length > 0 ? [{ ...topic, parts }] : []
  })
}

/** What stands in quotes is the name of something in the window. A test checks that. */
const en: Topic[] = [
  {
    id: 'projects',
    icon: 'folder',
    title: 'Projects',
    parts: [
      { id: 'add-project', title: 'Add a project', text: 'A project is a folder on this computer. Use “Add project” at the bottom left to add one that exists or to make a new one. For a new one, an AI can plan it with you first. Removing a project from Tandra does not delete its folder.' },
      { id: 'overview', title: 'See everything at once', text: 'The overview shows the tasks of all projects, what waits for you, open PRs and how much of each subscription is used. Drag its parts to move them, and pull the lower right corner to resize them.', go: { place: 'overview' } },
      { id: 'order', title: 'Put projects in order', text: 'Drag a project, or right-click it, to move it or to put it into a folder. There you can also choose its icon and rename it, and if it has none, an AI can design one. The sidebar opens under the mouse, and the pin at its top keeps it open.' },
      { id: 'files', title: 'Read and change files', text: 'One click opens a file in a temporary tab, and a double click keeps the tab. Text files can be changed right there. If an AI has changed the file meanwhile, you choose what to keep.', go: { tab: 'files' } },
      { id: 'changes', title: 'Look at changes', text: 'Here is what has changed in git, also in repositories inside the folder. Click a line number to write a comment, and put all comments into a chat together. The buttons above a change lead to the next place or the next file, or open the file to edit it. Below is the history: a graph of the commits and branches, where a click on a commit shows what it changed.', go: { tab: 'changes' } },
      { id: 'pulls', title: 'Open PRs', text: 'PRs come from GitHub with the program gh. Connect GitHub in the settings first.', go: { settings: 'accounts' } },
    ],
  },
  {
    id: 'chats',
    icon: 'chat',
    title: 'Chats',
    parts: [
      { id: 'new-chat', title: 'Start a chat', text: 'Open a project and choose Claude Code, Codex or Antigravity, or press “New chat” above the list of chats. Tandra starts the official program with your own sign-in. The usage counts on your subscription or API key.', go: { settings: 'accounts' } },
      { id: 'old-chats', title: 'Go on with an earlier chat', text: 'The list has the chats of all three AIs in this folder, also those from a terminal or VS Code. Do not use the same chat in two places at once.', go: { tab: 'conversations' } },
      { id: 'write', title: 'Files, commands and side questions', text: 'Type @ to choose a file of the project and / for commands and skills. Pictures can be pasted. /btw asks something aside without disturbing the work, in Claude Code and Codex.' },
      { id: 'queue', title: 'Write while the AI works', text: 'Your message waits until the AI is done with its turn. You can also insert it at once, which interrupts the AI.' },
      { id: 'again', title: 'Try another way', text: 'Point at your own message and use “Start again from here” (Claude Code and Codex), or right-click a chat and use “Continue in a copy”. Both open a new chat and leave the old one as it is. All of them work in the same folder.' },
      { id: 'general-chats', title: 'Chat without a project', text: 'For questions that belong to no project. Files of these chats are in a folder of Tandra.', go: { place: 'chats' } },
      { id: 'terminal', title: 'Use a terminal', text: 'The terminal is at the bottom of each project. It goes on when you change to another project.' },
      { id: 'words', title: 'Find what was said', text: 'In the chats of a project, type at least two characters and press “Search text” or Enter. It reads the chats of Claude Code and Codex on this computer at that moment and keeps nothing. Antigravity and chats that are archived in Codex are not included.', go: { tab: 'conversations' } },
      { id: 'cloud', title: 'Claude in the cloud', text: 'In the chats of a project, “Cloud…” takes a chat of Claude in the cloud back to this computer, or sends work there. Tandra cannot list the chats in the cloud. It only remembers what was sent from here.', go: { tab: 'conversations' } },
    ],
  },
  {
    id: 'tasks',
    icon: 'task',
    title: 'Tasks and dispatch',
    parts: [
      { id: 'shared', title: 'One list for all AIs', text: 'Claude Code, Codex and Antigravity read and write the same tasks, handoffs and decisions. For this they need the shared records, which you set up once.', go: { settings: 'records' } },
      { id: 'diagnose', title: 'When something does not work', text: 'In the settings, “Shared records” has “Check tools and programs”. It shows which programs and versions are used, and gives you a report without your personal folders to copy.', go: { settings: 'records' } },
      { id: 'hand-over', title: 'Hand a task over', text: 'Open a task and choose an AI next to “Hand over to”. A new chat starts and goes on from the latest handoff.', go: { tab: 'tasks' } },
      { id: 'dispatch', title: 'Let one AI give work to another', text: 'Ask an AI in a chat to dispatch a task. It then waits for your permission in the list of tasks. With “Automatic dispatch” it starts without asking. When the work is done, the AI that gave it reviews it.', go: { tab: 'tasks' } },
      { id: 'pause', title: 'Pause a task', text: 'A paused task has a reason and is not dispatched until you press “Resume”. An AI that is working on it now is not stopped.', go: { tab: 'tasks' } },
      { id: 'checklist', title: 'Say when a task is done', text: 'Write a “Checklist” with one item per line when you add or edit a task. You and the AIs tick the items off. “Part of” and “To be done first” can be changed there too.', go: { tab: 'tasks' } },
      { id: 'notes', title: 'Project notes', text: 'Below the tasks are the “Project notes”: how to build the project, its rules and known traps. The AIs write them and read them at the start of later chats. You can add, change and delete them.', go: { tab: 'tasks' } },
    ],
  },
  {
    id: 'schedules',
    icon: 'clock',
    title: 'Schedules',
    parts: [
      { id: 'schedule', title: 'Let an AI work at a certain time', text: 'Use “New schedule” to choose the project, the AI, the time and what to do. It opens a new chat then. Tandra has to be open, and a time that was missed by more than 10 minutes is skipped. So is a time at which the last chat still works, or waits for your permission or choice.', go: { place: 'schedules' } },
      { id: 'reminder', title: 'Come back to a chat later', text: 'Say it in the chat, for example "look again in ten minutes", or type /schedule. The message comes back into the same chat. The AI asks you once whether it may do this.' },
      { id: 'foreign', title: 'Schedules of the other apps', text: 'Schedules that the Codex and Claude apps keep on this computer are listed, too, but you change them in those apps.', go: { place: 'schedules' } },
      { id: 'cloud-schedules', title: 'Schedules in the cloud', text: 'Those of Claude run even when the computer is off. Tandra cannot list them, so use the button at the end of the page “Schedules” to see them on the web.', go: { place: 'schedules' } },
    ],
  },
  {
    id: 'extensions',
    icon: 'spark',
    title: 'MCP and skills',
    parts: [
      { id: 'servers', title: 'MCP servers', text: 'An MCP server gives an AI more tools. Add one here and choose for which AIs, switch it off or delete it. You see what will be written first, and the old file is kept. Keys are always hidden.', go: { settings: 'extensions' } },
      { id: 'skills', title: 'Skills', text: 'A skill is a folder with instructions for a certain kind of work. Add one from a folder or from GitHub, and read it before you install it.', go: { settings: 'extensions' } },
      { id: 'restart', title: 'After a change', text: 'Chats that are open keep what they had. Start a new chat to use a new server or skill.' },
    ],
  },
  {
    id: 'notices',
    icon: 'bell',
    title: 'Notifications and usage',
    parts: [
      { id: 'waiting', title: 'See who needs you', text: 'What needs you is at the top until it is settled, then the AIs at work and what was done last, also in VS Code and in the apps of the AIs. Dispatched tasks that went well make no noise and are one line for each project.', go: { place: 'notices' } },
      { id: 'sound', title: 'Messages and sound', text: 'While Tandra is in the back, the system tells you when a chat needs you or is done. On Windows, a click on the message opens the chat. You can choose one of 20 sounds for each moment, or switch both off.', go: { settings: 'notices' } },
      { id: 'quiet', title: 'Do not disturb', text: 'Press “Do not disturb” at the top of “Notifications” and choose for how long no sound and no message should come. A line at the top of every page says until when, and ends it with one click. The list goes on, so you miss nothing.', go: { place: 'notices' } },
      { id: 'usage', title: 'What is left of your subscriptions', text: 'The rings at the bottom of the sidebar show it for each AI. The numbers come from the official programs.', go: { place: 'overview' } },
      { id: 'bill', title: 'Statistics and bill', text: 'How many tasks were done, and what the tokens would cost at API prices. The bill is only for fun, and nothing is uploaded.', go: { place: 'report' } },
    ],
  },
  {
    id: 'looks',
    icon: 'palette',
    title: 'Look',
    parts: [
      { id: 'colors', title: 'Colors', text: 'Choose light or dark, one of nine color themes, or your own color.', go: { settings: 'looks' } },
      { id: 'size', title: 'Size and spacing', text: 'Text size, spacing and corners can be changed separately.', go: { settings: 'looks' } },
      { id: 'hide', title: 'Hide what you do not need', text: 'Right-click an entry at the top of the sidebar, or a tab of a project, to hide or move it. The settings bring it back.', go: { settings: 'looks' } },
    ],
  },
  {
    id: 'keys',
    icon: 'code',
    title: 'Keyboard',
    parts: [
      { id: 'key-search', title: 'Ctrl+K', text: 'Finds projects, tasks, chats, files, actions and this help. On a Mac it is ⌘K.', go: { place: 'search' } },
      { id: 'key-help', title: 'F1', text: 'Opens this help. In a terminal the key belongs to the program that runs there.' },
      { id: 'key-chat', title: 'Enter and Shift+Enter', text: 'Enter sends the message, and Shift+Enter starts a new line.' },
      { id: 'key-file', title: 'Ctrl+S and Ctrl+F', text: 'Save the file, and search in it. On a Mac use ⌘ instead of Ctrl.' },
      { id: 'key-wrap', title: 'Alt+Z', text: 'In a file, breaks long lines or shows them as they are.' },
      { id: 'key-comment', title: 'Ctrl+Enter', text: 'Adds the comment that you write on a change. On a Mac ⌘Enter also works.' },
      { id: 'key-terminal', title: 'Ctrl+Shift+↑ and Ctrl+Shift+↓', text: 'Leave the terminal, and go back into it.' },
      { id: 'key-parts', title: 'Ctrl+B and Ctrl+`', text: 'Ctrl+B shows or hides the lists of the project, and Ctrl+` the terminals. On a Mac the first one is ⌘B, and the second one is also Ctrl+`.' },
      { id: 'key-settings', title: 'Ctrl+,', text: 'Opens the settings. On a Mac it is ⌘,.' },
      { id: 'key-tabs', title: 'Arrows and Delete in tabs', text: 'When a tab has the focus, ← and → go to the next one, Home and End to the first and the last one, and Delete closes it.' },
    ],
  },
]

const zh: Topic[] = [
  {
    id: 'projects',
    icon: 'folder',
    title: '專案',
    parts: [
      { id: 'add-project', title: '加入專案', text: '專案就是這台電腦上的一個資料夾。按左下角的「新增專案」，可以加入現有的資料夾，也可以建立新的。建立新專案時，可以請一個 AI 先和你一起規劃。從 Tandra 移除專案不會刪除資料夾。' },
      { id: 'overview', title: '一次看到所有專案', text: '總覽列出所有專案的任務、等你處理的事、開啟中的 PR，以及各訂閱的用量。區塊可以拖曳換位置，拉右下角改大小。', go: { place: 'overview' } },
      { id: 'order', title: '整理專案', text: '拖曳專案，或在專案上按右鍵，可以換順序或放進資料夾，也能選圖示、改名；沒有圖示時可以請 AI 設計。左側欄會在滑鼠移過去時展開，按上方的圖釘可以固定。' },
      { id: 'files', title: '查看與修改檔案', text: '單擊會開在暫時的分頁，雙擊會把分頁留下來。文字檔可以直接修改。如果 AI 同時改過同一個檔案，會先讓你選擇要保留哪一份。', go: { tab: 'files' } },
      { id: 'changes', title: '查看變更', text: '列出 git 裡的變更，包含子資料夾裡的 repository。點行號可以寫意見，再一起放進對話。差異上方的按鈕可以跳到下一處改動或下一個檔案，或直接編輯。下方的「歷史」用線圖列出 commit 與分支，點一個 commit 就能看它改了什麼。', go: { tab: 'changes' } },
      { id: 'pulls', title: '開啟中的 PR', text: 'PR 是用 gh 程式從 GitHub 讀取的，請先在設定連接 GitHub。', go: { settings: 'accounts' } },
    ],
  },
  {
    id: 'chats',
    icon: 'chat',
    title: '對話',
    parts: [
      { id: 'new-chat', title: '開始對話', text: '打開專案，選擇 Claude Code、Codex 或 Antigravity；也可以在「對話」列表最上方按「新對話」。Tandra 會用你自己的登入啟動官方程式，用量算在你的訂閱或 API 金鑰上。', go: { settings: 'accounts' } },
      { id: 'old-chats', title: '接續以前的對話', text: '列表有三家 AI 在這個資料夾的對話，包含在終端機和 VS Code 開的。同一個對話不要同時在兩個地方使用。', go: { tab: 'conversations' } },
      { id: 'write', title: '附加檔案、指令與順便問', text: '輸入 @ 可以選專案裡的檔案，輸入 / 會列出指令與 skill，圖片可以直接貼上。/btw 可以順便問問題，不會打斷工作，Claude Code 和 Codex 可用。' },
      { id: 'queue', title: 'AI 忙碌時也能寫', text: '訊息會先排隊，等 AI 做完這一輪再送出。你也可以立即插入，但會打斷 AI。' },
      { id: 'again', title: '試試另一種做法', text: '滑過自己的訊息，按「從這裡重來」（Claude Code 和 Codex 可用）；或在對話上按右鍵，選「分出新對話」。兩種都會開新對話，原本的不變。這些對話共用同一個資料夾。' },
      { id: 'general-chats', title: '不屬於專案的對話', text: '用來問和專案無關的問題。這些對話的檔案放在 Tandra 自己的資料夾。', go: { place: 'chats' } },
      { id: 'terminal', title: '使用終端機', text: '終端機在每個專案的下方。切換到別的專案時，它會繼續執行。' },
      { id: 'words', title: '搜尋說過的話', text: '在專案的「對話」分頁輸入至少兩個字，再按「搜內文」或 Enter。Tandra 會當場讀取這台電腦上的 Claude Code 與 Codex 對話，不會另外保存。不包含 Antigravity，以及在 Codex 裡封存的對話。', go: { tab: 'conversations' } },
      { id: 'cloud', title: 'Claude 雲端對話', text: '在專案的「對話」分頁按「雲端…」，可以把 Claude 的雲端對話接回這台電腦，或把工作送到雲端執行。Tandra 不能列出雲端對話，只會記得從這裡送出的。', go: { tab: 'conversations' } },
    ],
  },
  {
    id: 'tasks',
    icon: 'task',
    title: '任務與派工',
    parts: [
      { id: 'shared', title: '三家 AI 共用一份任務', text: 'Claude Code、Codex 和 Antigravity 會讀寫同一份任務、交接與決定。使用前要先設定一次共用紀錄。', go: { settings: 'records' } },
      { id: 'diagnose', title: '有東西不能用時', text: '「設定」的「共用紀錄」有「檢查工具與同步狀態」，會列出實際用到的程式與版本，也能複製一份去除個資的報告。', go: { settings: 'records' } },
      { id: 'hand-over', title: '交接任務', text: '打開任務，在「交接給」旁邊選擇 AI。它會開新的對話，依最新的交接內容繼續。', go: { tab: 'tasks' } },
      { id: 'dispatch', title: '讓 AI 派工給另一個 AI', text: '在對話裡請 AI 派工，任務列表就會等你允許。打開「自動派工」後，不用你允許就會開始。工作完成後，由派工的 AI 驗收。', go: { tab: 'tasks' } },
      { id: 'pause', title: '暫停任務', text: '暫停時要寫原因，按「繼續」之前都不會派工。正在執行的 AI 不會被中斷。', go: { tab: 'tasks' } },
      { id: 'checklist', title: '寫明怎樣才算完成', text: '新增或編輯任務時，可以在「完成條件」一行寫一項。你和 AI 都能勾選。「屬於」和「要先完成」也可以在編輯時再改。', go: { tab: 'tasks' } },
      { id: 'notes', title: '專案記事', text: '任務下方的「專案記事」記著怎麼建置、有哪些慣例和踩過的坑。AI 會寫，之後的對話開始時也會先讀。你可以新增、修改和刪除。', go: { tab: 'tasks' } },
    ],
  },
  {
    id: 'schedules',
    icon: 'clock',
    title: '排程',
    parts: [
      { id: 'schedule', title: '讓 AI 在指定時間工作', text: '按「新增排程」，選擇專案、AI、時間和要做的事，時間到就會開新對話。Tandra 必須開著，錯過超過 10 分鐘就會略過。上一次的對話還在工作，或在等你允許或選擇時，這一次也會略過。', go: { place: 'schedules' } },
      { id: 'reminder', title: '晚點再回到對話', text: '直接在對話裡說，例如說十分鐘後再看一次，或輸入 /schedule。時間到時，訊息會送回同一個對話。第一次會問你是否允許。' },
      { id: 'foreign', title: '其他應用程式的排程', text: 'Codex 與 Claude 應用程式存在這台電腦的排程也會列出，要修改請到原本的應用程式。', go: { place: 'schedules' } },
      { id: 'cloud-schedules', title: '雲端排程', text: 'Claude 的雲端排程在電腦關機時也會執行。Tandra 不能列出它們，請用排程頁最下面的按鈕到網頁查看。', go: { place: 'schedules' } },
    ],
  },
  {
    id: 'extensions',
    icon: 'spark',
    title: 'MCP 與 skills',
    parts: [
      { id: 'servers', title: 'MCP 伺服器', text: 'MCP 伺服器讓 AI 多一些工具可以用。你可以新增並選擇給哪幾家 AI，也能停用或刪除。寫入前會先讓你看過，並保留原本的檔案。金鑰一律隱藏。', go: { settings: 'extensions' } },
      { id: 'skills', title: 'Skills', text: 'Skill 是一個資料夾，裡面寫著某類工作的做法。可以從資料夾或 GitHub 新增，安裝前能先看內容。', go: { settings: 'extensions' } },
      { id: 'restart', title: '改完之後', text: '已經開著的對話會維持原樣。要用新的伺服器或 skill，請開新對話。' },
    ],
  },
  {
    id: 'notices',
    icon: 'bell',
    title: '通知與用量',
    parts: [
      { id: 'waiting', title: '看誰在等你', text: '等你處理的事列在最上面，處理完就消失；接著是執行中的 AI 和最近完成的對話，包含在 VS Code 和各家應用程式裡執行的。順利完成的派工不會出聲，每個專案合併成一行。', go: { place: 'notices' } },
      { id: 'sound', title: '系統通知與提示音', text: 'Tandra 在背景時，對話需要你或已完成就會通知。在 Windows 上點通知會打開那個對話。每種時機有 20 個音效可選，兩者也都可以關閉。', go: { settings: 'notices' } },
      { id: 'quiet', title: '請勿打擾', text: '在「通知」上方按「請勿打擾」，選擇要安靜多久，期間沒有提示音和系統通知。每一頁上方都會寫明到幾點，按「恢復通知」就能提早結束。清單照常更新，不會漏掉。', go: { place: 'notices' } },
      { id: 'usage', title: '訂閱還剩多少', text: '左側欄下方的圓環是各家 AI 的用量，數字來自官方程式。', go: { place: 'overview' } },
      { id: 'bill', title: '統計與帳單', text: '看完成了多少任務，以及 token 如果按 API 單價計費要多少錢。帳單只是好玩，不會上傳任何資料。', go: { place: 'report' } },
    ],
  },
  {
    id: 'looks',
    icon: 'palette',
    title: '外觀',
    parts: [
      { id: 'colors', title: '配色', text: '可以選淺色或深色、9 組配色，或自己挑主色。', go: { settings: 'looks' } },
      { id: 'size', title: '字級與間距', text: '介面字級、版面密度和圓角可以分開調整。', go: { settings: 'looks' } },
      { id: 'hide', title: '隱藏用不到的項目', text: '在左側欄上方的項目，或專案的分頁上按右鍵，可以隱藏或移動。要顯示回來請到設定。', go: { settings: 'looks' } },
    ],
  },
  {
    id: 'keys',
    icon: 'code',
    title: '快速鍵',
    parts: [
      { id: 'key-search', title: 'Ctrl+K', text: '搜尋專案、任務、對話、檔案、動作和這份說明。Mac 是 ⌘K。', go: { place: 'search' } },
      { id: 'key-help', title: 'F1', text: '開啟這份說明。在終端機裡，這個鍵會交給正在執行的程式。' },
      { id: 'key-chat', title: 'Enter 與 Shift+Enter', text: 'Enter 送出訊息，Shift+Enter 換行。' },
      { id: 'key-file', title: 'Ctrl+S 與 Ctrl+F', text: '儲存檔案，以及在檔案裡搜尋。Mac 請用 ⌘ 代替 Ctrl。' },
      { id: 'key-wrap', title: 'Alt+Z', text: '在檔案裡切換長行是否自動換行。' },
      { id: 'key-comment', title: 'Ctrl+Enter', text: '在變更上寫註解時，加入這則註解。Mac 也可以用 ⌘Enter。' },
      { id: 'key-terminal', title: 'Ctrl+Shift+↑ 與 Ctrl+Shift+↓', text: '離開終端機，以及回到終端機裡。' },
      { id: 'key-parts', title: 'Ctrl+B 與 Ctrl+`', text: 'Ctrl+B 顯示或隱藏專案的列表，Ctrl+` 顯示或隱藏終端機。Mac 上前者是 ⌘B，後者同樣是 Ctrl+`。' },
      { id: 'key-settings', title: 'Ctrl+,', text: '開啟設定。Mac 是 ⌘,。' },
      { id: 'key-tabs', title: '分頁上的方向鍵與 Delete', text: '焦點在分頁上時，用 ← 和 → 換到相鄰的分頁，Home 和 End 到第一個和最後一個，Delete 關閉分頁。' },
    ],
  },
]

export const GUIDE: Record<Language, Topic[]> = { en, 'zh-TW': zh }
