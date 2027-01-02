import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, composer, fakeBackend, IDLE, openProject, READY } from './test-app'

let backend: ReturnType<typeof fakeBackend>
let timers: { mock: { calls: unknown[][] } }
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
  timers = vi.spyOn(globalThis, 'setInterval')
})

const PLAN = { type: 'schedule', id: 'p1', message: 'look again', when: { kind: 'every', minutes: 30 } }
const newChat = async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  const input = await composer()
  backend.say(READY)
  return input
}
const saved = () => JSON.parse(localStorage.getItem('tandra.schedules') ?? '[]')
const allowed = () => localStorage.setItem('tandra.settings', JSON.stringify({ selfSchedule: true }))
const bar = () => screen.queryByRole('group', { name: '定時訊息' })
const plan = (more = {}) => {
  const past = new Date(Date.now() - 1000).toISOString()
  localStorage.setItem('tandra.schedules', JSON.stringify([{
    id: 'a', title: 'Look', prompt: 'look again', project: 1, tool: 'codex', chat: 'id-9', on: true,
    rule: { kind: 'minutes', every: 30 }, next: past, last: null, missed: null, ...more,
  }]))
}
const due = (more = {}) => {
  plan(more)
  act(timers.mock.calls.find(([, ms]) => ms === 15_000)![0] as () => void)
}
const past = { tool: 'codex', id: 'id-9', title: 'Work', at: new Date().toISOString(), resumable: true }

test('one permission is enough for all that agents plan', async () => {
  await newChat()
  backend.say({ type: 'working' }, PLAN)
  const card = within(await screen.findByRole('group', { name: /自己安排/ }))
  expect(card.getByText(/look again/).textContent).toContain('每 30 分鐘')
  expect(saved()).toEqual([])
  await userEvent.click(card.getByRole('button', { name: '允許，之後自動建立' }))
  expect(saved()).toMatchObject([{ id: 'p1', chat: 'id-1', project: 1, tool: 'codex', on: true }])
  backend.say({ ...PLAN, id: 'p2', message: 'and this' }, IDLE)
  expect(screen.queryByRole('group', { name: /自己安排/ })).toBeNull()
  expect(saved().map(({ id }: { id: string }) => id)).toEqual(['p1', 'p2'])
  // The user sees them, and can end each.
  expect(bar()!.textContent).toContain('2 個定時訊息')
  await click('顯示定時訊息')
  await click('取消「look again」')
  expect(saved().map(({ id }: { id: string }) => id)).toEqual(['p2'])
  backend.say({ type: 'unschedule', id: null })
  expect(saved()).toEqual([])
  await waitFor(() => expect(bar()).toBeNull())
})

test('without permission nothing is planned', async () => {
  await newChat()
  backend.say({ type: 'working' }, PLAN)
  await click('不要')
  expect(saved()).toEqual([])
  expect(screen.queryByRole('group', { name: /自己安排/ })).toBeNull()
})

test('/schedule alone opens the form for this conversation', async () => {
  const input = await newChat()
  backend.say({ type: 'commands', commands: [{ name: 'schedule', description: 'In the cloud', hint: null, skill: true }] })
  await userEvent.type(input, '/sch')
  const options = within(await screen.findByRole('listbox', { name: '指令' })).getAllByRole('option')
  expect(options.map((one) => one.textContent)).toEqual([expect.stringMatching(/^\/schedule.*這個對話/)])
  await userEvent.type(input, 'edule{Enter}')
  const dialog = within(await screen.findByRole('dialog', { hidden: true }))
  expect(dialog.queryByLabelText('在哪裡執行')).toBeNull()
  await userEvent.type(dialog.getByLabelText('標題'), 'Look')
  await userEvent.type(dialog.getByLabelText('要 AI 做什麼'), 'look again')
  await userEvent.click(dialog.getByRole('button', { name: '儲存', hidden: true }))
  await waitFor(() => expect(saved()).toMatchObject([{ title: 'Look', chat: 'id-1', project: 1, tool: 'codex' }]))
  expect(backend.sent('chat_send')).toEqual([])
  expect(input.value).toBe('')
})

