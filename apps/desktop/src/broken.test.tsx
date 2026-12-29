import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, composer, fakeBackend, openProject, PROJECTS, READY, sidebar } from './test-app'

/** What cannot be drawn, by the name of its component. */
const fails = vi.hoisted(() => new Set<string>())
vi.mock('./components/Terminals', async (original) => {
  const real = await original<typeof import('./components/Terminals')>()
  const { Terminals } = real
  return { ...real, Terminals: (props: Parameters<typeof Terminals>[0]) => {
    if (fails.has('terminals')) throw new Error('no terminals')
    return <Terminals {...props} />
  } }
})
vi.mock('./components/BrowseTabs', async (original) => {
  const real = await original<typeof import('./components/BrowseTabs')>()
  const { BrowseTabs } = real
  return { ...real, BrowseTabs: (props: Parameters<typeof BrowseTabs>[0]) => {
    if (fails.has('project')) throw new Error('no project')
    return <BrowseTabs {...props} />
  } }
})

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  fails.clear()
  backend = fakeBackend()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
/** Lets the project be drawn again, which finds out what fails. */
const redraw = () => click('重新整理')
const newChat = async () => {
  await click('與 Codex 的新對話')
  await composer()
  backend.say(READY)
}
const ASK = { type: 'ask', id: 'q', helper: null, title: 'command', detail: 'rm x', choices: ['allow', 'deny'], always: [], questions: [] }

test('terminals that are tried again do not send the last work once more', async () => {
  backend.answers.project_changes = () => [{ path: '', branch: 'main', ahead: 0, behind: 0, changes: [] }]
  render(<App />)
  await openProject('one')
  await click(/^對話/)
  await click('雲端…')
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Claude 雲端' })).getByRole('button', { name: '從清單選' }))
  await waitFor(() => expect(backend.sent('terminal_cloud')).toHaveLength(1))
  fails.add('terminals')
  await redraw()
  await screen.findByText('no terminals')
  fails.clear()
  await click('重試')
  await button('重新整理')
  await waitFor(() => expect(screen.queryByText('no terminals')).toBeNull())
  expect(backend.sent('terminal_cloud')).toHaveLength(1)
})

test('a project that is tried again does not start its agent once more', async () => {
  const made = { id: 3, name: 'shop', path: 'C:\\work\\shop', exists: true, auto_dispatch: false }
  backend.answers.create_project = () => {
    backend.answers.projects = () => [...PROJECTS, made]
    return made
  }
  render(<App />)
  await sidebar().findByRole('button', { name: /^one/ })
  await click('新增專案')
  await userEvent.click(await screen.findByRole('menuitem', { name: '建立全新專案…' }))
  await userEvent.type(await screen.findByLabelText('名稱'), 'shop')
  await userEvent.type(screen.getByLabelText(/想做什麼/), 'Sell tea')
  await click('建立')
  await waitFor(() => expect(backend.sent('chat_send')).toHaveLength(1))
  fails.add('project')
  await redraw()
  await screen.findByText('no project')
  fails.clear()
  await click('重試')
  await button('重新整理')
  expect(backend.sent('chat_send')).toHaveLength(1)
})

test('terminals that fail at once leave the rest of the project', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900)
  fails.add('terminals')
  render(<App />)
  await openProject('one')
  await screen.findByText('no terminals')
  expect(await button('與 Codex 的新對話')).toBeTruthy()
})

test('a project that has failed no longer says that its chat waits', async () => {
  render(<App />)
  await openProject('one')
  await newChat()
  backend.say({ type: 'working' }, ASK)
  const place = () => sidebar().getByRole('button', { name: /^one/ }).textContent
  await waitFor(() => expect(place()).toContain('等你回覆'))
  fails.add('project')
  await redraw()
  await screen.findByText('no project')
  await waitFor(() => expect(place()).not.toContain('等你回覆'))
})

test('a new chat has another number than one in another window', async () => {
  render(<App />)
  await openProject('one')
  await button('與 Codex 的新對話')
  // Another window opens its first chat, and nothing is written in it yet.
  localStorage.setItem('tandra.chat-number.1', '1')
  await newChat()
  await userEvent.type(await composer(), 'mine')
  act(() => void window.dispatchEvent(new Event('pagehide')))
  expect(Object.keys(JSON.parse(localStorage.getItem('tandra.chats.1')!))).toEqual(['codex id-1'])
  expect(localStorage.getItem('tandra.chat-number.1')).toBe('2')
})

test('more is shown with each click, also in front of many steps', async () => {
  render(<App />)
  await openProject('one')
  await newChat()
  backend.say(
    ...Array.from({ length: 150 }, (_, i) => ({ type: 'text', id: `m${i}`, role: 'agent', text: `word ${i}.` })),
    ...Array.from({ length: 450 }, (_, i) => ({ type: 'tool', id: `s${i}`, title: `run ${i}`, detail: null, output: null, state: 'done' })),
  )
  fireEvent.click(await button('顯示更早的內容（150）'))
  fireEvent.click(await button('顯示更早的內容（50）'))
  expect(await screen.findByText('word 0.')).toBeTruthy()
})

test('a conversation that belongs to a waiting task is not counted beside it', async () => {
  const task = { id: 7, project_id: 1, title: 'Login page', description: '', status: 'waiting', assignee: 'codex', updated_at: new Date().toISOString(), latest_handoff: null, latest_dispatch: null }
  backend.answers.open_tasks = () => [task]
  backend.answers.agents = () => ['a', 'b', 'c'].map((id) => ({ tool: 'codex', id, project_id: 1, state: 'waiting', since: Date.now() }))
  backend.answers.dispatch_links = () => [{ task_id: 7, agent: 'codex', conversation: 'a', kind: 'work', parent: null, status: 'waiting' }]
  localStorage.setItem('tandra.task-chats.1', JSON.stringify([{ task: 7, tool: 'codex', id: 'b' }]))
  render(<App />)
  expect(await screen.findByText('2 個專案，2 件等你處理')).toBeTruthy()
})
