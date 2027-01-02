import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { groupSteps } from './steps'
import { click, composer, fakeBackend, IDLE, openProject, READY, sidebar } from './test-app'

vi.mock('./steps', async (real) => {
  const all = await real<typeof import('./steps')>()
  return { ...all, groupSteps: vi.fn(all.groupSteps) }
})

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
  backend.answers.project_changes = () => [{ path: '', branch: 'main', changes: [] }]
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})
afterEach(() => void vi.useRealTimers())

/** In steps, so that the page is drawn in between. */
const pass = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 250)))
}
const reads = () => backend.sent('project_changes').length
/** How often the changes are read in this time. */
const during = async (ms: number) => {
  const before = reads()
  await pass(ms)
  return reads() - before
}

test('changes are read seldom, and more often while the user looks at them', async () => {
  render(<App />)
  await openProject('one')
  await pass(100)
  const aside = await during(20_000)
  expect(aside).toBeGreaterThanOrEqual(3)
  expect(aside).toBeLessThanOrEqual(5)
  // The tasks are still up to date.
  const tasks = backend.sent('project_tasks').length
  await pass(5_000)
  expect(backend.sent('project_tasks').length - tasks).toBeGreaterThanOrEqual(4)

  const before = reads()
  await click(/^變更/)
  await pass(50)
  expect(reads() - before, 'at once').toBe(1)
  const seen = await during(20_000)
  expect(seen).toBeGreaterThanOrEqual(9)
  expect(seen).toBeLessThanOrEqual(11)
})

test('changes are read at once when the user asks, comes back, or an agent has finished', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  backend.say(READY, { type: 'working' })
  await pass(100)
  const now = async (what: () => unknown) => {
    const before = reads()
    await what()
    await pass(50)
    return reads() - before
  }
  expect(await now(() => backend.say(IDLE))).toBe(1)
  expect(await now(() => click('重新整理'))).toBe(1)
  expect(await now(() => act(() => void window.dispatchEvent(new Event('focus'))))).toBe(1)
})

test('changes are read at once after a turn, also if the next message waits already', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  backend.say(READY, { type: 'working' })
  await pass(100)
  await userEvent.type(await composer(), 'next{Enter}')
  await pass(100)
  const before = reads()
  backend.say(IDLE)
  await pass(50)
  expect(backend.sent('chat_send').map((one) => JSON.stringify(one)).join()).toContain('next')
  expect(reads() - before).toBe(1)
})

test('an open change is read as often as the list of the changes', async () => {
  backend.answers.project_changes = () => [
    { path: '', branch: 'main', changes: [{ path: 'new.ts', old_path: null, kind: 'modified', repo: '' }] },
  ]
  backend.answers.project_diff = () => ({ text: '@@ -1 +1 @@\n-a\n+b\n', truncated: false })
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  await pass(100)
  await userEvent.click(screen.getByRole('button', { name: /new\.ts/ }))
  await pass(100)
  const before = backend.sent('project_diff').length
  expect(before).toBeGreaterThanOrEqual(1)
  await pass(20_000)
  const seen = backend.sent('project_diff').length - before
  expect(seen).toBeGreaterThanOrEqual(9)
  expect(seen).toBeLessThanOrEqual(11)
})

test('a read that began before an agent has finished does not hold the next one up', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  backend.say(READY, { type: 'working' })
  await pass(100)
  backend.answers.project_changes = () => new Promise(() => {})
  await pass(6_000)
  const late = [{ path: '', branch: 'main', changes: [{ path: 'new.ts', old_path: null, kind: 'added', repo: '' }] }]
  backend.answers.project_changes = () => late
  backend.say(IDLE)
  await pass(50)
  expect(screen.getByRole('tab', { name: /^變更/ }).textContent).toContain('1')
})

test('nothing is read for a project that is not on the screen', async () => {
  render(<App />)
  await openProject('one')
  await pass(100)
  await openProject('two')
  await pass(100)
  const before = backend.sent('project_changes').filter(({ projectId }) => projectId === 1).length
  await pass(20_000)
  expect(backend.sent('project_changes').filter(({ projectId }) => projectId === 1)).toHaveLength(before)
})

