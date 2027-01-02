/** The only file that talks to the backend. */
import { Channel, invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import type { CloudJob } from './cloud'

export type Project = {
  id: number
  name: string
  path: string
  exists: boolean
  /** Whether new dispatches start without asking the user. */
  auto_dispatch: boolean
  /** The place of the chats that belong to no project. */
  general?: boolean
}
/** Where to chat without a project. It is made when it is first needed. */
export const generalProject = () => invoke<Project>('general_project')

/** What the user types with now. Null where the system does not tell. */
export type InputMethod = 'chinese' | 'japanese' | 'korean' | 'latin'
export const inputMethod = () => invoke<InputMethod | null>('input_method')

/** What a tool has planned by itself. Tandra only reads it. */
export type ToolSchedule = {
  tool: Subscription
  name: string
  /** An iCalendar rule. */
  rule: string | null
  active: boolean | null
}
export const listToolSchedules = () => invoke<ToolSchedule[]>('tool_schedules')

export type Entry = { name: string; path: string; is_dir: boolean }
export type Preview =
  /** `editable` says whether it can be saved again without losing anything. */
  | { kind: 'text'; text: string; truncated: boolean; editable?: boolean }
  | { kind: 'image'; data_url: string }
  | { kind: 'binary'; size: number }
  | { kind: 'too_large'; size: number }
export type ChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted'
  /** A repository of its own inside the project. */
  | 'repository'
/**
 * The paths start at the project. `repo` is the repository that the file belongs
 * to, if it is not the project itself.
 */
export type FileChange = { path: string; old_path: string | null; kind: ChangeKind; repo?: string }
export type Repository = {
  /** Inside the project, and empty for the project itself. */
  path: string
  branch: string | null
  changes: FileChange[]
  /** Why it could not be read. */
  error?: string | null
}
export type Diff = { text: string; truncated: boolean }
export type Commit = {
  hash: string
  parents: string[]
  author: string
  at: string
  subject: string
  /** The branches that are here: the current one, other local ones, and then remote ones. */
  refs: string[]
  /** Whether this one is checked out. */
  head: boolean
}
export type CommitLog = {
  /** Stays the same until a branch moves. */
  state: string
  commits: Commit[]
  more: boolean
}
export type CommitDetails = {
  hash: string
  parents: string[]
  author: string
  at: string
  message: string
  /** Not all of them, if there are very many. Their paths start at the repository. */
  changes: FileChange[]
  total: number
}
export type Program = 'claude' | 'codex' | 'antigravity' | 'shell'
export type Agent = 'claude-code' | 'codex' | 'antigravity'
export type Handoff = {
  id: number
  from: Agent
  to: Agent | null
  done: string
  next: string
  at: string
  /** The code of the request that it answers. */
  request?: string | null
}
export type CheckItem = { id: number; text: string; done: boolean }
/** How far an agent has come, without handing the task over. */
export type Checkpoint = { id: number; task_id: number; from: Agent; done: string; next: string; files: string[]; at: string }
export type Task = {
  id: number
  project_id: number
  title: string
  description: string
  status: 'todo' | 'in_progress' | 'waiting' | 'done'
  assignee: Agent | null
  updated_at: string
  /** The bigger task that this one is a part of. */
  parent_id?: number | null
  /** The tasks that come before this one. */
  after?: number[]
  /** Why it is paused, if it is. */
  paused?: string | null
  checklist?: CheckItem[]
  /** Newer than the latest handoff. */
  latest_progress?: Checkpoint | null
  latest_handoff: Handoff | null
  /** The latest work dispatch, or its review if there is one. */
  latest_dispatch: Dispatch | null
}
export type Dispatch = {
  id: number
  project_id: number
  task_id: number
  kind: 'work' | 'review'
  /** The work that a review checks, or null for the work itself. */
  work_id: number | null
  from: Agent
  to: Agent
  status:
    | 'pending'
    | 'queued'
    | 'running'
    | 'waiting'
    | 'finished'
    | 'failed'
    | 'interrupted'
    | 'cancelled'
  reason: string | null
  attempts: number
  accepted: boolean | null
  depends_on: number[]
  created_at: string
  updated_at: string
}
/** A dispatch that this window has just taken on, with the title of its task. */
export type Claimed = Dispatch & { title: string }
/** What happens in the chat of a dispatch. `rested`: the turn has ended. */
export type Progress =
  | { state: 'working' | 'asking' | 'rested' }
  | { state: 'failed'; reason: string }
export type Activity = {
  project_id: number
  task_id: number | null
  /** The title of the task, or the decision itself. */
  title: string
  at: string
} & (
  | { kind: 'handoff'; from: Agent; to: Agent | null; next: string }
  | { kind: 'status'; from: Task['status'] | null; to: Task['status'] }
  | { kind: 'decision'; reason: string }
)

/** The tools that have a subscription. */
export type Subscription = Exclude<Program, 'shell'>
export type Limit = {
  window: 'five_hours' | 'week' | 'extra' | 'other'
  /** The models that share the limit. `null` means all of them. */
  name: string | null
  /** From 0 to 100. `null` if the tool did not say. */
  used: number | null
  /** Seconds since 1970, or a date in ISO format. */
  resets_at: number | string | null
}

/** What an agent does now, wherever it runs. */
export type Session = {
  tool: Subscription
  /** Of the conversation. */
  id: string
  project_id: number
  /** `waiting` means that it needs an answer, `idle` that its turn is over. */
  state: 'waiting' | 'busy' | 'idle'
  /** Milliseconds since 1970. */
  since: number
}

export type Conversation = {
  tool: Subscription
  id: string
  title: string | null
  /** Milliseconds since 1970. */
  at: number
  origin: 'terminal' | 'vscode' | 'desktop' | 'app_or_editor' | 'unknown'
  /** Also whether it can be deleted here. */
  resumable: boolean
}
export type Conversations = {
  tool: Subscription
  conversations: Conversation[]
  error: string | null
}

export const listProjects = () => invoke<Project[]>('projects')

/** Tasks of all projects that are not done. */
export const listOpenTasks = () => invoke<Task[]>('open_tasks')

/** Done tasks included. */
export const listTasks = (projectId: number) => invoke<Task[]>('project_tasks', { projectId })

/** Past conversations with each tool in this project. */
export const listConversations = (projectId: number) =>
  invoke<Conversations[]>('project_conversations', { projectId })

/** The words, and what stands around them. */
export type Excerpt = { before: string; hit: string; after: string }
export type Found = {
  /** The newest first. */
  hits: { conversation: Conversation; excerpts: Excerpt[] }[]
  /** Whether there can be others. */
  more: boolean
  /** How many files could not be read. */
  failed: number
}

let lastRun = 0
/** A higher number ends all before it. It also has to be higher than those before a reload. */
const nextRun = () => (lastRun = Math.max(lastRun + 1, Date.now()))

/** Looks for what was said. The result is null if it was stopped. */
export function searchConversations(projectId: number, words: string, onStep: (step: [done: number, all: number]) => void) {
  const run = nextRun()
  const channel = new Channel<[number, number]>(onStep)
  return { run, result: invoke<Found | null>('search_conversations', { projectId, words, run, onStep: channel }) }
}
/** Ends the search with this number, and older ones. */
export const stopSearch = (run: number) => invoke<void>('stop_search', { run })

/** Asks the tool itself to delete it, or moves its files to the recycle bin. */
export const deleteConversation = (projectId: number, { tool, id }: Conversation) =>
  invoke<void>('delete_conversation', { projectId, tool, id })

/** What to type in a terminal to go on with it. */
export function resumeCommand({ tool, id }: Conversation): string {
  switch (tool) {
    case 'claude':
      return `claude --resume ${id}`
    case 'codex':
      return `codex resume ${id}`
    case 'antigravity':
      return `agy --conversation ${id}`
  }
}

export const listActivity = () => invoke<Activity[]>('recent_activity')

/** Starts the official tool in the background, which takes some seconds. */
export const readUsage = (program: Subscription) =>
  invoke<Limit[]>('subscription_usage', { program })

export type Account = 'not_installed' | 'signed_out' | 'signed_in' | 'unknown'
/** Asks the tool whether the user is signed in, which takes some seconds. */
export const readAccount = (program: Subscription) => invoke<Account>('account', { program })
/** Whether the GitHub CLI can read pull requests, and as whom. */
export const readGitHub = () => invoke<{ state: Account; name: string | null }>('github_account')

/** A message of the system, outside of the window. Only Windows tells of a click, and brings the window to the front. */
export const notify = (title: string, body: string, onClick: () => void = () => {}) =>
  invoke<void>('notify', { title, body, clicked: new Channel<null>(onClick) })

/** `headphones` is what the device says of itself, which can be wrong. */
export type AudioOutput = { id: string; name: string; headphones: boolean }
/** Where sounds come out now. Nothing if the system does not tell. */
export const audioOutput = () => invoke<AudioOutput | null>('audio_output')

export const chooseFolder = () => open({ directory: true })

/** Files to send with a message. Gives none if the user changes their mind. */
export const chooseFiles = async (): Promise<string[]> => (await open({ multiple: true })) ?? []

/** Gives `null` if the user changes their mind. */
export const choosePicture = () => open({ filters: [{ name: 'PNG, SVG, ICO, WebP, JPEG', extensions: ['png', 'svg', 'ico', 'webp', 'jpg', 'jpeg'] }] })

/** `own` is one that the user has chosen. */
export type ProjectIcon = { url: string; own: boolean }
export const readIcon = (projectId: number) => invoke<ProjectIcon | null>('project_icon', { projectId })
/** Without a path, the one of the project itself counts again. */
export const setIcon = (projectId: number, path: string | null) =>
  invoke<ProjectIcon | null>('set_project_icon', { projectId, path })
/** Asks an AI for SVG documents, which takes about half a minute and uses some of the subscription. */
export const designIcons = (program: Subscription, brief: { projectId: number | null; name: string; purpose: string; style: string }) =>
  invoke<string[]>('design_icons', { program, ...brief })
/** Makes an SVG document the icon of a project. */
export const keepDrawing = (projectId: number, svg: string) => invoke<ProjectIcon | null>('keep_drawing', { projectId, svg })

/** Keeps a picture that has no file yet, and gives the path of its new one. */
export const keepPicture = async (png: Blob) =>
  invoke<string>('keep_picture', new Uint8Array(await png.arrayBuffer()))

/** Tells where files are dropped, in pixels of the page. Gives the end of it. */
export function onFilesDropped(tell: (paths: string[], x: number, y: number) => void): () => void {
  let stop = () => {}
  let over = false
  // Outside of the app, there is nothing that could be dropped.
  Promise.resolve()
    .then(() =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type !== 'drop') return
        const { x, y } = payload.position
        tell(payload.paths, x / devicePixelRatio, y / devicePixelRatio)
      }),
    )
    .then((end) => (over ? end() : (stop = end)))
    .catch(() => {})
  return () => {
    over = true
    stop()
  }
}

