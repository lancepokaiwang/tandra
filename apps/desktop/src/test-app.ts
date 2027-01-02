import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

export type Args = Record<string, unknown>
type Say = (events: unknown[]) => void

export const PROJECTS = [
  { id: 1, name: 'one', path: 'C:\\work\\one', exists: true, auto_dispatch: false },
  { id: 2, name: 'two', path: 'C:\\work\\two', exists: true, auto_dispatch: false },
]
export const TASK = {
  id: 7,
  project_id: 1,
  title: 'Login page',
  description: 'Old words',
  status: 'todo',
  assignee: 'codex',
  updated_at: new Date().toISOString(),
  latest_handoff: null,
  latest_dispatch: null,
}
export const DISPATCH = {
  id: 3,
  project_id: 1,
  task_id: 7,
  kind: 'work',
  work_id: null,
  from: 'claude-code',
  to: 'codex',
  status: 'pending',
  reason: null,
  attempts: 0,
  accepted: null,
  depends_on: [],
  created_at: '',
  updated_at: '',
}
export const READY = { type: 'ready', conversation: 'id-1', model: 'big' }
export const IDLE = { type: 'idle', error: null }

/** A backend that knows two projects and answers all else with nothing. */
export function fakeBackend() {
  vi.restoreAllMocks()
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW'])
  const calls: [string, Args][] = []
  const none = () => []
  let last = 0
  const answers: Record<string, (args: Args) => unknown> = {
    projects: () => PROJECTS,
    project_dir: () => [{ name: 'notes.txt', path: 'notes.txt', is_dir: false }],
    project_file: () => ({ kind: 'text', text: 'hello\n', truncated: false, editable: true }),
    project_find: ({ path }) => [path],
    project_files: () => ['src/main.rs', 'src/lib.rs', 'README.md'],
    openers: () => ['vscode'],
    account: () => 'signed_in',
    chat_open: () => ++last,
    terminal_open: () => ++last,
    tokens: () => ({ spent: [], unread: 0 }),
    update_status: () => ({ version: '0.1.0', supported: false, ready: null }),
    task_history: () => ({ events: [], handoffs: [], dispatches: [], progress: [], pauses: [] }),
    terminals_busy: () => 0,
    terminal_busy: () => false,
  }
  for (const c of [
    'project_changes', 'subscription_usage', 'work', 'open_tasks', 'project_tasks', 'project_conversations',
    'recent_activity', 'agents', 'dispatch_links', 'decisions', 'notes', 'tool_schedules',
  ]) {
    answers[c] = none
  }
  mockWindows('main')
  mockIPC(
    (command, args) => {
      calls.push([command, args as Args])
      return answers[command]?.(args as Args) ?? null
    },
    { shouldMockEvents: true },
  )
  /** What has reached the backend with this command. */
  const sent = (command: string) => calls.filter(([c]) => c === command).map(([, args]) => args)
  /** Lets the chat that was opened last, or another one, say something. */
  const sayIn = (at: number, ...events: unknown[]) => {
    const { events: channel } = sent('chat_open').at(at) as { events: { onmessage: Say } }
    act(() => channel.onmessage(events))
  }
  return { answers, calls, sent, sayIn, say: (...events: unknown[]) => sayIn(-1, ...events) }
}

/** The lists of a project are tabs. Those of the editor can have names that begin the same. */
const isList = (name: string | RegExp) => /^(\/\^)?(檔案|變更|任務|對話|PR)(\$?\/)?$/.test(String(name))
/** What is open in the editor. */
export const openTabs = () =>
  [...document.querySelectorAll<HTMLElement>('.editor-bar [role=tab]')].filter((tab) => !tab.closest('[hidden]'))
/** What can be clicked. */
export const button = async (name: string | RegExp) =>
  isList(name)
    ? within(await screen.findByRole('tablist', { name: /^(專案的列表|Lists of the project)$/ })).findByRole('tab', { name })
    : screen.findByRole('button', { name })
export const click = async (name: string | RegExp) => userEvent.click(await button(name))
export const sidebar = () => within(screen.getByRole('navigation', { name: '專案' }))
export const openProject = async (name: string) =>
  userEvent.click(await sidebar().findByRole('button', { name: new RegExp(`^${name}`) }))
export const composer = () => screen.findByRole('textbox', { name: '訊息' }) as Promise<HTMLTextAreaElement>
export const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
