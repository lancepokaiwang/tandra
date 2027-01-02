import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, fakeBackend, openProject, openTabs } from './test-app'

let backend: ReturnType<typeof fakeBackend>
const chatOf = (id: string, title: string, tool = 'claude') => ({ tool, id, title, at: 1000, origin: 'terminal', resumable: true })
const FOUND = {
  hits: [{ conversation: chatOf('b', 'Plan it'), excerpts: [{ before: '…keeps the ', hit: 'Window.lock', after: ' open' }] }],
  more: false,
  failed: 0,
}
beforeEach(() => {
  backend = fakeBackend()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  backend.answers.project_conversations = () => [
    { tool: 'claude', conversations: [chatOf('a', 'Fix it'), chatOf('b', 'Plan it')], error: null },
  ]
  backend.answers.search_conversations = () => FOUND
})
const box = () => screen.findByRole('searchbox', { name: '篩選對話' })
const openList = async () => {
  render(<App />)
  await openProject('one')
  await click('對話')
  return box()
}
const asked = () => backend.sent('search_conversations').map(({ projectId, words }) => [projectId, words])
const results = () => screen.findByRole('region', { name: '內文' })

test('the words of conversations are only looked for when the user asks', async () => {
  const input = await openList()
  expect(await button('搜內文')).toHaveProperty('disabled', true)
  await userEvent.type(input, 'w')
  expect(await button('搜內文')).toHaveProperty('disabled', true)
  await userEvent.type(input, '{Enter}')
  await userEvent.type(input, 'indow.lock ')
  expect(asked()).toEqual([])
  await userEvent.type(input, '{Enter}')
  expect(asked()).toEqual([[1, 'window.lock']])
  const found = within(await results())
  expect(found.getByText('Window.lock').tagName).toBe('MARK')
  expect(found.getByText(/Antigravity/)).toBeTruthy()
  // Other words have other results.
  await userEvent.type(input, 'x')
  expect(screen.queryByRole('region', { name: '內文' })).toBeNull()
  await click('搜內文')
  expect(asked()).toHaveLength(2)
})

test('a conversation that was found opens, also from its excerpt', async () => {
  await userEvent.type(await openList(), 'window.lock{Enter}')
  const found = within(await results())
  await userEvent.click(found.getByText('Window.lock'))
  await waitFor(() => expect(openTabs().map((tab) => tab.textContent)).toEqual([expect.stringContaining('Plan it')]))
  expect(found.getByRole('button', { name: /Plan it/ }).getAttribute('aria-current')).toBe('true')
})

test('a search tells how far it is, and can be stopped', async () => {
  let end = (_: unknown) => {}
  backend.answers.search_conversations = () => new Promise((done) => (end = done))
  await userEvent.type(await openList(), 'window.lock{Enter}')
  const { onStep } = backend.sent('search_conversations')[0] as { onStep: { onmessage: (step: [number, number]) => void } }
  act(() => onStep.onmessage([3, 44]))
  expect(within(await results()).getByText('正在讀取對話：3 / 44')).toBeTruthy()
  await userEvent.click(within(await results()).getByRole('button', { name: '取消' }))
  expect(backend.sent('stop_search')).toHaveLength(1)
  expect(screen.queryByRole('region', { name: '內文' })).toBeNull()
  // What comes too late is not shown.
  await act(async () => end(FOUND))
  expect(screen.queryByText('Window.lock')).toBeNull()
})

test('new words and leaving the list stop a search that still runs', async () => {
  backend.answers.search_conversations = () => new Promise(() => {})
  await userEvent.type(await openList(), 'window.lock{Enter}')
  await results()
  await userEvent.type(await box(), 's')
  expect(backend.sent('stop_search')).toHaveLength(1)
  await userEvent.type(await box(), '{Enter}')
  await click('檔案')
  await waitFor(() => expect(backend.sent('stop_search')).toHaveLength(2))
})

test('a search says what it has not found or read', async () => {
  backend.answers.search_conversations = () => ({ hits: [], more: false, failed: 2 })
  const input = await openList()
  await userEvent.type(input, 'nowhere{Enter}')
  expect(within(await results()).getByText('對話裡沒有這些字。')).toBeTruthy()
  expect(within(await results()).getByText('有 2 個紀錄檔讀不出來。')).toBeTruthy()
  backend.answers.search_conversations = () => ({ ...FOUND, more: true })
  await userEvent.type(input, '{Enter}')
  expect(await screen.findByText('只列出最近的 1 則，可能還有更多。')).toBeTruthy()
  backend.answers.search_conversations = () => Promise.reject({ code: 'io', detail: 'broken' })
  await userEvent.type(input, '{Enter}')
  expect((await within(await results()).findByRole('alert')).textContent).toContain('broken')
})

test('a search that another one has ended does not say that nothing was found', async () => {
  // There is one search at a time in the window.
  backend.answers.search_conversations = () => null
  const input = await openList()
  await userEvent.type(input, 'window.lock{Enter}')
  expect(within(await results()).getByText(/搜尋已停止/)).toBeTruthy()
  expect(screen.queryByText('對話裡沒有這些字。')).toBeNull()
  backend.answers.search_conversations = () => FOUND
  await userEvent.type(input, '{Enter}')
  expect(await screen.findByText('Window.lock')).toBeTruthy()
  expect(screen.queryByText(/搜尋已停止/)).toBeNull()
})

test('a file that could run is not opened, and the user hears why', async () => {
  backend.answers.project_open_in = () => Promise.reject({ code: 'runs', detail: '' })
  render(<App />)
  await openProject('one')
  await userEvent.pointer({ keys: '[MouseRight]', target: await button('notes.txt') })
  await userEvent.click(await screen.findByRole('menuitem', { name: '用預設程式開啟' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/直接執行.*編輯器/)
})
