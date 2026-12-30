import { emit } from '@tauri-apps/api/event'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, composer, fakeBackend, IDLE, openProject, PROJECTS, READY, sidebar, wait } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  backend = fakeBackend()
})

const WORKING = { type: 'working' }
const newChat = async () => {
  await click('與 Codex 的新對話')
  await composer()
}
/** A chat with Codex that has something to do. */
const working = async () => {
  const page = render(<App />)
  await openProject('one')
  await newChat()
  backend.say(READY)
  await userEvent.type(await composer(), 'go{Enter}')
  backend.say(WORKING)
  return page
}
const closeTab = async () => userEvent.click((await screen.findAllByRole('button', { name: /^關閉 / }))[0]!)
const closed = () => backend.sent('chat_close').length
const askToClose = () => act(() => emit('tauri://close-requested'))
const gone = () => backend.sent('plugin:window|destroy').length

test('a chat that works goes on in the background if the user wants that', async () => {
  await working()
  await closeTab()
  const dialog = await screen.findByRole('dialog', { name: '這個對話還在進行' })
  await userEvent.click(within(dialog).getByRole('button', { name: '在背景繼續' }))
  expect(screen.queryByRole('tab')).toBeNull()
  await wait(20)
  expect(closed()).toBe(0)
  // It is still among the agents, and comes back from there.
  await userEvent.click(sidebar().getByRole('button', { name: /^通知/ }))
  const now = within(await screen.findByRole('region', { name: '執行中' }))
  await userEvent.click(now.getByRole('button', { name: /執行中/ }))
  await userEvent.click(await now.findByRole('button', { name: /go/ }))
  expect(await screen.findByRole('tab', { name: /go/ })).toBeTruthy()
  expect(backend.sent('chat_open')).toHaveLength(1)
})

test('a chat that works ends with its tab only if the user says so', async () => {
  await working()
  await closeTab()
  await click('取消')
  expect(screen.getAllByRole('tab')).toHaveLength(1)
  expect(closed()).toBe(0)
  await closeTab()
  await click('停止並關閉')
  await waitFor(() => expect(closed()).toBe(1))
  expect(screen.queryByRole('tab')).toBeNull()
})

