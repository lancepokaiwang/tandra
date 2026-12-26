/** The only file that talks to the backend. */
import { Channel, invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'

export type Project = {
  id: number
  name: string
  path: string
  exists: boolean
  /** Whether new dispatches start without asking the user. */
  auto_dispatch: boolean
}
export type Entry = { name: string; path: string; is_dir: boolean }
export type Preview =
  | { kind: 'text'; text: string; truncated: boolean }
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
export type FileChange = { path: string; old_path: string | null; kind: ChangeKind }
export type GitStatus = { branch: string | null; changes: FileChange[] }
export type Diff = { text: string; truncated: boolean }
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
export type Task = {
  id: number
  project_id: number
  title: string
  description: string
  status: 'todo' | 'in_progress' | 'waiting' | 'done'
  assignee: Agent | null
  updated_at: string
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

export const readFile = (projectId: number, path: string) =>
  invoke<Preview>('project_file', { projectId, path })

export const readChanges = (projectId: number) =>
  invoke<GitStatus | null>('project_changes', { projectId })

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
  invoke<Diff>('project_diff', { projectId, path: change.path, oldPath: change.old_path })

/** An empty path means the project itself. */
export const openInVscode = (projectId: number, path = '') =>
  invoke<void>('project_in_vscode', { projectId, path })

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
export type Answer = { choice: Choice; answers: Record<string, string[]> }
export type ChatEvent =
  | { type: 'ready'; conversation: string | null; model: string | null }
  | ({ type: 'text'; append: boolean } & ChatText)
  | ({ type: 'tool' } & Omit<ChatTool, 'title' | 'state'> & {
        title: string | null
        state: ChatTool['state'] | null
      })
  | { type: 'working' }
  | { type: 'unsent' }
  /** The agent has dispatched a task with Tandra. */
  | { type: 'dispatched'; id: number }
  | { type: 'output'; id: string; text: string }
  | { type: 'settings'; settings: Setting[] }
  | { type: 'problem'; error: string }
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

export type Chat = {
  /** Fails if the tool could not be started. */
  opened: Promise<unknown>
  /** Starts a tool that waits for the user, so that it can offer its settings. */
  prepare(): Promise<void>
  set(setting: string, value: string): Promise<void>
  send(text: string): Promise<void>
  answer(ask: string, answer: Answer): Promise<void>
  interrupt(): Promise<void>
  /** Asks for what a helper has done, which comes as events. */
  look(helper: string): Promise<void>
  stop(helper: string): Promise<void>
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
  /** In the order in which they apply. */
  wishes: Wish[],
  onEvents: (events: ChatEvent[]) => void,
): Chat {
  const events = new Channel<ChatEvent[]>(onEvents)
  const opened = invoke<number>('chat_open', { projectId, tool, resume, wishes, events })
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
    send: (text) => call('chat_send', { text }),
    answer: (ask, answer) => call('chat_answer', { ask, answer }),
    interrupt: () => call('chat_interrupt'),
    look: (helper) => call('chat_look', { helper }),
    stop: (helper) => call('chat_stop', { helper }),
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
  const events = new Channel<ArrayBuffer | { exit: number | null }>((event) => {
    if (event instanceof ArrayBuffer) onOutput(new Uint8Array(event))
    else onExit(event.exit)
  })
  const opened = invoke<number>('terminal_open', { projectId, program, resume, ...size, events })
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
