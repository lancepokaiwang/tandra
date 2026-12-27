import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { button, click, composer, fakeBackend, IDLE, openProject, READY, wait } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
})

const chat = async (tool: string, ...events: unknown[]) => {
  render(<App />)
  await openProject('one')
  await click(`與 ${tool} 的新對話`)
  const input = await composer()
  backend.say(READY, ...events)
  return input
}
const acts = () => backend.sent('chat_act').map(({ act }) => act as Record<string, unknown>)
const saved = () => JSON.parse(localStorage.getItem('tandra.settings') ?? '{}')
const past = (id: string, title: string, tool = 'claude', at = Date.now() - 60_000) => ({
  tool, id, title, at, origin: 'terminal', resumable: true,
})
const listed = (...all: ReturnType<typeof past>[]) => {
  backend.answers.project_conversations = () =>
    ['claude', 'codex', 'antigravity'].map((tool) => ({ tool, conversations: all.filter((c) => c.tool === tool), error: null }))
}
const openList = async () => {
  render(<App />)
  await openProject('one')
  await click('對話')
}
const row = (name: RegExp) => screen.findByRole('button', { name })
const pick = async (name: RegExp, item: string) => {
  await userEvent.pointer({ keys: '[MouseRight]', target: await row(name) })
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}

test('the size of the conversation is shown, and it can be made shorter when it is nearly full', async () => {
  const input = await chat('Codex', { type: 'usage', used: 50_000, size: 200_000 })
  expect((await button('對話容量 25%')).title).toContain('50,000 / 200,000')
  expect(screen.queryByRole('button', { name: '壓縮' })).toBeNull()
  await userEvent.type(input, 'draft')
  backend.say({ type: 'usage', used: 170_000, size: 200_000 })
  await click('壓縮')
  expect(backend.sent('chat_send')).toMatchObject([{ text: '/compact', typed: true }])
  expect(input.value).toBe('draft')
})

test('the list of the agent is one line that opens, and goes when all is done', async () => {
  const step = (text: string, state: string) => ({ text, state })
  await chat('Codex', { type: 'todo', steps: [step('Read', 'done'), step('Write', 'active'), step('Check', 'pending')] })
  const bar = await screen.findByRole('group', { name: '待辦進度' })
  expect(bar.textContent).toContain('1/3')
  expect(bar.textContent).toContain('Write')
  expect(bar.textContent).not.toContain('Check')
  await userEvent.click(within(bar).getByRole('button', { name: '看全部' }))
  expect(within(bar).getAllByRole('listitem').map((one) => one.textContent)).toEqual(['Read', 'Write', 'Check'])
  backend.say({ type: 'todo', steps: [step('Read', 'done')] })
  expect(screen.queryByRole('group', { name: '待辦進度' })).toBeNull()
})

test('a new chat with Claude Code gets a title after its first turn, which the tool keeps, too', async () => {
  const input = await chat('Claude Code')
  await userEvent.type(input, 'please fix the login{Enter}')
  backend.say({ type: 'working' }, IDLE)
  await waitFor(() => expect(acts()).toEqual([{ type: 'title', about: 'please fix the login' }]))
  backend.say({ type: 'titled', title: 'Fix the login' })
  await screen.findByRole('tab', { name: /Fix the login/ })
  await waitFor(() => expect(acts().at(-1)).toEqual({ type: 'name', name: 'Fix the login' }))
  await userEvent.type(input, 'more{Enter}')
  backend.say({ type: 'working' }, IDLE)
  await wait(50)
  expect(acts()).toHaveLength(2)
})

test('no title is asked for if the user does not want that', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ autoTitle: false }))
  const input = await chat('Claude Code')
  await userEvent.type(input, 'hi{Enter}')
  backend.say({ type: 'working' }, IDLE)
  await wait(50)
  expect(acts()).toEqual([])
})

test('a name of the user stands everywhere, and can be taken back', async () => {
  listed(past('a', 'Old title'))
  await openList()
  await userEvent.click(await row(/Old title/))
  await pick(/Old title.*前/, '重新命名…')
  const field = await screen.findByRole('textbox', { name: /名稱/ })
  await userEvent.clear(field)
  await userEvent.type(field, 'Mine{Enter}')
  expect((await screen.findAllByText('Mine')).length).toBeGreaterThan(1)
  expect(saved().names).toEqual({ 'claude a': 'Mine' })
  backend.say({ type: 'titled', title: 'Of the tool' })
  expect(screen.queryByText('Of the tool')).toBeNull()
  await pick(/Mine.*前/, '重新命名…')
  await userEvent.clear(await screen.findByRole('textbox', { name: /名稱/ }))
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(saved().names).toEqual({}))
})