test('a message whose time has come goes to its conversation, behind the tab in front', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [past], error: null }]
  render(<App />)
  await openProject('one')
  await click('notes.txt')
  await screen.findByRole('tab', { name: 'notes.txt' })
  due()
  await waitFor(() => expect(backend.sent('chat_send')).toMatchObject([{ text: expect.stringMatching(/look again$/), typed: false }]))
  expect(backend.sent('chat_open')).toMatchObject([{ resume: 'id-9', tool: 'codex' }])
  expect(screen.getAllByRole('tab', { name: 'notes.txt' })[0]!.getAttribute('aria-selected')).toBe('true')
  expect(saved()).toMatchObject([{ on: true, missed: null }])
})

test('an open chat gets it, and shows it as what it is', async () => {
  allowed()
  await newChat()
  due({ chat: 'id-1', rule: { kind: 'once', at: '2020-01-01T00:00' } })
  await waitFor(() => expect(backend.sent('chat_send')).toHaveLength(1))
  expect(backend.sent('chat_open')).toHaveLength(1)
  // It is not over before it has arrived.
  expect(saved()).toHaveLength(1)
  backend.say({ type: 'working' }, { type: 'text', id: 'x', role: 'agent', text: 'ok', append: false })
  expect((await within(screen.getByRole('log')).findByText('look again')).parentElement!.textContent).toContain('定時訊息')
  // Nothing of it is left to do.
  expect(saved()).toEqual([])
})

test('a conversation that runs in a terminal is left alone', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [past], error: null }]
  render(<App />)
  await openProject('one')
  await click('對話')
  await userEvent.pointer({ keys: '[MouseRight]', target: await screen.findByRole('button', { name: /Work/ }) })
  await userEvent.click(await screen.findByRole('menuitem', { name: '在終端機接續' }))
  await waitFor(() => expect(backend.sent('terminal_open')).toHaveLength(1))
  due({ rule: { kind: 'once', at: '2020-01-01T00:00' } })
  expect((await screen.findByRole('alert')).textContent).toContain('終端機')
  expect(backend.sent('chat_open')).toEqual([])
  // It stays in sight as skipped.
  expect(saved()).toMatchObject([{ on: false, missed: expect.any(String) }])
})

test('a list that cannot be read deletes nothing', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [], error: 'locked' }]
  render(<App />)
  await openProject('one')
  due()
  expect((await screen.findByRole('alert')).textContent).toContain('Look')
  expect(saved()).toMatchObject([{ on: true, missed: expect.any(String) }])
})

test('one that was not delivered before Tandra was closed is shown as skipped', async () => {
  plan({ on: false, next: null, last: '2026-12-27T10:00:00.000Z', rule: { kind: 'once', at: '2026-12-27T10:00' } })
  render(<App />)
  await click('排程')
  expect((await screen.findByText('Look')).closest('li')!.textContent).toContain('略過')
})

test('trying a message does not cancel its time', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [past], error: null }]
  plan({ next: '2099-01-01T09:00:00.000Z', rule: { kind: 'once', at: '2099-01-01T09:00' } })
  render(<App />)
  await click('排程')
  await click('立即執行')
  await waitFor(() => expect(backend.sent('chat_send')).toHaveLength(1))
  backend.say({ type: 'ready', conversation: 'id-9', model: null }, { type: 'working' }, { type: 'text', id: 'x', role: 'agent', text: 'ok', append: false })
  expect(saved()).toMatchObject([{ on: true, next: '2099-01-01T09:00:00.000Z' }])
})

test('a schedule leads to its conversation', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [past], error: null }]
  plan({ next: '2099-01-01T09:00:00.000Z', chatTitle: 'Fix the login' })
  render(<App />)
  await click('排程')
  expect((await screen.findByText('Look')).closest('li')!.textContent).toContain('Fix the login')
  await click('開啟「Fix the login」')
  await composer()
  expect(backend.sent('chat_open')).toMatchObject([{ resume: 'id-9' }])
})

test('a schedule ends with its conversation', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [], error: null }]
  render(<App />)
  await openProject('one')
  due()
  expect((await screen.findByRole('alert')).textContent).toContain('Look')
  expect(saved()).toEqual([])
  expect(backend.sent('chat_open')).toEqual([])
})

test('the page of schedules says which ones belong to a conversation', async () => {
  plan({ next: new Date(Date.now() + 3_600_000).toISOString() })
  render(<App />)
  await click('排程')
  expect((await screen.findByText('Look')).closest('li')!.textContent).toContain('送回原本的對話')
  await click('編輯「Look」')
  await userEvent.type(await screen.findByLabelText('標題'), ' 2{Enter}')
  await waitFor(() => expect(saved()).toMatchObject([{ title: 'Look 2', chat: 'id-9' }]))
})

