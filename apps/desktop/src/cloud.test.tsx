import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { cloudId, cloudLink, forgetSent, SentToCloud, sessionFinder } from './cloud'
import { click, fakeBackend, openProject } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
  backend.answers.project_changes = () => [repo('')]
  backend.answers.terminal_cloud = () => 9
  backend.answers['plugin:opener|open_url'] = () => null
})

const ID = 'session_01HJKLMNOPQRSTUVWXYZ'
const bytes = (text: string) => new TextEncoder().encode(text)

test('a link or an id of a chat in the cloud is understood, and nothing else', () => {
  for (const text of [ID, ` ${ID}\n`, `claude.ai/code/${ID}`, `https://claude.ai/code/${ID}?from=cli&m=0`, `https://claude.ai/code/${ID}#a`])
    expect(cloudId(text)).toBe(ID)
  expect(cloudId('cse_1a-B')).toBe('cse_1a-B')
  for (const text of ['', 'abc', 'https://claude.ai/chat/1', `https://evil.example/code/${ID}`, `${ID} --help`, 'https://claude.ai/code/routines', `look at ${ID}`])
    expect(cloudId(text)).toBeUndefined()
  expect(cloudLink(ID)).toBe(`https://claude.ai/code/${ID}`)
})

test('the new chat is found in what the terminal shows, also in parts and with colours', () => {
  const find = sessionFinder('Fix it')
  expect(find(bytes('Created cloud session: Fix it\r\nView: \x1b[34mhttps://claude.ai/code/session_01HJ'))).toBeUndefined()
  expect(find(bytes('KLMNOPQRSTUVWXYZ\x1b[0m?m=0\r\n'))).toBe(ID)
})

test('an id that was cut at the end of a line is completed by a later one', () => {
  const find = sessionFinder('Fix it')
  expect(find(bytes('https://claude.ai/code/session_01HJ\r\nKLMN'))).toBe('session_01HJ')
  expect(find(bytes(`\r\nResume with: claude --teleport ${ID}\r\n`))).toBe(ID)
  // Another one that is only mentioned later does not take its place.
  expect(find(bytes('claude --teleport session_other \r\n'))).toBe(ID)
})

test('a link in the words of the user is not the new chat', () => {
  const find = sessionFinder('Go on with https://claude.ai/code/session_old')
  expect(find(bytes('Created: Go on with https://claude.ai/code/session_old\r\n'))).toBeUndefined()
  expect(find(bytes(`View: https://claude.ai/code/${ID}\r\n`))).toBe(ID)
})

test('what was sent is kept for each project until it is removed', () => {
  const sent = new SentToCloud(1)
  const first = sent.add('Fix it', '')
  const second = sent.add('Test it', 'web')
  sent.found(first, ID)
  expect(new SentToCloud(1).all()).toMatchObject([
    { id: second, text: 'Test it', repo: 'web' },
    { id: first, text: 'Fix it', repo: '', session: ID },
  ])
  expect(new SentToCloud(2).all()).toEqual([])
  sent.remove(second)
  expect(new SentToCloud(1).all()).toHaveLength(1)
  forgetSent(1)
  expect(new SentToCloud(1).all()).toEqual([])
})

test('broken lists do no harm', () => {
  localStorage.setItem('tandra.cloud.1', '{')
  expect(new SentToCloud(1).all()).toEqual([])
  localStorage.setItem('tandra.cloud.1', JSON.stringify([null, { id: 1, text: 'a', repo: '', at: 'x', session: 'javascript:1' }, { id: 2, text: 'b', repo: '', at: '2026-01-01T00:00:00Z' }]))
  expect(new SentToCloud(1).all().map(({ id }) => id)).toEqual([2])
})

const openCloud = async () => {
  render(<App />)
  await openProject('one')
  await click(/^對話/)
  await click('雲端…')
  return within(await screen.findByRole('dialog', { name: 'Claude 雲端' }))
}
const repo = (path: string, count = 0) => ({
  path,
  branch: 'main',
  changes: Array.from({ length: count }, (_, i) => ({ path: `${i}.txt`, old_path: null, kind: 'modified' })),
})
const started = () => backend.sent('terminal_cloud').map(({ projectId, repo, job }) => ({ projectId, repo, job }))

test('the list of Claude opens in a terminal', async () => {
  const dialog = await openCloud()
  await userEvent.click(dialog.getByRole('button', { name: '從清單選' }))
  await waitFor(() => expect(started()).toEqual([{ projectId: 1, repo: '', job: { act: 'choose' } }]))
  expect(screen.queryByRole('dialog', { name: 'Claude 雲端' })).toBeNull()
})