/** Makes the folder of a new project in `parent`. */
export const createProject = (parent: string, name: string, purpose: string, git: boolean) =>
  invoke<Project>('create_project', { parent, name, purpose, git })

export const renameProject = (projectId: number, name: string) =>
  invoke<void>('rename_project', { projectId, name })

/** Forgets the project and its records. The folder stays. */
export const removeProject = (projectId: number) => invoke<void>('remove_project', { projectId })

/** With `null` as the agent, the task belongs to nobody. */
export type TaskChange = Partial<Pick<Task, 'title' | 'description' | 'status' | 'assignee'>> & {
  /** Items with the same words stay ticked. */
  checklist?: string[]
  /** The list that was changed. What an agent has added since then stays. */
  checklistBefore?: string[]
  /** The bigger task, or 0 for none. */
  parentId?: number
  /** All that have to be done first. */
  after?: number[]
}
export const updateTask = ({ project_id, id }: Task, { assignee, ...change }: TaskChange) =>
  invoke<void>('update_task', {
    projectId: project_id,
    taskId: id,
    ...change,
    ...(assignee === null ? { unassign: true } : assignee && { assignee }),
  })

export type NewTask = {
  title: string
  description: string
  assignee: Agent | null
  /** The bigger task that it is a part of. */
  parentId: number | null
  after: number[]
  checklist: string[]
}
/** Gives the number of the task. */
export const createTask = (projectId: number, task: NewTask) => invoke<number>('create_task', { projectId, ...task })