test('the permission can be taken back in the settings', async () => {
  allowed()
  render(<App />)
  await click('設定')
  await userEvent.click(await screen.findByLabelText('AI 自己安排定時訊息'))
  expect(JSON.parse(localStorage.getItem('tandra.settings')!)).toMatchObject({ selfSchedule: false })
  expect(await button('關閉')).toBeTruthy()
})

test('one that cannot run stays in the notifications, also when the line at the top is gone', async () => {
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [], error: 'locked' }]
  backend.answers.notify = () => null
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  render(<App />)
  await openProject('one')
  due()
  await screen.findByRole('alert')
  await waitFor(() => expect(backend.sent('notify')).toHaveLength(1))
  expect(backend.sent('notify')[0]).toMatchObject({ title: 'one · Look', body: expect.stringContaining('沒有送出') })
  focus.mockRestore()
  await openProject('two')
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /^通知/ }))
  await userEvent.click(await screen.findByRole('button', { name: /排程沒有執行.*Look/ }))
  expect(await screen.findByRole('heading', { name: '排程' })).toBeTruthy()
})

/** One that begins a conversation of its own each time. */
const alone = (more = {}) => due({ chat: undefined, ...more })
const news = () => screen.queryAllByRole('alert').map((one) => one.textContent).join()

test('a schedule does not start again while its last chat goes on', async () => {
  render(<App />)
  await openProject('one')
  alone()
  await waitFor(() => expect(backend.sent('chat_send')).toHaveLength(1))
  backend.say(READY, { type: 'working' })
  alone()
  await waitFor(() => expect(news()).toContain('略過排程「Look」'))
  expect(backend.sent('chat_open')).toHaveLength(1)
  // Written down first, and then marked as skipped.
  expect(saved()).toMatchObject([{ on: true, last: expect.any(String), missed: expect.any(String) }])

  // A question of the agent is not the end of it.
  backend.say({ type: 'ask', id: 'q', title: 'run', detail: 'rm', choices: ['allow', 'deny'], always: [], questions: [], helper: null })
  alone()
  await waitFor(() => expect(saved()[0].missed).toBeTruthy())
  expect(backend.sent('chat_open')).toHaveLength(1)

  backend.say({ type: 'answered', id: 'q' }, { type: 'text', id: 'x', role: 'agent', text: 'ok', append: false }, IDLE)
  alone()
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
  expect(saved()).toMatchObject([{ missed: null }])
})

test('another schedule starts beside it', async () => {
  render(<App />)
  await openProject('one')
  alone()
  await waitFor(() => expect(backend.sent('chat_send')).toHaveLength(1))
  backend.say(READY, { type: 'working' })
  alone({ id: 'b' })
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
})

test('a schedule whose AI does not start is marked', async () => {
  backend.answers.chat_open = () => {
    throw { code: 'not_installed', detail: 'codex is not installed' }
  }
  render(<App />)
  await openProject('one')
  alone()
  await waitFor(() => expect(news()).toMatch(/排程「Look」沒有開始.*沒有安裝/))
  expect(saved()).toMatchObject([{ on: true, missed: expect.any(String) }])
})

test('the hours can be cleared and written again', async () => {
  render(<App />)
  await click('排程')
  await click('新增排程')
  const dialog = within(await screen.findByRole('dialog', { hidden: true }))
  await userEvent.type(dialog.getByLabelText('標題'), 'Look')
  await userEvent.type(dialog.getByLabelText('要 AI 做什麼'), 'look')
  await userEvent.selectOptions(dialog.getByLabelText('重複'), 'hourly')
  const hours = dialog.getByLabelText<HTMLInputElement>(/小時/)
  const save = dialog.getByRole<HTMLButtonElement>('button', { name: '儲存', hidden: true })
  await userEvent.clear(hours)
  expect(hours.value).toBe('')
  expect(save.disabled).toBe(true)
  await userEvent.type(hours, '12')
  expect(hours.value).toBe('12')
  await userEvent.type(hours, '00')
  expect(save.disabled).toBe(true)
  await userEvent.tab()
  expect(hours.value).toBe('168')
  await userEvent.clear(hours)
  await userEvent.tab()
  expect(hours.value).toBe('1')
  await userEvent.clear(hours)
  await userEvent.type(hours, '5')
  await userEvent.click(save)
  expect(saved()).toMatchObject([{ rule: { kind: 'hourly', every: 5 } }])
})