test('an open chat tells its tool the new name', async () => {
  listed(past('id-1', 'Old title', 'codex'))
  await chat('Codex', { type: 'settings', settings: [{ id: 'model', kind: 'model', value: 'm', options: [] }] })
  await click('對話')
  await pick(/Old title/, '重新命名…')
  const field = await screen.findByRole('textbox', { name: /名稱/ })
  await userEvent.clear(field)
  await userEvent.type(field, 'Mine{Enter}')
  expect(acts()).toEqual([{ type: 'name', name: 'Mine' }])
})

test('a message can be taken back in a new chat with all before it', async () => {
  await chat(
    'Codex',
    { type: 'text', id: 'u1', role: 'user', text: 'first', append: false },
    { type: 'anchor', message: 'u1', before: null, restore: null },
    { type: 'text', id: 'a1', role: 'agent', text: 'ok', append: false },
    { type: 'text', id: 'u2', role: 'user', text: 'second', append: false },
    { type: 'anchor', message: 'u2', before: 'turn-1', restore: null },
  )
  const all = await screen.findAllByRole('button', { name: '從這裡重來' })
  expect(all).toHaveLength(2)
  await userEvent.click(all[1]!)
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
  expect(backend.sent('chat_open')[1]).toMatchObject({ tool: 'codex', resume: 'id-1', fork: { upto: 'turn-1' } })
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: '訊息' }).value).toBe('second'))
})

test('the first message begins a chat with nothing before it, and none can be taken back during the work', async () => {
  const input = await chat('Codex')
  await userEvent.type(input, 'first{Enter}')
  backend.say({ type: 'working' }, { type: 'anchor', message: null, before: null, restore: null })
  expect(screen.queryByRole('button', { name: '從這裡重來' })).toBeNull()
  backend.say(IDLE)
  await click('從這裡重來')
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
  expect(backend.sent('chat_open')[1]).toMatchObject({ resume: null, fork: null })
})

test('the files that would change are listed first', async () => {
  const input = await chat('Claude Code')
  await userEvent.type(input, 'write it{Enter}')
  backend.say({ type: 'working' }, { type: 'anchor', message: null, before: 'x', restore: 'r' }, IDLE)
  await click('從這裡重來')
  const restores = () => acts().filter(({ type }) => type === 'restore')
  expect(restores()).toEqual([{ type: 'restore', message: 'r', dry: true }])
  backend.say({ type: 'restored', message: 'r', files: ['C:\\work\\one\\src\\a.ts'], done: false, error: null })
  const dialog = await screen.findByRole('dialog', { name: '從這裡重來' })
  expect(dialog.textContent).toContain('src\\a.ts')
  expect(dialog.textContent).not.toContain('C:\\work')
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /檔案也還原/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: '從這裡重來' }))
  expect(restores()[1]).toEqual({ type: 'restore', message: 'r', dry: false })
  expect(backend.sent('chat_open')).toHaveLength(1)
  backend.say({ type: 'restored', message: 'r', files: [], done: false, error: 'locked' })
  await within(dialog).findByText(/locked/)
  await userEvent.click(within(dialog).getByRole('button', { name: '從這裡重來' }))
  backend.say({ type: 'restored', message: 'r', files: [], done: true, error: null })
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
  expect(backend.sent('chat_open')[1]).toMatchObject({ resume: 'id-1', fork: { upto: 'x' } })
})

test('without files to bring back nobody is asked', async () => {
  const input = await chat('Claude Code')
  await userEvent.type(input, 'hi{Enter}')
  backend.say({ type: 'working' }, { type: 'anchor', message: null, before: 'x', restore: 'r' }, IDLE)
  await click('從這裡重來')
  backend.say({ type: 'restored', message: 'r', files: [], done: false, error: null })
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
  expect(screen.queryByRole('dialog', { name: '從這裡重來' })).toBeNull()
})

test('a conversation can go on twice', async () => {
  listed(past('a', 'Old title', 'antigravity'))
  await openList()
  await pick(/Old title/, '分出新對話')
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(1))
  expect(backend.sent('chat_open')[0]).toMatchObject({ tool: 'antigravity', resume: 'a', fork: { upto: null } })
  await screen.findByRole('tab', { name: /Old title（分出）/ })
  expect(await screen.findByText(/共用同一個資料夾/)).toBeTruthy()
  backend.say({ ...READY, conversation: 'b' })
  await waitFor(() => expect(saved().names).toEqual({ 'antigravity b': 'Old title（分出）' }))
})

test('a fork that failed to open is made again, and not lost', async () => {
  listed(past('a', 'Old title'))
  await openList()
  await pick(/Old title/, '分出新對話')
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(1))
  backend.say({ type: 'closed', error: 'gone' })
  await click('重新連線')
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(2))
  expect(backend.sent('chat_open')[1]).toMatchObject({ resume: 'a', fork: { upto: null } })
})

