import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, composer, DISPATCH, fakeBackend, IDLE, openProject, READY, sidebar, TASK, wait } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  backend = fakeBackend()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

/** What the page does when the user comes back to it. */
const lookAgain = async () => {
  act(() => void window.dispatchEvent(new Event('focus')))
  await wait(20)
}
const tasks = (...all: object[]) => {
  backend.answers.open_tasks = backend.answers.project_tasks = () => all
}
const notices = async () => {
  await userEvent.click(sidebar().getByRole('button', { name: /^通知/ }))
  return within(await screen.findByRole('dialog', { name: '通知' }))
}
const chatOf = (id: string, title: string, at = 1000, tool = 'claude') => ({ tool, id, title, at, origin: 'terminal', resumable: true })
const conversations = (...all: ReturnType<typeof chatOf>[]) => {
  backend.answers.project_conversations = () => [{ tool: 'claude', conversations: all, error: null }]
}

// What needs the user.

test('a task that waits for permission is news, and leads to the task', async () => {
  tasks(TASK)
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await wait(20)
  tasks({ ...TASK, latest_dispatch: DISPATCH })
  await lookAgain()
  // It counts, and its project is marked.
  expect(sidebar().getByRole('button', { name: /^通知/ }).textContent).toContain('1')
  expect(sidebar().getByRole('button', { name: /^one/ }).textContent).toContain('等你回覆')
  const center = await notices()
  await userEvent.click(center.getByRole('button', { name: /任務等你允許.*Login page/ }))
  expect(await screen.findByRole('heading', { name: '#7 Login page' })).toBeTruthy()
})

test('what already waited at the start makes no noise, but is there', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  tasks({ ...TASK, latest_dispatch: DISPATCH })
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await wait(20)
  await lookAgain()
  expect([...backend.sent('notify'), ...backend.sent('audio_output')]).toEqual([])
  const center = within((await notices()).getByRole('region', { name: '等你處理' }))
  expect(center.getByRole('button', { name: /任務等你允許.*Login page/ })).toBeTruthy()
})

test('a failed dispatch is news, but not what the user has set by hand', async () => {
  tasks(TASK)
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await userEvent.pointer({ keys: '[MouseRight]', target: await button(/Login page/) })
  tasks({ ...TASK, status: 'waiting' })
  await userEvent.click(await screen.findByRole('menuitem', { name: /等你/ }))
  await wait(20)
  // It waits, but the user knows that.
  expect(sidebar().getByRole('button', { name: /^通知/ }).textContent).not.toMatch(/\d/)
  tasks({ ...TASK, status: 'in_progress', latest_dispatch: { ...DISPATCH, status: 'failed', attempts: 1 } })
  await lookAgain()
  expect(sidebar().getByRole('button', { name: /^通知/ }).textContent).toContain('1')
  const center = await notices()
  expect(center.getByRole('button', { name: /任務已停下.*Login page/ })).toBeTruthy()
})

test('a chat that ends behind another tab of the same project is not read yet', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  backend.say(READY)
  await userEvent.type(await composer(), 'first{Enter}')
  backend.say({ type: 'working' })
  await userEvent.dblClick(await button('notes.txt'))
  backend.say(IDLE)
  await wait(20)
  const bell = () => sidebar().getByRole('button', { name: /^通知/ }).textContent
  expect(bell()).toContain('1')
  // It is read once the user sees it.
  await userEvent.click(screen.getByRole('tab', { name: /first/ }))
  await waitFor(() => expect(bell()).not.toContain('1'))
})

test('notices are there again after a restart', async () => {
  tasks(TASK)
  const page = render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await wait(20)
  tasks({ ...TASK, latest_dispatch: { ...DISPATCH, status: 'failed', attempts: 1 } })
  await lookAgain()
  page.unmount()
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  expect((await notices()).getByRole('button', { name: /任務已停下/ })).toBeTruthy()
})

// Tasks by hand.

