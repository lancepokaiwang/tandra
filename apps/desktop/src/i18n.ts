import { createContext, useContext } from 'react'
import type { Agent, ChangeKind, Conversation, Limit, Program, Task } from './api'
import type { ConversationOrder } from './settings'

const en = {
  locale: 'en',
  overview: 'Overview',
  waitingForYou: 'Waiting for you',
  inProgress: 'In progress',
  todo: 'To do',
  nothingWaiting: 'Nothing is waiting for you.',
  nothingRunning: 'No task is in progress.',
  nothingTodo: 'No open tasks.',
  nextStep: 'Next',
  tasks: 'Tasks',
  noTasks: 'No tasks yet. Agents add them, or you can with "tandra task add".',
  finishedPart: 'Done so far',
  latestHandoff: 'Latest handoff',
  updated: 'Updated',
  statuses: {
    todo: 'To do',
    in_progress: 'In progress',
    waiting: 'Waiting for you',
    done: 'Done',
  } satisfies Record<Task['status'], string>,
  recentActivity: 'Recent activity',
  noActivity: 'Nothing has happened yet.',
  handedOver: (from: string, to: string | null) =>
    to === null ? `${from} left a handoff` : `${from} handed over to ${to}`,
  created: 'New task',
  statusChanged: {
    todo: 'Back to do',
    in_progress: 'Started',
    waiting: 'Waiting for you',
    done: 'Finished',
  } satisfies Record<Task['status'], string>,
  decided: 'Decision',
  conversations: 'Chats',
  noConversations: 'No conversations in this folder yet.',
  untitled: 'Untitled',
  order: 'Order',
  orders: { time: 'By time', tool: 'By tool' } satisfies Record<ConversationOrder, string>,
  lastActive: (ago: string) => `Last active ${ago}`,
  origins: {
    terminal: 'Terminal',
    vscode: 'VS Code',
    desktop: 'Desktop app',
    app_or_editor: 'Desktop app or editor',
    unknown: '',
  } satisfies Record<Conversation['origin'], string>,
  resume: 'Continue in the terminal',
  copyTitle: 'Copy title',
  copyResume: 'Copy command to continue',
  deleteItem: 'Delete…',
  delete: 'Delete',
  cancel: 'Cancel',
  deleteTitle: 'Delete this conversation?',
  deleteToBin: 'Its files are moved to the recycle bin.',
  deleteForGood: (name: string) => `${name} deletes it for good. This cannot be undone.`,
  deleteClosed: 'If it is still open somewhere, close it first.',
  importFirst:
    'This one was started in the Antigravity app. To continue here, start Antigravity, type /resume and look under "Other".',
  historyFailed: (name: string, detail: string) =>
    `The conversations of ${name} could not be read. Its format may have changed. (${detail})`,
  usage: 'Usage limits',
  refreshUsage: (name: string) => `Update ${name}`,
  usageLoading: 'Asking…',
  usageAt: (ago: string) => `Updated ${ago}`,
  windows: { five_hours: '5 hours', week: 'Week', extra: 'Extra usage', other: 'Other limit' } satisfies Record<
    Limit['window'],
    string
  >,
  used: (percent: number) => `${percent}% used`,
  usedUnknown: 'Not available',
  resets: (at: string) => `Resets ${at}`,
  collapseSidebar: 'Collapse sidebar',
  expandSidebar: 'Expand sidebar',
  collapseBrowse: 'Collapse file list',
  expandBrowse: 'Expand file list',
  unassigned: 'Unassigned',
  summary: (projects: number, waiting: number) =>
    waiting === 0
      ? `${projects} projects, nothing is waiting for you`
      : `${projects} projects, ${waiting} waiting for you`,
  changeCount: (n: number) => (n === 1 ? '1 change' : `${n} changes`),
  clean: 'No changes',
  notGit: 'No git',
  gitFailed: 'Git could not be read',
  live: (n: number) => (n === 1 ? '1 terminal running' : `${n} terminals running`),
  startTool: 'Start a tool',
  copy: 'Copy',
  paste: 'Paste',
  clear: 'Clear',
  copyPath: 'Copy path',
  copyRelativePath: 'Copy relative path',
  reveal: {
    windows: 'Show in File Explorer',
    mac: 'Show in Finder',
    linux: 'Show in file manager',
  },
  settings: 'Settings',
  close: 'Close',
  appearance: 'Appearance',
  themes: { system: 'System', light: 'Light', dark: 'Dark' },
  systemLanguage: 'Same as the system',
  terminalFontSize: 'Terminal text size',
  motion: 'Animations',
  motionHint: 'Always off if your system asks for less motion.',
  agents: { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' } satisfies Record<
    Agent,
    string
  >,
  language: 'Language',
  projects: 'Projects',
  addProject: 'Add project',
  noProjects: 'No projects yet. Add a folder to start.',
  missingFolder: 'Folder not found',
  openInVscode: 'Open in VS Code',
  refresh: 'Refresh',
  files: 'Files',
  changes: 'Changes',
  noRepo: 'This project does not use git.',
  noChanges: 'No changes since the last commit.',
  noBranch: 'no branch',
  nestedRepo: 'This folder is a git repository of its own. Add it as a project to see its changes.',
  emptyFolder: 'Empty',
  editor: (n: number) => `Editor ${n}`,
  closeOthers: 'Close others',
  openBeside: 'Open on the other side',
  resizeSides: 'Width of the two sides',
  changesOf: (name: string) => `${name} (changes)`,
  preview: 'Preview',
  source: 'Source',
  openOther: 'Other ways to open',
  chooseFile: 'Choose a file to see it here.',
  binary: (size: string) => `This is not a text file (${size}).`,
  tooLarge: (size: string) => `This file is too large to show (${size}).`,
  truncated: 'Only the first part is shown. Open the project in VS Code to see everything.',
  terminals: 'Terminals',
  resizeTerminals: 'Height of the terminals',
  resizeBrowse: 'Width of the file list',
  noTerminals: 'Start a tool here. It runs in the folder of this project.',
  closeTerminal: (name: string) => `Close ${name}`,
  terminalEnded: (code: number | null) =>
    code === null ? 'The program has ended.' : `The program has ended (code ${code}).`,
  programs: {
    claude: 'Claude Code',
    codex: 'Codex',
    antigravity: 'Antigravity',
    shell: 'Terminal',
  } satisfies Record<Program, string>,
  kinds: {
    added: 'Added',
    modified: 'Modified',
    deleted: 'Deleted',
    renamed: 'Renamed',
    untracked: 'New',
    conflicted: 'Conflict',
    repository: 'Repo',
  } satisfies Record<ChangeKind, string>,
  errors: {
    outside: () => 'This path is outside the project folder.',
    not_found: () => 'This file or folder was not found.',
    unknown_project: () => 'This project is no longer registered.',
    duplicate_project: () => 'This folder is already a project.',
    store: (detail: string) => `The records could not be read or saved: ${detail}`,
    git: (detail: string) => `git reported a problem: ${detail}`,
    terminal: (detail: string) => `The terminal could not be started: ${detail}`,
    editor: (detail: string) =>
      `VS Code could not be opened. Is it installed, with the "code" command in PATH? (${detail})`,
    file_manager: (detail: string) => `The file manager could not be opened: ${detail}`,
    not_installed: () => 'Not installed.',
    delete: (detail: string) => `The conversation could not be deleted: ${detail}`,
    usage: (detail: string) => `The usage is not available. Is the tool signed in, and are you online? (${detail})`,
    io: (detail: string) => `The file could not be read: ${detail}`,
  },
  unknownError: (detail: string) => `Something went wrong: ${detail}`,
}

export type Texts = typeof en
export type Language = 'zh-TW' | 'en'

const zhTW: Texts = {
  locale: 'zh-TW',
  overview: '總覽',
  waitingForYou: '等你處理',
  inProgress: '進行中',
  todo: '待辦',
  nothingWaiting: '沒有事情在等你。',
  nothingRunning: '沒有進行中的任務。',
  nothingTodo: '沒有待辦的任務。',
  nextStep: '下一步',
  tasks: '任務',
  noTasks: '還沒有任務。agent 會建立，你也可以用 tandra task add 新增。',
  finishedPart: '已完成的部分',
  latestHandoff: '最近一次交接',
  updated: '更新',
  statuses: { todo: '待辦', in_progress: '進行中', waiting: '等你處理', done: '完成' },
  recentActivity: '最近活動',
  noActivity: '還沒有任何活動。',
  handedOver: (from, to) => (to === null ? `${from} 留下交接` : `${from} 交接給 ${to}`),
  created: '新任務',
  statusChanged: { todo: '回到待辦', in_progress: '開始進行', waiting: '等你處理', done: '完成' },
  decided: '決定',
  conversations: '對話',
  noConversations: '這個資料夾還沒有對話。',
  untitled: '沒有標題',
  order: '排序',
  orders: { time: '依時間', tool: '依平台' },
  lastActive: (ago) => `最後活動 ${ago}`,
  origins: {
    terminal: '終端機',
    vscode: 'VS Code',
    desktop: '桌面版',
    app_or_editor: '桌面版或編輯器',
    unknown: '',
  },
  resume: '在終端機接續',
  copyTitle: '複製標題',
  copyResume: '複製接續指令',
  deleteItem: '刪除…',
  delete: '刪除',
  cancel: '取消',
  deleteTitle: '要刪除這個對話嗎？',
  deleteToBin: '對話的檔案會移到資源回收筒。',
  deleteForGood: (name) => `${name} 會永久刪除它，無法復原。`,
  deleteClosed: '如果它還在某處開著，請先關閉。',
  importFirst:
    '這個對話是在 Antigravity 桌面版開始的。要在這裡接續，請啟動 Antigravity，輸入 /resume，再到「Other」分頁選它。',
  historyFailed: (name, detail) => `無法讀取 ${name} 的對話，可能是紀錄格式改了。（${detail}）`,
  usage: '用量限制',
  refreshUsage: (name) => `更新 ${name}`,
  usageLoading: '查詢中…',
  usageAt: (ago) => `${ago}更新`,
  windows: { five_hours: '5 小時', week: '每週', extra: '額外用量', other: '其他限制' },
  used: (percent) => `已用 ${percent}%`,
  usedUnknown: '無法取得',
  resets: (at) => `${at} 重設`,
  collapseSidebar: '收合側欄',
  expandSidebar: '展開側欄',
  collapseBrowse: '收合檔案清單',
  expandBrowse: '展開檔案清單',
  unassigned: '未指派',
  summary: (projects, waiting) =>
    waiting === 0 ? `${projects} 個專案，沒有事情在等你` : `${projects} 個專案，${waiting} 件等你處理`,
  changeCount: (n) => `${n} 個變更`,
  clean: '沒有變更',
  notGit: '沒有 git',
  gitFailed: '無法讀取 git',
  live: (n) => `${n} 個終端機執行中`,
  startTool: '啟動工具',
  copy: '複製',
  paste: '貼上',
  clear: '清除畫面',
  copyPath: '複製路徑',
  copyRelativePath: '複製相對路徑',
  reveal: { windows: '在檔案總管顯示', mac: '在 Finder 顯示', linux: '在檔案管理員顯示' },
  settings: '設定',
  close: '關閉',
  appearance: '外觀',
  themes: { system: '跟隨系統', light: '淺色', dark: '深色' },
  systemLanguage: '跟隨系統',
  terminalFontSize: '終端機字級',
  motion: '動畫',
  motionHint: '系統設定為減少動態效果時，一律關閉。',
  agents: { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' },
  language: '語言',
  projects: '專案',
  addProject: '新增專案',
  noProjects: '還沒有專案。先新增一個資料夾。',
  missingFolder: '找不到資料夾',
  openInVscode: '用 VS Code 開啟',
  refresh: '重新整理',
  files: '檔案',
  changes: '變更',
  noRepo: '這個專案沒有使用 git。',
  noChanges: '上次 commit 之後沒有變更。',
  noBranch: '沒有分支',
  nestedRepo: '這個資料夾有自己的 git repo。要看它的變更，請把它新增為專案。',
  emptyFolder: '空的',
  editor: (n) => `編輯區 ${n}`,
  closeOthers: '關閉其他',
  openBeside: '在另一側開啟',
  resizeSides: '左右兩側的寬度',
  changesOf: (name) => `${name}（變更）`,
  preview: '預覽',
  source: '原始碼',
  openOther: '其他開啟方式',
  chooseFile: '選一個檔案，內容會顯示在這裡。',
  binary: (size) => `這不是文字檔（${size}）。`,
  tooLarge: (size) => `檔案太大，無法顯示（${size}）。`,
  truncated: '只顯示前面的部分。要看完整內容，請用 VS Code 開啟專案。',
  terminals: '終端機',
  resizeTerminals: '終端機的高度',
  resizeBrowse: '檔案清單的寬度',
  noTerminals: '從這裡啟動工具，它會在這個專案的資料夾裡執行。',
  closeTerminal: (name) => `關閉 ${name}`,
  terminalEnded: (code) => (code === null ? '程式已結束。' : `程式已結束（代碼 ${code}）。`),
  programs: { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', shell: '終端機' },
  kinds: {
    added: '新增',
    modified: '修改',
    deleted: '刪除',
    renamed: '改名',
    untracked: '新檔案',
    conflicted: '衝突',
    repository: 'Repo',
  },
  errors: {
    outside: () => '這個路徑在專案資料夾之外。',
    not_found: () => '找不到這個檔案或資料夾。',
    unknown_project: () => '這個專案已經不在清單裡。',
    duplicate_project: () => '這個資料夾已經是專案了。',
    store: (detail) => `無法讀寫紀錄：${detail}`,
    git: (detail) => `git 回報問題：${detail}`,
    terminal: (detail) => `無法啟動終端機：${detail}`,
    editor: (detail) =>
      `無法開啟 VS Code。請確認已經安裝，而且 PATH 裡有 code 指令。（${detail}）`,
    file_manager: (detail) => `無法開啟檔案管理員：${detail}`,
    not_installed: () => '沒有安裝。',
    delete: (detail) => `無法刪除對話：${detail}`,
    usage: (detail) => `無法取得用量。請確認這個工具已登入，而且網路正常。（${detail}）`,
    io: (detail) => `無法讀取檔案：${detail}`,
  },
  unknownError: (detail) => `發生錯誤：${detail}`,
}

export const texts: Record<Language, Texts> = { 'zh-TW': zhTW, en }

export function detectLanguage(languages: readonly string[]): Language {
  for (const language of languages) {
    if (/^zh-(tw|hant)\b/i.test(language)) return 'zh-TW'
    if (/^en\b/i.test(language)) return 'en'
  }
  return 'en'
}

/** For example "5 minutes ago". */
export function timeAgo(at: string | number, t: Texts): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60_000))
  const format = new Intl.RelativeTimeFormat(t.locale, { numeric: 'auto' })
  if (minutes < 60) return format.format(-minutes, 'minute')
  if (minutes < 60 * 24) return format.format(-Math.round(minutes / 60), 'hour')
  return format.format(-Math.round(minutes / 60 / 24), 'day')
}

/** Seconds since 1970 or an ISO date, for example as "Dec 27, 19:55". */
export function resetTime(at: number | string, t: Texts): string {
  const date = new Date(typeof at === 'number' ? at * 1000 : at)
  if (Number.isNaN(date.getTime())) return String(at)
  return new Intl.DateTimeFormat(t.locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

export function describeError(error: unknown, t: Texts): string {
  if (typeof error === 'object' && error !== null && 'code' in error && 'detail' in error) {
    const { code, detail } = error as { code: string; detail: string }
    if (Object.hasOwn(t.errors, code)) return t.errors[code as keyof Texts['errors']](detail)
    return t.unknownError(detail)
  }
  return t.unknownError(error instanceof Error ? error.message : String(error))
}

export const TextsContext = createContext<Texts>(en)
export const useTexts = () => useContext(TextsContext)