/** All that has happened to a task, each list with the oldest first. */
export type TaskHistory = {
  events: { task_id: number; from: Task['status'] | null; to: Task['status']; at: string }[]
  handoffs: Handoff[]
  dispatches: Dispatch[]
  progress: Checkpoint[]
  /** Without a reason, the task went on. */
  pauses: { reason: string | null; at: string }[]
}
export const readTaskHistory = (projectId: number, taskId: number) =>
  invoke<TaskHistory>('task_history', { projectId, taskId })

export type Decision = { id: number; content: string; reason: string; at: string }
/** Newest first. */
export const listDecisions = (projectId: number) => invoke<Decision[]>('decisions', { projectId })

/** Without a reason, the task goes on. */
export const pauseTask = ({ project_id, id }: Task, reason: string | null) =>
  invoke<void>('pause_task', { projectId: project_id, taskId: id, reason })

export const checkItem = ({ project_id, id }: Task, item: number, done: boolean) =>
  invoke<void>('check_item', { projectId: project_id, taskId: id, item, done })

/** `from` is null if the user wrote it. */
export type Note = { id: number; title: string; content: string; from: Agent | null; updated_at: string }
export const listNotes = (projectId: number) => invoke<Note[]>('notes', { projectId })
/** Without a number it is a new one. */
export const saveNote = (projectId: number, note: { id: number | null; title: string; content: string }) =>
  invoke<void>('save_note', { projectId, ...note })