test('one chat comes back by its link, and other links are refused', async () => {
  const dialog = await openCloud()
  const field = dialog.getByLabelText(/連結/)
  const back = dialog.getByRole('button', { name: '接回' }) as HTMLButtonElement
  expect(back.disabled).toBe(true)
  await userEvent.type(field, 'https://claude.ai/chat/1')
  expect(back.disabled).toBe(true)
  expect(dialog.getByText('這不是 Claude 雲端對話的連結。')).toBeTruthy()
  await userEvent.clear(field)
  await userEvent.type(field, `https://claude.ai/code/${ID}?m=0`)
  await userEvent.click(back)
  await waitFor(() => expect(started()).toEqual([{ projectId: 1, repo: '', job: { act: 'take_back', id: ID } }]))
})

test('work goes to the cloud only after a second look, and stays in the list', async () => {
  backend.answers.project_changes = () => [repo('', 2)]
  const dialog = await openCloud()
  await userEvent.type(dialog.getByLabelText('要做的事'), ' Fix it ')
  await userEvent.click(dialog.getByRole('button', { name: '下一步' }))
  const sure = within(await screen.findByRole('dialog', { name: '送到 Claude 雲端？' }))
  expect(started()).toEqual([])
  expect(sure.getByText('Fix it')).toBeTruthy()
  expect(sure.getByText(/main.*2 個/)).toBeTruthy()
  // Going back loses nothing.
  await userEvent.click(sure.getByRole('button', { name: '返回' }))
  expect((screen.getByLabelText('要做的事') as HTMLTextAreaElement).value).toBe(' Fix it ')
  await click('下一步')
  await click('送出')
  await waitFor(() => expect(started()).toEqual([{ projectId: 1, repo: '', job: { act: 'send', text: 'Fix it' } }]))

  await click('雲端…')
  const entry = () => within(within(screen.getByRole('list', { name: '從這裡送出的' })).getByRole('listitem'))
  expect(entry().getByText(/沒有看到連結/)).toBeTruthy()
  const events = backend.sent('terminal_cloud')[0]!.events as { onmessage: (bytes: ArrayBuffer) => void }
  act(() => events.onmessage(new Uint8Array(bytes(`View: https://claude.ai/code/${ID}\r\n`)).buffer))
  await userEvent.click(entry().getByRole('button', { name: '打開網頁' }))
  expect(backend.sent('plugin:opener|open_url')[0]).toMatchObject({ url: `https://claude.ai/code/${ID}` })
  await userEvent.click(entry().getByRole('button', { name: '接回' }))
  await waitFor(() => expect(started()[1]).toMatchObject({ job: { act: 'take_back', id: ID } }))

  await click('雲端…')
  await userEvent.click(entry().getByRole('button', { name: /移除/ }))
  expect(screen.queryByRole('list', { name: '從這裡送出的' })).toBeNull()
})

test('a link alone is not work for the cloud', async () => {
  const dialog = await openCloud()
  await userEvent.type(dialog.getByLabelText('要做的事'), `https://claude.ai/code/${ID}`)
  expect((dialog.getByRole('button', { name: '下一步' }) as HTMLButtonElement).disabled).toBe(true)
  expect(dialog.getByText(/這是連結/)).toBeTruthy()
})

test('with several repositories, the user chooses one', async () => {
  backend.answers.project_changes = () => [repo('web'), repo('api')]
  const dialog = await openCloud()
  await userEvent.selectOptions(dialog.getByLabelText('儲存庫'), 'api')
  await userEvent.click(dialog.getByRole('button', { name: '從清單選' }))
  await waitFor(() => expect(started()).toEqual([{ projectId: 1, repo: 'api', job: { act: 'choose' } }]))
})

test('without a repository only the links are left', async () => {
  backend.answers.project_changes = () => []
  const dialog = await openCloud()
  expect(dialog.getByText(/需要 git 儲存庫/)).toBeTruthy()
  expect((dialog.getByRole('button', { name: '從清單選' }) as HTMLButtonElement).disabled).toBe(true)
  expect(dialog.getByText(/Antigravity：/)).toBeTruthy()
  await userEvent.click(dialog.getByRole('button', { name: '打開 ChatGPT' }))
  expect(backend.sent('plugin:opener|open_url')).toMatchObject([{ url: 'https://chatgpt.com' }])
})

test('the page of the schedules leads to those in the cloud', async () => {
  render(<App />)
  await click(/^排程/)
  const cloud = within(await screen.findByRole('region', { name: 'Claude 雲端排程' }))
  await userEvent.click(cloud.getByRole('button', { name: '打開網頁' }))
  expect(backend.sent('plugin:opener|open_url')).toMatchObject([{ url: 'https://claude.ai/code/routines' }])
})
