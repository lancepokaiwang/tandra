import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { button, click, DISPATCH, fakeBackend, openProject, TASK } from './test-app'
import { needOf } from './tasks'
import type { Task } from './api'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  backend = fakeBackend()
})

const tasks = (...all: object[]) => {
  backend.answers.open_tasks = backend.answers.project_tasks = () => all
}
const openTasks = async () => {
  render(<App />)
  await openProject('one')
  await click(/^任務/)
}
const openTask = async () => {
  await openTasks()
  await click(/Login page/)
  await screen.findByRole('heading', { name: '#7 Login page' })
}
const PAUSED = { ...TASK, paused: 'Waits for the design' }
const LIST = [
  { id: 1, text: 'Tests pass', done: true },
  { id: 2, text: 'Has a hint', done: false },
]
const NOTE = { id: 4, title: 'Build', content: 'Use cargo xtask', from: 'codex', updated_at: '2026-01-01T00:00:00Z' }

test('the user pauses a task and has to say why', async () => {
  tasks(TASK)
  await openTask()
  await click('暫停…')
  const dialog = within(await screen.findByRole('dialog', { name: '暫停任務' }))
  const pause = dialog.getByRole('button', { name: '暫停' }) as HTMLButtonElement
  expect(pause.disabled).toBe(true)
  await userEvent.type(dialog.getByLabelText('原因'), ' Waits for the design ')
  tasks(PAUSED)
  await userEvent.click(pause)
  expect(backend.sent('pause_task')).toEqual([{ projectId: 1, taskId: 7, reason: 'Waits for the design' }])
  expect(await screen.findByRole('button', { name: '繼續' })).toBeTruthy()
})

test('a paused task says why, cannot be handed over, and goes on again', async () => {
  tasks({ ...PAUSED, latest_dispatch: { ...DISPATCH, status: 'failed', attempts: 1 } })
  await openTasks()
  const group = within(await screen.findByRole('region', { name: '已暫停' }))
  expect(group.getByText('Waits for the design')).toBeTruthy()
  await userEvent.click(group.getByRole('button', { name: /Login page/ }))
  const over = within(await screen.findByRole('group', { name: '交接給' }))
  for (const one of over.getAllByRole('button')) expect((one as HTMLButtonElement).disabled).toBe(true)
  expect(((await button('重試')) as HTMLButtonElement).disabled).toBe(true)
  tasks(TASK)
  await click('繼續')
  expect(backend.sent('pause_task')).toEqual([{ projectId: 1, taskId: 7, reason: null }])
  await waitFor(() => expect(screen.queryByRole('button', { name: '繼續' })).toBeNull())
  expect(document.activeElement?.tagName).toBe('ARTICLE')
})

test('a paused task asks for nothing, unless an agent has a question or its run holds up others', () => {
  const failed = { ...PAUSED, latest_dispatch: { ...DISPATCH, status: 'failed' } } as unknown as Task
  expect(needOf(failed)).toBeUndefined()
  expect(needOf({ ...failed, status: 'waiting' })).toBe('answer')
  const waiting = { ...PAUSED, latest_dispatch: { ...DISPATCH, status: 'waiting' } } as unknown as Task
  expect(needOf(waiting)).toBe('answer')
})

test('the menu of a task pauses it and lets it go on', async () => {
  tasks(PAUSED)
  await openTasks()
  await userEvent.pointer({ keys: '[MouseRight]', target: await button(/Login page/) })
  await userEvent.click(await screen.findByRole('menuitem', { name: '繼續' }))
  expect(backend.sent('pause_task')).toEqual([{ projectId: 1, taskId: 7, reason: null }])
})

