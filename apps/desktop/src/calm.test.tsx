import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Progress } from './api'
import { App } from './App'
import { button, click, composer, DISPATCH, fakeBackend, IDLE, openProject, READY, sidebar, TASK, wait } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  backend = fakeBackend()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
})
afterEach(() => void vi.useRealTimers())

const run = (more: object = {}) => ({ ...DISPATCH, status: 'running', attempts: 1, title: 'Login page', ...more })
/** Starts the app with claimed dispatches. `rested` says what became of each one when its chat rests. */
const dispatches = async (rested: object, ...claims: object[]) => {
  // Only the interval, because React needs the other timers.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  backend.answers.dispatch_claim = () => claims.shift() ?? null
  const known = new Map(claims.map((one) => [(one as { id: number }).id, one]))
  backend.answers.dispatch_report = ({ id, progress }) => {
    const { state } = progress as Progress
    const became = { working: {}, asking: { status: 'waiting' }, rested, failed: { status: 'failed' } }[state]
    return { ...known.get(id as number), ...became }
  }
  render(<App />)
  await waitFor(() => expect(backend.sent('chat_send')).toHaveLength(known.size))
}
const bell = () => sidebar().getByRole('button', { name: /^通知/ })
const center = async () => {
  await userEvent.click(bell())
  return within(await screen.findByRole('dialog', { name: '通知' }))
}
const section = (all: Awaited<ReturnType<typeof center>>, name: string) => within(all.getByRole('region', { name }))
const noises = () => [...backend.sent('notify'), ...backend.sent('audio_output')]