export const deleteNote = (projectId: number, id: number) => invoke<void>('delete_note', { projectId, id })

export const deleteTask = ({ project_id, id }: Task) =>
  invoke<void>('delete_task', { projectId: project_id, taskId: id })

/** Lets the user choose a folder. Gives `null` if they change their mind. */
export async function addProject(): Promise<Project | null> {
  const path = await open({ directory: true })
  return path === null ? null : invoke<Project>('add_project', { path })
}

/**
 * Takes on the oldest dispatch that can start now. `held` are the ids of the
 * dispatches whose chats this page has: the backend interrupts its other runs.
 * Ask one claim after the other and wait for each answer, or a dispatch that is
 * claimed but not yet in `held` is interrupted.
 */
export const claimDispatch = (held: number[]) =>
  invoke<Claimed | null>('dispatch_claim', { held })

/** `attempt` is the `attempts` of the claim. Null if that run is no longer ours. */
export const reportDispatch = (id: number, attempt: number, progress: Progress) =>
  invoke<Dispatch | null>('dispatch_report', { id, attempt, progress })

/** Notes which conversation an attempt has. Attempt 0 is the one that has dispatched the work. */
export const linkDispatch = (projectId: number, id: number, attempt: number, conversation: string) =>
  invoke<void>('dispatch_link', { projectId, id, attempt, conversation })

/** A conversation that a dispatch has started. */
export type DispatchLink = {
  dispatch_id: number
  task_id: number
  /** Of the task. */
  title: string
  kind: Dispatch['kind']
  agent: Agent
  conversation: string
  /** Null if the work was dispatched outside of the window. */
  parent: { agent: Agent; conversation: string } | null
  /** Of the task. Null if it is only known from the first words. */
  status: Task['status'] | null
}
export const listDispatchLinks = (projectId: number) =>
  invoke<DispatchLink[]>('dispatch_links', { projectId })

const changeDispatch = (command: string) => (projectId: number, id: number) =>
  invoke<Dispatch>(command, { projectId, id })
export const allowDispatch = changeDispatch('dispatch_allow')
export const cancelDispatch = changeDispatch('dispatch_cancel')
export const retryDispatch = changeDispatch('dispatch_retry')
export const acceptDispatch = changeDispatch('dispatch_accept')

export const setAutoDispatch = (projectId: number, on: boolean) =>
  invoke<void>('set_auto_dispatch', { projectId, on })

export const listDir = (projectId: number, path: string) =>
  invoke<Entry[]>('project_dir', { projectId, path })

/** A page for a frame. The version changes when the page or something in it has changed. */
export const openPage = (projectId: number, path: string) =>
  invoke<{ url: string; version: number }>('page_open', { projectId, path })

/**
 * The files that an agent means with this path, which can lack its first folders.
 * Those outside of the project have their full path.
 */
export const findFiles = (
  projectId: number,
  path: string,
  from: { used: string[]; tool: Subscription; conversation: string | null },
) => invoke<string[]>('project_find', { projectId, path, ...from })

export const readFile = (projectId: number, path: string) =>
  invoke<Preview>('project_file', { projectId, path })

/** The names of all files, except for those that git ignores. */
export const listFiles = (projectId: number) => invoke<string[]>('project_files', { projectId })

/** Fails with `changed` if the file is not as it was `before`. */
export const saveFile = (projectId: number, path: string, text: string, before: string) =>
  invoke<void>('save_file', { projectId, path, text, before })

/** A picture anywhere on this computer. */
export const readPicture = (path: string) => invoke<Preview>('picture', { path })