test('the user can write a new task', async () => {
  tasks(TASK)
  backend.answers.create_task = () => 8
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click('新增任務')
  const dialog = within(await screen.findByRole('dialog', { name: '新增任務' }))
  await userEvent.type(dialog.getByLabelText('標題'), ' Sign up ')
  await userEvent.type(dialog.getByLabelText('說明'), 'With mail')
  await userEvent.selectOptions(dialog.getByLabelText('負責的 AI'), 'claude-code')
  await userEvent.click(await dialog.findByRole('checkbox', { name: /#7/ }))
  tasks(TASK, { ...TASK, id: 8, title: 'Sign up' })
  await userEvent.click(dialog.getByRole('button', { name: '建立' }))
  expect(backend.sent('create_task')).toEqual([
    { projectId: 1, title: 'Sign up', description: 'With mail', assignee: 'claude-code', parentId: null, after: [7], checklist: [] },
  ])
  expect(await screen.findByRole('heading', { name: '#8 Sign up' })).toBeTruthy()
})

test('a new task from the overview says for which project', async () => {
  backend.answers.create_task = () => 8
  render(<App />)
  await click('新增任務')
  const dialog = within(await screen.findByRole('dialog', { name: '新增任務' }))
  await userEvent.selectOptions(dialog.getByLabelText('專案'), 'two')
  await userEvent.type(dialog.getByLabelText('標題'), 'Sign up')
  await userEvent.click(dialog.getByRole('button', { name: '建立' }))
  await waitFor(() => expect(backend.sent('create_task')[0]).toMatchObject({ projectId: 2, title: 'Sign up', assignee: null }))
})

test('a task can lose its agent', async () => {
  tasks(TASK)
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/Login page/)
  await click('編輯…')
  await userEvent.selectOptions(await screen.findByLabelText('負責的 AI'), '未指派')
  await click('儲存')
  await waitFor(() => expect(backend.sent('update_task')).toEqual([{ projectId: 1, taskId: 7, unassign: true }]))
})

test('a task shows what has happened to it', async () => {
  tasks(TASK)
  backend.answers.task_history = () => ({
    events: [
      { task_id: 7, from: null, to: 'todo', at: '2026-01-01T00:00:00Z' },
      { task_id: 7, from: 'todo', to: 'in_progress', at: '2026-01-02T00:00:00Z' },
    ],
    handoffs: [{ id: 1, from: 'claude-code', to: 'codex', done: 'The form', next: 'The tests', at: '2026-01-03T00:00:00Z' }],
    dispatches: [{ ...DISPATCH, status: 'finished', created_at: '2026-01-04T00:00:00Z' }],
    progress: [],
    pauses: [],
  })
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/Login page/)
  const rows = within(await screen.findByRole('region', { name: '經過' })).getAllByRole('listitem')
  expect(rows.map((row) => /新任務|開始進行|交接給|派/.exec(row.textContent!)?.[0])).toEqual(['派', '交接給', '開始進行', '新任務'])
  expect(rows[1]!.textContent).toContain('The tests')
})

test('all decisions of a project can be read', async () => {
  backend.answers.decisions = () => [{ id: 1, content: 'Use SQLite', reason: 'One file', at: '2026-01-01T00:00:00Z' }]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/^決定/)
  expect(await screen.findByText('Use SQLite')).toBeTruthy()
  expect(screen.getByText('One file')).toBeTruthy()
})

// Finding things.

test('files can be found by their name', async () => {
  render(<App />)
  await openProject('one')
  await userEvent.type(await screen.findByRole('searchbox', { name: '篩選檔案' }), 'main')
  await click(/main\.rs/)
  expect(await screen.findByRole('tab', { name: 'main.rs' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'notes.txt' })).toBeNull()
})

test('tasks and conversations can be filtered', async () => {
  tasks(TASK, { ...TASK, id: 8, title: 'Sign up', status: 'done' })
  conversations(chatOf('a', 'Fix it'), chatOf('b', 'Plan it'))
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await userEvent.type(await screen.findByRole('searchbox', { name: '篩選任務' }), 'sign')
  expect(await button(/Sign up/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Login page/ })).toBeNull()
  await click('對話')
  await userEvent.type(await screen.findByRole('searchbox', { name: '篩選對話' }), 'plan')
  expect(await button(/Plan it/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Fix it/ })).toBeNull()
})