test('the checklist shows how far the task is, and can be ticked', async () => {
  tasks({ ...TASK, checklist: LIST })
  await openTasks()
  expect((await button(/Login page/)).textContent).toContain('1/2')
  await click(/Login page/)
  const list = within(await screen.findByRole('region', { name: '完成條件' }))
  expect((list.getByRole('checkbox', { name: 'Tests pass' }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(list.getByRole('checkbox', { name: 'Has a hint' }))
  expect(backend.sent('check_item')).toEqual([{ projectId: 1, taskId: 7, item: 2, done: true }])
})

test('an item that could not be ticked says so', async () => {
  tasks({ ...TASK, checklist: LIST })
  backend.answers.check_item = () => Promise.reject({ code: 'invalid', detail: 'read the task again' })
  await openTask()
  const box = (await screen.findByRole('checkbox', { name: 'Has a hint' })) as HTMLInputElement
  await userEvent.click(box)
  expect((await screen.findByRole('alert')).textContent).toContain('read the task again')
  expect(box.checked).toBe(false)
})

test('the checklist is written with one item per line', async () => {
  tasks({ ...TASK, checklist: LIST })
  await openTask()
  await click('編輯…')
  const field = (await screen.findByRole('textbox', { name: /^完成條件/ })) as HTMLTextAreaElement
  expect(field.value).toBe('Tests pass\nHas a hint')
  await userEvent.type(field, '\n\n Is fast ')
  await click('儲存')
  await waitFor(() =>
    expect(backend.sent('update_task')).toEqual([{ projectId: 1, taskId: 7, checklist: ['Tests pass', 'Has a hint', 'Is fast'], checklistBefore: ['Tests pass', 'Has a hint'] }]),
  )
})

test('a new task can have a checklist', async () => {
  tasks(TASK)
  backend.answers.create_task = () => 8
  await openTasks()
  await click('新增任務')
  const dialog = within(await screen.findByRole('dialog', { name: '新增任務' }))
  await userEvent.type(dialog.getByLabelText('標題'), 'Sign up')
  await userEvent.type(dialog.getByLabelText(/^完成條件/), 'One\nTwo')
  await userEvent.click(dialog.getByRole('button', { name: '建立' }))
  expect(backend.sent('create_task')[0]).toMatchObject({ checklist: ['One', 'Two'] })
})

test('a task shows the latest progress, and all of it with the pauses in its history', async () => {
  const progress = { id: 1, task_id: 7, from: 'codex', done: 'The form', next: 'The tests', files: ['src/form.ts'], at: '2026-01-03T00:00:00Z' }
  tasks({ ...TASK, latest_progress: progress })
  backend.answers.task_history = () => ({
    events: [{ task_id: 7, from: null, to: 'todo', at: '2026-01-01T00:00:00Z' }],
    handoffs: [],
    dispatches: [],
    progress: [progress],
    pauses: [
      { reason: 'Lunch', at: '2026-01-04T00:00:00Z' },
      { reason: null, at: '2026-01-05T00:00:00Z' },
    ],
  })
  await openTask()
  const latest = await screen.findByRole('region', { name: '最新進度' })
  expect(latest.textContent).toContain('The tests')
  expect(latest.textContent).toContain('src/form.ts')
  const rows = within(await screen.findByRole('region', { name: '經過' })).getAllByRole('listitem')
  expect(rows.map((row) => /繼續|暫停|儲存了進度|新任務/.exec(row.textContent!)?.[0])).toEqual(['繼續', '暫停', '儲存了進度', '新任務'])
  expect(rows[1]!.textContent).toContain('Lunch')
})

test('the notes of a project can be read, added, changed and deleted', async () => {
  let notes = [NOTE]
  backend.answers.notes = () => notes
  await openTasks()
  await click(/^專案記事/)
  expect(await screen.findByText('Use cargo xtask')).toBeTruthy()

  await click('新增記事')
  let dialog = within(await screen.findByRole('dialog', { name: '新增記事' }))
  await userEvent.type(dialog.getByLabelText('標題'), 'Port')
  await userEvent.type(dialog.getByLabelText('內容'), 'It is 8080')
  notes = [{ ...NOTE, id: 5, title: 'Port', content: 'It is 8080' }, NOTE]
  await userEvent.click(dialog.getByRole('button', { name: '儲存' }))
  expect(backend.sent('save_note')).toEqual([{ projectId: 1, id: null, title: 'Port', content: 'It is 8080' }])
  expect(await screen.findByText('It is 8080')).toBeTruthy()

  await click('編輯「Build」')
  dialog = within(await screen.findByRole('dialog', { name: '編輯記事' }))
  await userEvent.type(dialog.getByLabelText('內容'), ' test')
  await userEvent.click(dialog.getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(backend.sent('save_note')[1]).toEqual({ projectId: 1, id: 4, title: 'Build', content: 'Use cargo xtask test' }))

  await click('刪除「Port」')
  dialog = within(await screen.findByRole('dialog', { name: '要刪除這則記事嗎？' }))
  notes = [NOTE]
  await userEvent.click(dialog.getByRole('button', { name: '刪除' }))
  expect(backend.sent('delete_note')).toEqual([{ projectId: 1, id: 5 }])
  await waitFor(() => expect(screen.queryByText('It is 8080')).toBeNull())
})

test('a note that an agent has changed meanwhile is not overwritten at once', async () => {
  let notes = [NOTE]
  backend.answers.notes = () => notes
  await openTasks()
  await click(/^專案記事/)
  await click('編輯「Build」')
  const dialog = within(await screen.findByRole('dialog', { name: '編輯記事' }))
  await userEvent.type(dialog.getByLabelText('內容'), ' test')
  notes = [{ ...NOTE, content: 'Use make', updated_at: '2026-01-02T00:00:00Z' }]
  await userEvent.click(dialog.getByRole('button', { name: '儲存' }))
  expect((await dialog.findByRole('alert')).textContent).toContain('Use make')
  expect(backend.sent('save_note')).toEqual([])
  // The user has seen it, and saves anyway.
  await userEvent.click(dialog.getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(backend.sent('save_note')).toHaveLength(1))
})

test('a project without notes offers the first one', async () => {
  tasks(TASK)
  await openTasks()
  await click(/^專案記事/)
  expect(await screen.findByText(/AI 會把環境/)).toBeTruthy()
  expect(await button('新增記事')).toBeTruthy()
})