/** Opens a document or a picture outside of the project, or shows where the file is. */
export const openOutside = (path: string) => invoke<void>('open_outside', { path })

/** The project and all repositories in it. Empty if there is no git. */
export async function readChanges(projectId: number): Promise<Repository[]> {
  const all = await invoke<Repository[]>('project_changes', { projectId })
  return all.map((repo) =>
    repo.path === '' ? repo : { ...repo, changes: repo.changes.map((change) => ({ ...change, repo: repo.path })) },
  )
}

/** A picture as it was in the last commit. */
export const readOldPicture = (projectId: number, change: FileChange) =>
  invoke<Preview | null>('project_old_picture', {
    projectId,
    repo: change.repo ?? '',
    path: change.old_path ?? change.path,
  })

export type Pull = {
  number: number
  title: string
  url: string
  author: string
  branch: string
  draft: boolean
  updated_at: string
  review: 'approved' | 'changes_requested' | 'required' | null
  checks: 'passed' | 'running' | 'failed' | null
}

export type Pulls = {
  pulls: Pull[]
  /** The user may see the pull requests, but not their checks. */
  checks_hidden: boolean
}

/** Asks GitHub through `gh`. Gives `null` if the project is not there. */
export const readPulls = (projectId: number) => invoke<Pulls | null>('project_pulls', { projectId })

export const readDiff = (projectId: number, change: FileChange) =>
  invoke<Diff>('project_diff', {
    projectId,
    repo: change.repo ?? '',
    path: change.path,
    oldPath: change.old_path,
  })

/** The newest commits. `null` if they are still those with the state `known`. */
export const readHistory = (projectId: number, repo: string, all: boolean, limit: number, known: string | null) =>
  invoke<CommitLog | null>('project_history', { projectId, repo, all, limit, known })

export const readCommit = (projectId: number, repo: string, hash: string) =>
  invoke<CommitDetails>('project_commit', { projectId, repo, hash })

export const readCommitDiff = (projectId: number, repo: string, hash: string, change: FileChange) =>
  invoke<Diff>('project_commit_diff', { projectId, repo, hash, path: change.path, oldPath: change.old_path })

/** A picture as a commit has left it, or as it was before. */
export const readCommitPicture = (projectId: number, repo: string, hash: string, path: string, before: boolean) =>
  invoke<Preview | null>('project_commit_picture', { projectId, repo, hash, path, before })

/** An empty path means the project itself. */
export const openInVscode = (projectId: number, path = '') =>
  invoke<void>('project_in_vscode', { projectId, path })

/** Other programs that can open a project or a file. The names are in `openers.ts`. */
export type Opener = string
export const listOpeners = () => invoke<Opener[]>('openers')
export const openIn = (opener: Opener, projectId: number, path = '') =>
  opener === 'vscode' ? openInVscode(projectId, path) : invoke<void>('project_open_in', { projectId, opener, path })

export const showInFileManager = (projectId: number, path = '') =>
  invoke<void>('project_reveal', { projectId, path })

/** Opens a web page in the browser of the user. */
export const openLink = (url: string) => openUrl(url)

export const copyText = (text: string) => writeText(text)
export const pasteText = () => readText()

/** Also colors the title bar. `null` follows the system. */
export async function setWindowTheme(theme: 'light' | 'dark' | null) {
  await getCurrentWindow().setTheme(theme)
}

/**
 * Asks before the window closes. Gives the end of it. The window must never be
 * stuck, so it closes if the question itself fails.
 */
export function onCloseRequested(mayClose: () => Promise<boolean>): () => void {
  let stop = () => {}
  let over = false
  // Outside of the app, there is no window that asks.
  Promise.resolve()
    .then(() =>
      getCurrentWindow().onCloseRequested(async (event) => {
        if (!(await mayClose().catch(() => true))) event.preventDefault()
      }),
    )
    .then((end) => (over ? end() : (stop = end)))
    .catch(() => {})
  return () => {
    over = true
    stop()
  }
}

/** Closes the window without asking again. */
export const closeWindow = () => getCurrentWindow().destroy()

/** How many terminals run something that would end with them. */
export const countBusyTerminals = () => invoke<number>('terminals_busy')