test('finished dispatches make no noise, and are one line that leads to their tasks', async () => {
  backend.answers.project_tasks = () => [{ ...TASK, status: 'done' }]
  await dispatches({ status: 'finished' }, run(), run({ id: 4, task_id: 8, title: 'Sign up' }))
  backend.sayIn(0, READY, IDLE)
  backend.sayIn(1, { ...READY, conversation: 'id-2' }, IDLE)
  await wait(50)
  expect(noises()).toEqual([])
  expect(bell().textContent).not.toMatch(/\d/)
  const all = await center()
  const recent = section(all, '最近')
  expect(recent.queryByText(/Codex 已完成/)).toBeNull()
  const line = recent.getByRole('button', { name: /派工完成 2 項 · one/ })
  expect(line.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(line)
  await userEvent.click(recent.getByRole('button', { name: /#7 Login page/ }))
  expect(await screen.findByRole('heading', { name: '#7 Login page' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '通知' })).toBeNull()
})

test('a dispatch that rests without a result still calls the user', async () => {
  await dispatches({ status: 'waiting' }, run())
  backend.say(READY, IDLE)
  await waitFor(() => expect(backend.sent('notify')).toHaveLength(1))
  const all = await center()
  // With the name of the task, and not with what Tandra has told the agent.
  expect(section(all, '等你處理').getByRole('button', { name: /Codex 等你回覆.*#7 Login page/ })).toBeTruthy()
  expect(all.queryByRole('region', { name: '最近' })).toBeNull()
})

/** Lets the page ask again, as when the user comes back. */
const lookAgain = async () => {
  fireEvent.focus(window)
  await wait(30)
}

/** What the task looks like once its dispatch is over like this. */
const taskWith = (more: object) => {
  backend.answers.open_tasks = backend.answers.project_tasks = () => [{ ...TASK, status: 'in_progress', latest_dispatch: run(more) }]
}

test('a result is a result, whatever the agent says or its tool does at the end', async () => {
  await dispatches({ status: 'finished' }, run(), run({ id: 4, task_id: 8, title: 'Sign up' }))
  backend.sayIn(0, READY, { type: 'text', id: 'a', role: 'agent', text: '完成了。要順便更新文件嗎？', append: false }, IDLE)
  const report = backend.answers.dispatch_report!
  // The core knows that the task was done before the tool ended.
  backend.answers.dispatch_report = (args) => ({ ...(report(args) as object), ...((args.progress as Progress).state === 'failed' && { status: 'finished' }) })
  backend.sayIn(1, { ...READY, conversation: 'id-2' }, { type: 'closed', error: 'exit code 1' })
  await wait(50)
  expect(noises()).toEqual([])
  expect(bell().textContent).not.toMatch(/\d/)
  const all = await center()
  expect(all.queryByRole('region', { name: '等你處理' })).toBeNull()
  expect(section(all, '最近').getAllByRole('listitem')).toHaveLength(1)
  expect(all.getByRole('button', { name: /派工完成 2 項/ })).toBeTruthy()
})

test('a dispatch whose tool just ends has failed, and says so once', async () => {
  taskWith({})
  await dispatches({ status: 'finished' }, run())
  await wait(30)
  taskWith({ status: 'failed', reason: 'closed' })
  backend.say(READY, { type: 'closed', error: null })
  await waitFor(() => expect(backend.sent('notify')).toHaveLength(1))
  expect(bell().textContent).toContain('1')
  const all = await center()
  expect(section(all, '等你處理').getByRole('button', { name: /任務已停下.*#7 Login page/ })).toBeTruthy()
  expect(all.queryByRole('region', { name: '最近' })).toBeNull()
  await userEvent.keyboard('{Escape}')
  // It goes on after another try, and nothing is left of this.
  taskWith({ attempts: 2 })
  await lookAgain()
  expect(bell().textContent).not.toMatch(/\d/)
  expect(backend.sent('notify')).toHaveLength(1)
})

test('a dispatch that the user stops is no news', async () => {
  taskWith({})
  await dispatches({ status: 'finished' }, run())
  await openProject('one')
  await click(/^任務/)
  await click(/^#7.*Login page/)
  taskWith({ status: 'failed', reason: 'stopped' })
  await click('停止')
  await waitFor(() => expect(backend.sent('dispatch_report').map(({ progress }) => progress)).toContainEqual({ state: 'failed', reason: 'stopped' }))
  await lookAgain()
  expect(noises()).toEqual([])
  expect(bell().textContent).not.toMatch(/\d/)
})

/** A dispatch that waits for an answer, with its chat on the screen. */
const stuck = async () => {
  taskWith({ status: 'waiting' })
  await dispatches({ status: 'waiting' }, run())
  backend.say(READY, IDLE)
  await waitFor(() => expect(backend.sent('notify')).toHaveLength(1))
  await userEvent.click((await center()).getByRole('button', { name: /Codex 等你回覆/ }))
}
const failsWith = (reason: string) => taskWith({ status: 'failed', reason })
const reasons = () => backend.sent('dispatch_report').map(({ progress }) => (progress as { reason?: string }).reason)

test('a dispatch that fails after an answer of the user says so once', async () => {
  await stuck()
  await userEvent.type(await composer(), 'go on{Enter}')
  failsWith('no network')
  backend.say({ type: 'idle', error: 'no network' })
  await waitFor(() => expect(backend.sent('notify')).toHaveLength(2))
  await lookAgain()
  expect(backend.sent('notify').map(({ body }) => body)).toEqual([expect.any(String), '任務已停下，請查看'])
  expect((await center()).queryByRole('region', { name: '最近' })).toBeNull()
})

test('a dispatch that is stopped after an answer of the user is no news', async () => {
  await stuck()
  await userEvent.type(await composer(), 'go on{Enter}')
  await click(/^任務/)
  await click(/^#7.*Login page/)
  taskWith({ status: 'running' })
  await lookAgain()
  failsWith('stopped')
  await click('停止')
  await waitFor(() => expect(reasons()).toContain('stopped'))
  await lookAgain()
  expect(backend.sent('notify')).toHaveLength(1)
  expect((await center()).queryByRole('region', { name: '最近' })).toBeNull()
})

test('closing the tab of a dispatch that works stops it, which is no news', async () => {
  await stuck()
  await userEvent.type(await composer(), 'go on{Enter}')
  failsWith('stopped')
  await click(/^關閉 /)
  await click('停止並關閉')
  await waitFor(() => expect(reasons()).toContain('stopped'))
  await lookAgain()
  expect(backend.sent('notify')).toHaveLength(1)
  expect(bell().textContent).not.toMatch(/\d/)
})

test('a dispatch that fails before the eyes of the user makes no noise', async () => {
  await stuck()
  await userEvent.type(await composer(), 'go on{Enter}')
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const before = noises().length
  failsWith('no network')
  backend.say({ type: 'idle', error: 'no network' })
  await waitFor(() => expect(reasons()).toContain('no network'))
  await lookAgain()
  expect(noises()).toHaveLength(before)
  expect(bell().textContent).not.toMatch(/\d/)
})

test('a failed dispatch is listed beside another chat of its task that waits', async () => {
  backend.answers.open_tasks = () => [{ ...TASK, status: 'waiting', latest_dispatch: { ...DISPATCH, status: 'failed', attempts: 1 } }]
  backend.answers.agents = () => [{ tool: 'codex', id: 'old', project_id: 1, state: 'waiting', since: Date.now() }]
  backend.answers.dispatch_links = () => [
    { dispatch_id: 2, task_id: 7, title: 'Login page', kind: 'work', agent: 'codex', conversation: 'old', parent: null, status: 'waiting' },
  ]
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  const top = section(await center(), '等你處理')
  await waitFor(() => expect(top.getByRole('button', { name: /Codex 等你回覆.*#7/ })).toBeTruthy())
  expect(top.getByRole('button', { name: /任務等你回答.*#7/ })).toBeTruthy()
})

test('work that a review sends back is news, and leads to the task', async () => {
  backend.answers.project_tasks = () => [TASK]
  await dispatches({ status: 'finished', accepted: false }, run({ kind: 'review', work_id: 2 }))
  backend.say(READY, IDLE)
  await waitFor(() => expect(backend.sent('notify')).toHaveLength(1))
  expect(bell().textContent).toContain('1')
  const all = await center()
  expect(all.queryByText(/派工完成/)).toBeNull()
  await userEvent.click(all.getByRole('button', { name: /驗收未通過，工作已退回.*#7 Login page/ }))
  expect(await screen.findByRole('heading', { name: '#7 Login page' })).toBeTruthy()
})

test('what waits for the user is at the top until it is settled', async () => {
  let task: object = { ...TASK, status: 'in_progress' }
  backend.answers.open_tasks = () => [task]
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await wait(30)
  task = { ...TASK, latest_dispatch: { ...DISPATCH, status: 'failed', attempts: 1 } }
  await lookAgain()
  expect(bell().textContent).toContain('1')
  task = { ...TASK, status: 'in_progress' }
  await lookAgain()
  // Nobody has to read what is over.
  expect(bell().textContent).not.toMatch(/\d/)
  task = { ...TASK, latest_dispatch: DISPATCH }
  await lookAgain()
  const all = await center()
  expect(section(all, '等你處理').getByRole('button', { name: /任務等你允許.*#7 Login page/ })).toBeTruthy()
  expect(all.queryByRole('region', { name: '最近' })).toBeNull()
  task = { ...TASK, status: 'in_progress' }
  await lookAgain()
  expect(all.queryByRole('region', { name: '等你處理' })).toBeNull()
  expect(all.getByText(/^沒有新通知/)).toBeTruthy()
})

test('a task and its chat that wait are listed once, as the chat', async () => {
  const waits = { ...TASK, latest_dispatch: { ...DISPATCH, status: 'waiting', attempts: 1 } }
  backend.answers.open_tasks = () => [waits, { ...TASK, id: 8, title: 'Sign up', status: 'waiting' }]
  backend.answers.agents = () => [{ tool: 'codex', id: 'work', project_id: 1, state: 'waiting', since: Date.now() }]
  backend.answers.dispatch_links = () => [
    { dispatch_id: 3, task_id: 7, title: 'Login page', kind: 'work', agent: 'codex', conversation: 'work', parent: null, status: 'waiting' },
  ]
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  const top = section(await center(), '等你處理')
  await waitFor(() => expect(top.getAllByRole('button').map((one) => one.textContent)).toEqual([
    expect.stringMatching(/Codex 等你回覆#7 Login page · one/),
    expect.stringMatching(/任務等你回答#8 Sign up · one/),
  ]))
})

test('a permission is listed beside a chat about the same task that asks something else', async () => {
  backend.answers.open_tasks = () => [{ ...TASK, latest_dispatch: DISPATCH }]
  backend.answers.agents = () => [{ tool: 'codex', id: 'work', project_id: 1, state: 'waiting', since: Date.now() }]
  backend.answers.dispatch_links = () => [
    { dispatch_id: 2, task_id: 7, title: 'Login page', kind: 'work', agent: 'codex', conversation: 'work', parent: null, status: 'waiting' },
  ]
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  const top = section(await center(), '等你處理')
  await waitFor(() => expect(top.getByRole('button', { name: /Codex 等你回覆.*#7/ })).toBeTruthy())
  expect(top.getByRole('button', { name: /任務等你允許.*#7/ })).toBeTruthy()
})

test('the agents at work are folded away, and those that have stopped are not there', async () => {
  const agent = (id: string, state: string) => ({ tool: 'claude', id, project_id: 1, state, since: Date.now() })
  backend.answers.agents = () => [agent('a', 'busy'), agent('b', 'idle'), agent('c', 'idle')]
  render(<App />)
  await sidebar().findByRole('button', { name: /執行中/ })
  const all = await center()
  const running = section(all, '執行中')
  expect(running.getAllByRole('button')).toHaveLength(1)
  await userEvent.click(running.getByRole('button', { name: /執行中.*1/ }))
  expect(running.getAllByRole('button')).toHaveLength(2)
  expect(all.queryByText('已停下')).toBeNull()
  await userEvent.keyboard('{Escape}')
  // The user has asked for the agents here.
  await click('AI 狀態')
  expect(within(await screen.findByRole('region', { name: '執行中' })).getAllByRole('button')).toHaveLength(2)
})

test('a chat that is done again has one notice, and the user still hears of each', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  backend.say(READY)
  for (const words of ['first', 'second']) {
    await openProject('one')
    await userEvent.type(await composer(), `${words}{Enter}`)
    await openProject('two')
    backend.say(IDLE)
    await wait(20)
  }
  expect(backend.sent('notify')).toHaveLength(2)
  expect(section(await center(), '最近').getAllByRole('listitem')).toHaveLength(1)
})

test('do not disturb is one button until the user wants to choose', async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  const all = await center()
  expect(all.queryByRole('button', { name: '30 分鐘' })).toBeNull()
  await userEvent.click(all.getByRole('button', { name: '請勿打擾' }))
  await userEvent.click(all.getByRole('button', { name: '30 分鐘' }))
  expect(all.queryByRole('button', { name: '1 小時' })).toBeNull()
  const until = all.getByRole('button', { name: /^請勿打擾到 / })
  expect(document.activeElement).toBe(until)
  await userEvent.click(until)
  await userEvent.click(all.getByRole('button', { name: '結束請勿打擾' }))
  expect(all.getByRole('button', { name: '請勿打擾' })).toBeTruthy()
})

// New chats from the list.

const starter = async () => {
  const list = (await button('雲端…')).parentElement!
  return within(list).getByRole<HTMLButtonElement>('button', { name: '新對話' })
}

test('a new chat begins above the list of chats', async () => {
  render(<App />)
  await openProject('one')
  await click('對話')
  await userEvent.click(await starter())
  const menu = within(await screen.findByRole('menu'))
  expect(menu.getAllByRole('menuitem').map((one) => one.textContent)).toEqual([
    '與 Claude Code 的新對話', '與 Codex 的新對話', '與 Antigravity 的新對話',
  ])
  await userEvent.click(menu.getByRole('menuitem', { name: '與 Codex 的新對話' }))
  expect(await screen.findByRole('tab', { name: '與 Codex 的新對話' })).toBeTruthy()
  expect(await composer()).toBeTruthy()
})

test('without the folder of the project no chat can begin there', async () => {
  backend.answers.projects = () => [{ id: 1, name: 'one', path: 'C:\\work\\one', exists: false, auto_dispatch: false }]
  render(<App />)
  await openProject('one')
  await act(async () => (await button('對話')).click())
  expect((await starter()).disabled).toBe(true)
})