test('a question beside the work has its own card and no turn', async () => {
  const input = await chat('Codex')
  await userEvent.type(input, 'work{Enter}')
  backend.say({ type: 'working' })
  await userEvent.type(input, '/btw what is x?{Enter}')
  const [asked] = acts()
  expect(asked).toMatchObject({ type: 'aside', question: 'what is x?' })
  expect(input.value).toBe('')
  expect(backend.sent('chat_send')).toHaveLength(1)
  const card = await screen.findByRole('group', { name: '順便問一下' })
  expect(card.textContent).toContain('正在回答')
  backend.say({ type: 'aside', id: 'other', text: 'wrong', error: null })
  expect(card.textContent).not.toContain('wrong')
  backend.say({ type: 'aside', id: asked!.id, text: 'It is **y**.', error: null })
  expect(card.textContent).toContain('It is y.')
  await userEvent.click(within(card).getByRole('button', { name: '關閉' }))
  expect(screen.queryByRole('group', { name: '順便問一下' })).toBeNull()
})

test('Antigravity has no questions beside the work, so it is a message', async () => {
  const input = await chat('Antigravity')
  await userEvent.type(input, '/btw what?{Enter}')
  expect(acts()).toEqual([])
  expect(backend.sent('chat_send')).toMatchObject([{ text: '/btw what?' }])
})

test('a picture that was made is shown', async () => {
  backend.answers.picture = () => ({ kind: 'image', data_url: 'data:image/png;base64,AA' })
  await chat('Codex', { type: 'picture', id: 'p', path: 'C:\\pics\\cat.png' })
  const picture = await screen.findByRole<HTMLImageElement>('img', { name: 'cat.png' })
  expect(picture.src).toContain('data:image/png')
})

test('an answer that links to a picture of the project shows it, but none of the web', async () => {
  backend.answers.project_file = () => ({ kind: 'image', data_url: 'data:image/png;base64,AA' })
  await chat('Claude Code', {
    type: 'text', id: 'a', role: 'agent', append: false, text: 'See [it](out/cat.png) and [that](https://x.test/dog.png).',
  })
  const picture = await screen.findByRole<HTMLImageElement>('img', { name: 'out/cat.png' })
  expect(picture.src).toContain('data:image/png')
  expect(backend.sent('project_file').map(({ path }) => path)).toEqual(['out/cat.png'])
})

const DIFF = ['@@ -1,2 +1,2 @@', ' same', '-old', '+new', ''].join('\n')
test('comments on a change go into the message of a chat', async () => {
  backend.answers.project_changes = () => [
    { path: '', branch: 'main', changes: [{ path: 'src/a.ts', old_path: null, kind: 'modified', repo: '' }] },
  ]
  backend.answers.project_diff = () => ({ text: DIFF, truncated: false })
  const input = await chat('Codex')
  await userEvent.type(input, 'draft')
  await click(/^變更/)
  await userEvent.click(await row(/a\.ts/))
  await click('對第 2 行留言')
  await userEvent.type(await screen.findByRole('textbox', { name: '意見' }), 'use a better name')
  await click('加入')
  expect(screen.getByText('use a better name')).toBeTruthy()
  await click('送給 AI')
  await userEvent.click((await screen.findAllByRole('menuitem'))[0]!)
  const text = (await composer()).value
  expect(text).toMatch(/^draft\n\n/)
  expect(text).toContain('src/a.ts:2')
  expect(text).toContain('new')
  expect(text).toContain('use a better name')
  expect(backend.sent('chat_send')).toEqual([])
  expect(screen.queryByText('1 則留言')).toBeNull()
})

test('servers show only when they do not work', async () => {
  const server = { name: 'linear', state: 'failed', error: 'refused', can_connect: true }
  await chat('Claude Code')
  expect(screen.queryByRole('button', { name: /外部工具/ })).toBeNull()
  backend.say({ type: 'servers', servers: [server] })
  await click('1 個外部工具無法使用')
  expect(screen.getByRole('group', { name: '外部工具' }).textContent).toMatch(/linear.*連不上.*refused/)
  await click('重新連線')
  expect(acts()).toEqual([{ type: 'connect', server: 'linear' }])
  backend.say({ type: 'servers', servers: [] })
  expect(screen.queryByRole('group', { name: '外部工具' })).toBeNull()
})

test('a conversation in the archive stands at the end, until something new is in it', async () => {
  listed(past('a', 'Old title'), past('b', 'Other'))
  await openList()
  await pick(/Old title/, '封存')
  await waitFor(() => expect(screen.queryByRole('button', { name: /Old title/ })).toBeNull())
  await click('已封存（1）')
  await pick(/Old title/, '取消封存')
  await waitFor(() => expect(screen.queryByRole('button', { name: '已封存（1）' })).toBeNull())
  await pick(/Old title/, '封存')
  await click('已封存（1）')
  listed(past('a', 'Old title', 'claude', Date.now() + 5000), past('b', 'Other'))
  await click('重新整理')
  await waitFor(() => expect(screen.queryByRole('button', { name: '已封存（1）' })).toBeNull())
  await row(/Old title/)
})