export type ChatText = { id: string; role: 'user' | 'agent' | 'thought'; text: string }
export type ChatTool = {
  id: string
  title: string
  detail: string | null
  output: string | null
  state: 'running' | 'done' | 'failed' | 'stopped'
}
/** What the tool will not ask about again, and where it keeps that. */
export type Grant = { what: string; place: string }
export type Choice = 'allow' | 'allow_always' | 'deny'
export type Ask = {
  id: string
  /** Who asks, if it is not the agent itself. */
  helper: string | null
  title: 'command' | 'change' | 'permissions' | 'tool' | 'question'
  detail: string
  choices: Choice[]
  always: Grant[]
  questions: {
    id: string
    text: string
    options: { label: string; description: string | null }[]
    several: boolean
    secret: boolean
  }[]
}
export type Setting = {
  id: string
  kind: 'model' | 'effort' | 'mode'
  value: string
  options: { value: string; name: string }[]
}
/** What a new chat should start with, if the tool offers it. */
export type Wish = { kind: Setting['kind']; value: string }
export type Answer = {
  choice: Choice
  answers: Record<string, string[]>
  /** Why not. Only Claude Code can be told. */
  reason?: string
}
/** What the user can call with a slash. The window describes those without a description. */
export type Command = { name: string; description: string | null; hint: string | null; skill: boolean }

export type Goal = {
  objective: string
  status: 'active' | 'paused' | 'blocked' | 'usage_limited' | 'budget_limited' | 'complete'
  seconds: number
}

/** What an agent wants to be told later. Times are local. */
export type Plan = {
  id: string
  message: string
  when:
    | { kind: 'in'; minutes: number }
    | { kind: 'at'; time: string }
    | { kind: 'every'; minutes: number }
    | { kind: 'weekly'; days: number[]; time: string }
}

/** One that a tool keeps itself, and that ends with the tool. */
export type OwnTimer = { id: string; cron: string; message: string; once: boolean }

/** How much of what the model can remember is in use, in tokens. */
export type Usage = { used: number; size: number }
/** One of the things that the agent wants to do. */
export type Step = { text: string; state: 'pending' | 'active' | 'done' }
/** One with tools for the agent that does not work. */
export type Server = { name: string; state: 'failed' | 'needs_login'; error: string | null; can_connect: boolean }
/** Begins with what was said in another conversation, up to a place that the tool names. `null` is all. */
export type Fork = { upto: string | null }
/** What the user wants beside the conversation. A tool ignores what it cannot do. */
export type Act =
  | { type: 'restore'; message: string; dry: boolean }
  | { type: 'aside'; id: string; question: string }
  | { type: 'name'; name: string }
  | { type: 'title'; about: string }
  | { type: 'connect'; server: string }

export type ChatEvent =
  | { type: 'ready'; conversation: string | null; model: string | null }
  /** The tool takes long to start, and this is what it has complained about. */
  | { type: 'slow'; errors: string }
  /** It has started after all. */
  | { type: 'started' }
  | ({ type: 'text'; append: boolean } & ChatText)
  | ({ type: 'tool' } & Omit<ChatTool, 'title' | 'state'> & {
        title: string | null
        state: ChatTool['state'] | null
      })
  | { type: 'working' }
  | { type: 'unsent' }
  /** The agent has dispatched a task with Tandra. */
  | { type: 'dispatched'; id: number }
  /** The agent wants to be told something later. */
  | ({ type: 'schedule' } & Plan)
  /** It does not need that any more. `null` stands for all of the conversation. */
  | { type: 'unschedule'; id: string | null }
  /** The tool has a timer of its own, or no longer. */
  | { type: 'timer'; id: string; plan: Omit<OwnTimer, 'id'> | null }
  | { type: 'output'; id: string; text: string }
  | { type: 'settings'; settings: Setting[] }
  | { type: 'commands'; commands: Command[] }
  | { type: 'goal'; goal: Goal | null }
  /** The agent waits in the middle of a turn, until this time in milliseconds. */
  | { type: 'resting'; until: number | null }
  | { type: 'awake' }
  | { type: 'problem'; error: string }
  | { type: 'suggested'; text: string }
  | ({ type: 'ask' } & Ask)
  | { type: 'answered'; id: string }
  | { type: 'idle'; error: string | null }
  | { type: 'closed'; error: string | null }
  | {
      type: 'helper'
      id: string
      parent: string | null
      kind: 'agent' | 'task'
      title: string | null
      tool: string | null
      state: ChatTool['state'] | null
      note: string | null
      can_stop: boolean
    }
  | { type: 'inside'; id: string; events: ChatEvent[] }
  | ({ type: 'usage' } & Usage)
  | { type: 'todo'; steps: Step[] }
  | { type: 'titled'; title: string }
  /** Where to begin again without a message. `message` is null for the one that was sent last. */
  | { type: 'anchor'; message: string | null; before: string | null; restore: string | null }
  | ({ type: 'restored'; message: string; dry: boolean } & Restored)
  | { type: 'aside'; id: string; text: string | null; error: string | null }
  | { type: 'picture'; id: string; path: string }
  | { type: 'servers'; servers: Server[] }