test('the filter of the conversations stays while the user looks at something else', async () => {
  const one = (id: string, title: string) => ({ tool: 'codex', id, title, at: new Date().toISOString(), resumable: true })
  backend.answers.project_conversations = () => [{ tool: 'codex', conversations: [one('a', 'The plan'), one('b', 'Other')], error: null }]
  render(<App />)
  await openProject('one')
  await click(/^對話/)
  const box = () => screen.findByRole<HTMLInputElement>('searchbox', { name: '篩選對話' })
  await userEvent.type(await box(), 'plan')
  const list = () => within(screen.getByRole('list', { name: '對話' })).getAllByRole('button').map((row) => row.textContent)
  await waitFor(() => expect(list()).toHaveLength(1))
  await click(/^任務/)
  expect(screen.queryByRole('searchbox', { name: '篩選對話' })).toBeNull()
  const before = backend.sent('project_conversations').length
  await pass(10_000)
  expect(backend.sent('project_conversations')).toHaveLength(before)
  await click(/^對話/)
  expect((await box()).value).toBe('plan')
  await waitFor(() => expect(list()).toHaveLength(1))
  // Another project has its own.
  await openProject('two')
  await click(/^對話/)
  expect((await box()).value).toBe('')
})

test('a chat is not drawn again when only files and tasks are read', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  backend.say(READY, { type: 'text', id: 'a', role: 'assistant', text: 'hello', delta: false }, IDLE)
  await pass(1_000)
  const drawn = vi.mocked(groupSteps)
  drawn.mockClear()
  await pass(10_000)
  expect(drawn).not.toHaveBeenCalled()
  // It still does what it did.
  backend.say({ type: 'text', id: 'b', role: 'assistant', text: 'more', delta: false })
  expect(drawn).toHaveBeenCalled()
})

test('what has happened last is only read for the overview', async () => {
  render(<App />)
  await pass(6_000)
  const before = backend.sent('recent_activity').length
  expect(before).toBeGreaterThanOrEqual(2)
  await openProject('one')
  await pass(11_000)
  expect(backend.sent('recent_activity')).toHaveLength(before)
  await userEvent.click(sidebar().getByRole('button', { name: '總覽' }))
  await pass(50)
  expect(backend.sent('recent_activity').length).toBe(before + 1)
})

test('the search does not read all conversations again within a few seconds', async () => {
  render(<App />)
  await openProject('one')
  const search = async () => {
    await userEvent.keyboard('{Control>}k{/Control}')
    await pass(100)
    act(() => document.querySelector('dialog')!.close())
    await pass(100)
  }
  const reads = () => backend.sent('project_conversations').length
  await search()
  const before = reads()
  expect(before).toBeGreaterThan(0)
  await search()
  expect(reads()).toBe(before)
  await pass(16_000)
  const later = reads()
  await search()
  expect(reads()).toBeGreaterThan(later)
})

const fillStorage = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })

test('a full storage does not stop the window', async () => {
  localStorage.setItem('tandra.settings', '{}')
  render(<App />)
  await openProject('one')
  fillStorage()
  await openProject('two')
  await click('收合檔案清單')
  expect(await screen.findByRole('button', { name: '展開檔案清單' })).toBeTruthy()
  // Another setting does not bring the first one back.
  await click('固定展開側欄')
  act(() => void window.dispatchEvent(new Event('focus')))
  expect(screen.getByRole('button', { name: '展開檔案清單' })).toBeTruthy()
})

test('with a full storage a schedule is not sent again and again, and the user hears of it', async () => {
  const next = new Date(Date.now() + 20_000).toISOString()
  const plan = { title: 'Nightly', prompt: 'check it', project: 1, tool: 'claude', on: true, next, last: null, missed: null }
  const all = [{ ...plan, id: 'a', rule: { kind: 'hourly', every: 6 } }, { ...plan, id: 'b', title: 'Off', rule: { kind: 'hourly', every: 6 } }]
  localStorage.setItem('tandra.schedules', JSON.stringify(all))
  render(<App />)
  await openProject('one')
  fillStorage()
  await click('排程')
  await userEvent.click(screen.getByRole('checkbox', { name: /Off/ }))
  await pass(90_000)
  // It could run twice, because nothing keeps that it has run.
  expect(backend.sent('chat_send')).toEqual([])
  expect(screen.getByRole('alert').textContent).toMatch(/Nightly.*儲存空間/)
  expect(backend.sent('notify').length).toBeLessThanOrEqual(1)
  expect(screen.getByRole('checkbox', { name: /Off/ })).toHaveProperty('checked', false)
})