test('Ctrl+K finds projects, files, tasks, conversations and actions', async () => {
  tasks(TASK)
  conversations(chatOf('a', 'Fix it'))
  render(<App />)
  await openProject('one')
  const find = async (text: string) => {
    await userEvent.keyboard('{Control>}k{/Control}')
    await userEvent.type(await screen.findByRole('combobox', { name: '搜尋' }), text)
    await wait(20)
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  await find('main.rs')
  expect(await screen.findByRole('tab', { name: 'main.rs' })).toBeTruthy()
  await find('login')
  expect(await screen.findByRole('heading', { name: '#7 Login page' })).toBeTruthy()
  await find('fix it')
  expect(await screen.findByRole('tab', { name: 'Fix it' })).toBeTruthy()
  await find('two')
  expect(await screen.findByRole('heading', { name: 'two' })).toBeTruthy()
  await find('codex 的新對話')
  expect(await screen.findByRole('tab', { name: '與 Codex 的新對話' })).toBeTruthy()
})

test('Ctrl+K belongs to the terminal while the user is in it', async () => {
  render(<App />)
  await openProject('one')
  await click('終端機')
  await waitFor(() => expect(document.activeElement?.closest('.screen')).toBeTruthy())
  await userEvent.keyboard('{Control>}k{/Control}')
  expect(screen.queryByRole('combobox', { name: '搜尋' })).toBeNull()
})

test('an agent outside of this window is shown in the list, with the place to answer', async () => {
  conversations(chatOf('a', 'Fix it'), chatOf('b', 'Plan it'))
  backend.answers.agents = () => [{ tool: 'claude', id: 'b', project_id: 1, state: 'waiting', since: 1 }]
  render(<App />)
  await wait(20)
  const center = await notices()
  await userEvent.click(await center.findByRole('button', { name: /Plan it/ }))
  const row = await button(/Plan it/)
  await waitFor(() => expect(document.activeElement).toBe(row))
  expect(await screen.findByText(/請回到它執行的地方回答/)).toBeTruthy()
  expect(backend.sent('chat_open')).toEqual([])
})

test('an agent that is folded away is unfolded', async () => {
  conversations(chatOf('boss', 'Plan it', 1000), chatOf('b', 'Take over', 2000))
  backend.answers.dispatch_links = () => [
    { dispatch_id: 3, task_id: 7, title: 'Login page', kind: 'work', agent: 'claude-code', conversation: 'b', parent: { agent: 'claude-code', conversation: 'boss' } },
  ]
  backend.answers.agents = () => [{ tool: 'claude', id: 'b', project_id: 1, state: 'busy', since: 1 }]
  render(<App />)
  await openProject('one')
  await click('對話')
  await button('「Plan it」派出的對話')
  expect(screen.queryByRole('button', { name: /執行 #7/ })).toBeNull()
  const center = await notices()
  await userEvent.click(center.getByRole('button', { name: /執行中/ }))
  await userEvent.click(await center.findByRole('button', { name: /執行中.*Take over/ }))
  await waitFor(() => expect(document.activeElement?.textContent).toContain('執行 #7'))
})

test('news of a chat whose tab is closed opens the conversation', async () => {
  conversations({ ...chatOf('id-1', 'Fix it'), tool: 'codex' })
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  backend.say(READY)
  await userEvent.type(await composer(), 'first{Enter}')
  backend.say({ type: 'working' })
  backend.say(IDLE)
  await userEvent.click((await screen.findAllByRole('button', { name: /^關閉 / }))[0]!)
  const center = await notices()
  await userEvent.click(center.getByRole('button', { name: /first/ }))
  await waitFor(() => expect(backend.sent('chat_open').at(-1)).toMatchObject({ resume: 'id-1' }))
})

// Smaller things.

test('the user can close an error', async () => {
  backend.answers.project_in_vscode = () => Promise.reject({ code: 'vscode', detail: 'not found' })
  render(<App />)
  await openProject('one')
  await click(/VS Code/)
  const alert = await screen.findByRole('alert')
  await userEvent.click(within(alert.parentElement!).getByRole('button', { name: '關閉訊息' }))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('the editor keeps its cursor and its undo when the language changes', async () => {
  render(<App />)
  await openProject('one')
  await click('notes.txt')
  await waitFor(() => expect(document.querySelector('.cm-content')).toBeTruthy())
  const before = document.querySelector('.cm-content')
  await userEvent.click(sidebar().getByRole('button', { name: '設定' }))
  await userEvent.selectOptions(await screen.findByLabelText('語言'), 'en')
  await waitFor(() => expect(document.querySelector('.cm-content')?.getAttribute('aria-label')).toMatch(/^Text|text/))
  expect(document.querySelector('.cm-content')).toBe(before)
})

test('the marked section of the settings follows the page again after a click', async () => {
  render(<App />)
  await userEvent.click(sidebar().getByRole('button', { name: '設定' }))
  const nav = within(await screen.findByRole('navigation', { name: '設定' }))
  await userEvent.click(nav.getByRole('button', { name: '通知' }))
  const pages = document.querySelector('.pages')!
  const scroll = () => act(() => void pages.dispatchEvent(new Event('scroll', { bubbles: true })))
  // jsdom has no sizes, so every scroll is at the end. Right after the click, that keeps the section.
  scroll()
  expect(nav.getByRole('button', { name: '通知' }).getAttribute('aria-current')).toBe('true')
  await wait(1100)
  scroll()
  expect(nav.getByRole('button', { name: '通知' }).getAttribute('aria-current')).toBeNull()
})