/** The files that would change, or that have if it is `done`. */
export type Restored = { files: string[]; done: boolean; error: unknown }

export type GoalAction = 'pause' | 'resume' | 'clear'

export type Chat = {
  /** Fails if the tool could not be started. */
  opened: Promise<unknown>
  /** Starts a tool that waits for the user, so that it can offer its settings. */
  prepare(): Promise<void>
  set(setting: string, value: string): Promise<void>
  /** `typed` says that it is from the user, and may be a command. */
  send(text: string, typed: boolean): Promise<void>
  /** Says something in the middle of the turn, for example while the agent rests. */
  steer(text: string): Promise<void>
  goal(action: GoalAction): Promise<void>
  answer(ask: string, answer: Answer): Promise<void>
  interrupt(): Promise<void>
  /** Asks for what a helper has done, which comes as events. */
  look(helper: string): Promise<void>
  stop(helper: string): Promise<void>
  act(act: Act): Promise<void>
  /**
   * Resolves when the tool has ended. What was asked for before but waits for
   * the tool to open is not sent any more. After an error it can be tried again.
   */
  close(): Promise<void>
}

/** Starts the official tool in the mode that it has for other programs. */
export function openChat(
  projectId: number,
  tool: Subscription,
  resume: string | null,
  /** Leaves `resume` as it is, and goes on in a new conversation. */
  fork: Fork | null,
  /** In the order in which they apply. */
  wishes: Wish[],
  onEvents: (events: ChatEvent[]) => void,
): Chat {
  const events = new Channel<ChatEvent[]>(onEvents)
  const opened = invoke<number>('chat_open', { projectId, tool, resume, fork, wishes, events })
  let over = false
  let closing: Promise<void> | undefined
  const call = async (command: string, args = {}) => {
    const id = await opened
    if (!over) await invoke<void>(command, { id, ...args })
  }
  const end = async () => {
    // One that never opened has nothing to close.
    const id = await opened.catch(() => null)
    if (id !== null) await invoke<void>('chat_close', { id })
  }
  return {
    opened,
    prepare: () => call('chat_prepare'),
    set: (setting, value) => call('chat_set', { setting, value }),
    send: (text, typed) => call('chat_send', { text, typed }),
    steer: (text) => call('chat_steer', { text }),
    goal: (action) => call('chat_goal', { action }),
    answer: (ask, answer) => call('chat_answer', { ask, answer }),
    interrupt: () => call('chat_interrupt'),
    look: (helper) => call('chat_look', { helper }),
    stop: (helper) => call('chat_stop', { helper }),
    act: (act) => call('chat_act', { act }),
    close() {
      over = true
      return (closing ??= end().catch((error) => {
        closing = undefined
        throw error
      }))
    },
  }
}

export type Terminal = {
  /** Fails if the program could not be started. */
  opened: Promise<unknown>
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Whether something would end with it. */
  isBusy(): Promise<boolean>
  close(): void
}

/**
 * Input is accepted at once and sent when the terminal is ready. On Windows the
 * terminal asks a question first, and stays empty if the answer gets lost.
 */