test('a chat in the background ends some time after its work', async () => {
  await working()
  await closeTab()
  await click('在背景繼續')
  vi.useFakeTimers()
  try {
    backend.say(IDLE)
    await act(() => vi.advanceTimersByTimeAsync(9_000))
    expect(closed()).toBe(0)
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(closed()).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

test('a chat from before the restart goes on when the user comes to its tab', async () => {
  const page = await working()
  await userEvent.dblClick(await button('notes.txt'))
  await screen.findByRole('tab', { name: 'notes.txt' })
  page.unmount()
  backend.calls.length = 0
  render(<App />)
  const tab = await screen.findByRole('tab', { name: /go/ })
  await wait(20)
  expect(backend.sent('chat_open')).toEqual([])
  await userEvent.click(tab)
  await waitFor(() => expect(backend.sent('chat_open')[0]).toMatchObject({ resume: 'id-1' }))
})

test('a chat that rests closes without a question', async () => {
  await working()
  backend.say(IDLE)
  await closeTab()
  await waitFor(() => expect(closed()).toBe(1))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('what was not sent is there again after the tab was closed', async () => {
  render(<App />)
  await openProject('one')
  await newChat()
  await userEvent.type(await composer(), 'half a thought')
  await closeTab()
  await waitFor(() => expect(screen.queryByRole('tab')).toBeNull())
  await newChat()
  expect((await composer()).value).toBe('half a thought')
})

test('draft and queue of a conversation outlive the window, and nothing starts by itself', async () => {
  const page = await working()
  await userEvent.type(await composer(), 'then this{Enter}')
  await userEvent.type(await composer(), 'and')
  window.dispatchEvent(new Event('pagehide'))
  page.unmount()
  backend.calls.length = 0

  render(<App />)
  // The project and the tab are there again, but no AI was started.
  const go = await button('繼續這個對話')
  expect(screen.getByRole('tab', { name: /go/ })).toBeTruthy()
  await wait(20)
  expect(backend.sent('chat_open')).toEqual([])
  await userEvent.click(go)
  expect((await composer()).value).toBe('and')
  expect(backend.sent('chat_open')[0]).toMatchObject({ tool: 'codex', resume: 'id-1' })
  backend.say(READY)
  await wait(20)
  expect(backend.sent('chat_send')).toEqual([])
  expect(within(await screen.findByRole('region', { name: '排隊中的訊息' })).getByText('then this')).toBeTruthy()
  await click('送出下一則')
  expect(backend.sent('chat_send').map(({ text }) => text)).toEqual(['then this'])
})

test('a project that is gone does not hide the overview at the start', async () => {
  localStorage.setItem('tandra.place', '9')
  render(<App />)
  expect(await screen.findByRole('heading', { name: '總覽' })).toBeTruthy()
})

test('open files are there again after a restart', async () => {
  const page = render(<App />)
  await openProject('one')
  await userEvent.dblClick(await button('notes.txt'))
  await screen.findByRole('tab', { name: 'notes.txt' })
  page.unmount()
  render(<App />)
  expect(await screen.findByRole('tab', { name: 'notes.txt' })).toBeTruthy()
})

test('closing others asks once for all chats that work', async () => {
  await working()
  await userEvent.dblClick(await button('notes.txt'))
  const tab = await screen.findByRole('tab', { name: 'notes.txt' })
  await userEvent.pointer({ keys: '[MouseRight]', target: tab })
  await userEvent.click(await screen.findByRole('menuitem', { name: '關閉其他' }))
  await screen.findByRole('dialog', { name: '這個對話還在進行' })
  expect(screen.getAllByRole('tab')).toHaveLength(2)
  await click('停止並關閉')
  await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1))
  expect(closed()).toBe(1)
})

test('the window closes at once if nothing works', async () => {
  render(<App />)
  await openProject('one')
  await askToClose()
  await waitFor(() => expect(gone()).toBe(1))
})

test('the window asks before it ends the work of an AI', async () => {
  await working()
  backend.answers.terminals_busy = () => 2
  await askToClose()
  const dialog = await screen.findByRole('dialog', { name: '還有工作在進行' })
  expect(dialog.textContent).toContain('1 個對話')
  expect(dialog.textContent).toContain('2 個終端機')
  await wait(20)
  expect(gone()).toBe(0)
  await userEvent.click(within(dialog).getByRole('button', { name: '停止並關閉' }))
  await waitFor(() => expect(gone()).toBe(1))
})

test('an update asks before it ends the work of an AI', async () => {
  backend.answers.update_status = backend.answers.update_check = () => ({ version: '0.1.0', supported: true, ready: '0.2.0' })
  await working()
  await userEvent.click(await sidebar().findByRole('button', { name: '重新啟動並更新' }))
  await screen.findByRole('dialog', { name: '還有工作在進行' })
  expect(backend.sent('update_restart')).toEqual([])
  await click('停止並更新')
  await waitFor(() => expect(backend.sent('update_restart')).toHaveLength(1))
})

const terminal = async () => {
  render(<App />)
  await openProject('one')
  await click('終端機')
  await waitFor(() => expect(backend.sent('terminal_open')).toHaveLength(1))
}

test('a terminal closes at once if nothing runs in it', async () => {
  await terminal()
  await click('關閉 終端機')
  await waitFor(() => expect(backend.sent('terminal_close')).toHaveLength(1))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a terminal asks before it ends a program', async () => {
  backend.answers.terminal_busy = () => true
  await terminal()
  await click('關閉 終端機')
  await screen.findByRole('dialog', { name: '要關閉這個終端機嗎？' })
  expect(backend.sent('terminal_close')).toEqual([])
  await click('停止並關閉')
  await waitFor(() => expect(backend.sent('terminal_close')).toHaveLength(1))
})

test('a project that is removed takes its drafts along', async () => {
  render(<App />)
  await openProject('one')
  await newChat()
  await userEvent.type(await composer(), 'secret')
  await userEvent.pointer({ keys: '[MouseRight]', target: await sidebar().findByRole('button', { name: /^one/ }) })
  await userEvent.click(await screen.findByRole('menuitem', { name: '從 Tandra 移除…' }))
  backend.answers.projects = () => [PROJECTS[1]]
  await click('移除')
  await waitFor(() => expect(sidebar().queryByRole('button', { name: /^one/ })).toBeNull())
  await wait(400)
  expect(JSON.stringify(localStorage)).not.toContain('secret')
})