export function openTerminal(
  projectId: number,
  program: Program,
  /** The id of an earlier conversation to go on with. */
  resume: string | undefined,
  size: { cols: number; rows: number },
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Terminal {
  return runTerminal('terminal_open', { projectId, program, resume, ...size }, onOutput, onExit)
}

/** Runs what Claude offers for its chats in the cloud, in one repository of the project. */
export const openCloud = (
  projectId: number,
  repo: string,
  job: CloudJob,
  size: { cols: number; rows: number },
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
) => runTerminal('terminal_cloud', { projectId, repo, job, ...size }, onOutput, onExit)

/** Lets the user sign in to a tool, or out of it, in the way of that tool. */
export const openAccount = (
  program: Subscription,
  signIn: boolean,
  size: { cols: number; rows: number },
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
) => runTerminal('terminal_account', { program, signIn, ...size }, onOutput, onExit)

export const openGitHub = (
  signIn: boolean,
  size: { cols: number; rows: number },
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
) => runTerminal('terminal_github', { signIn, ...size }, onOutput, onExit)

function runTerminal(
  command: string,
  args: object,
  onOutput: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Terminal {
  const events = new Channel<ArrayBuffer | { exit: number | null }>((event) => {
    if (event instanceof ArrayBuffer) onOutput(new Uint8Array(event))
    else onExit(event.exit)
  })
  const opened = invoke<number>(command, { ...args, events })
  // Each call waits for the one before, so that keys arrive in order. A
  // terminal that has just ended refuses calls, and that needs no message.
  let last: Promise<unknown> = opened.catch(() => {})
  const send = (command: string, args: object) => {
    last = last.then(async () => invoke(command, { id: await opened, ...args })).catch(() => {})
  }
  return {
    opened,
    write: (data) => send('terminal_write', { data }),
    resize: (cols, rows) => send('terminal_resize', { cols, rows }),
    isBusy: async () => invoke<boolean>('terminal_busy', { id: await opened }),
    close: () => send('terminal_close', {}),
  }
}

/** What the events of one task add up to. */
export type Work = {
  task_id: number
  project_id: number
  status: Task['status']
  assignee: Agent | null
  /** How long it was in progress. */
  seconds: number
  done_at: string | null
}

export const readWork = () => invoke<Work[]>('work', { now: new Date().toISOString() })

/** The tokens that one model took in one month. */
export type Spent = {
  tool: Subscription
  /** `null` for folders that belong to no project. */
  project_id: number | null
  /** Like `2026-12`. */
  month: string
  model: string
  long: boolean
  fast: boolean
  /** Without those of the cache. */
  input: number
  cached: number
  write_short: number
  write_long: number
  output: number
}

/** `unread` files could not be read, so their tokens are missing. */
export type Tokens = { spent: Spent[]; unread: number }

export const listAgents = () => invoke<Session[]>('agents')

/** The window of the system asks where. False if the user cancels there. */
export const savePicture = async (name: string, png: Blob) =>
  invoke<boolean>('save_picture', new Uint8Array(await png.arrayBuffer()), { headers: { name } })

export const copyPicture = (png: Blob) =>
  navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])

/** What connects the tools to the shared tasks and handoffs. */
export type Setup = {
  changes: { path: string; is_new: boolean; preview: string; reformats: boolean }[]
  /** Those that are connected already. */
  connected: Record<Subscription, boolean>
  /** Names exactly these changes. */
  digest: string
}
/** With a project, its instructions for the agents are part of it. */
export const readSetup = (projectId: number | null, language: string) => invoke<Setup>('setup_plan', { projectId, language })
/** Fails if other changes would be needed now than those that were shown. */
export const applySetup = (projectId: number | null, digest: string, language: string) =>
  invoke<void>('setup_apply', { projectId, digest, language })

/** What works together on this computer. Folders of the user are not named. */
export type Diagnosis = {
  parts: { name: 'programs' | 'tandra.db' | 'tokens.db'; state: 'good' | 'none' | 'bad'; detail: string | null }[]
  tools: {
    tool: Subscription
    installed: boolean
    path: string | null
    version: string | null
    /** Which `tandra-mcp` the settings of the tool name. */
    server: 'ours' | 'same' | 'other' | 'gone' | 'none' | 'unknown'
    server_path: string | null
  }[]
  /** Variables that move the settings of a tool. */
  moved: string[]
  report: string
}
export const diagnose = () => invoke<Diagnosis>('diagnose_toolchain')

export const readTokens = () => invoke<Tokens>('tokens')

/** `ready` is the version that is downloaded and waits to be installed. */
export type UpdateStatus = { version: string; supported: boolean; ready: string | null }

export const readUpdate = () => invoke<UpdateStatus>('update_status')

/** Answers when a new version is downloaded, or when there is none. Unless the
 * user `asked` for it, it fails when automatic updates are turned off. */
export const checkUpdate = (asked: boolean) => invoke<UpdateStatus>('update_check', { asked })

/** Whether closing the window installs an update. */
export const setAutoUpdate = (on: boolean) => invoke<void>('update_auto', { on })

export const restartToUpdate = () => invoke<void>('update_restart')
