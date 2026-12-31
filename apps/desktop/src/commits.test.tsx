import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import type { Commit } from './api'
import { App } from './App'
import { type Args, button, click, fakeBackend, openProject, wait } from './test-app'

let backend: ReturnType<typeof fakeBackend>
const commit = (n: number, more: Partial<Commit> = {}): Commit => ({
  hash: String(n).padStart(40, '0'),
  parents: n > 1 ? [String(n - 1).padStart(40, '0')] : [],
  author: 'Ming',
  at: '2026-12-31T08:00:00+08:00',
  subject: `Commit ${n}`,
  refs: [],
  head: false,
  ...more,
})
const repo = (path: string, more = {}) => ({ path, branch: 'main', changes: [], error: null, ...more })
/** 60 commits, newest first. */
let commits: Commit[]
let state: string
const DETAILS = {
  hash: commit(60).hash,
  parents: [commit(59).hash],
  author: 'Ming',
  at: '2026-12-31T08:00:00+08:00',
  message: 'Commit 60\n\nWhy it was needed.',
  changes: [
    { path: 'src/a.ts', old_path: null, kind: 'modified' },
    { path: 'logo.png', old_path: 'old.png', kind: 'renamed' },
  ],
  total: 2,
}

beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
  commits = Array.from({ length: 60 }, (_, i) => commit(60 - i))
  commits[0] = commit(60, { refs: ['main', 'dev', 'origin/main'], head: true })
  state = 'one'
  const { answers } = backend
  answers.project_changes = () => [repo('')]
  answers.project_history = ({ all, limit, known }: Args) => {
    const now = `${state} ${all} ${limit}`
    if (known === now) return null
    return { state: now, commits: commits.slice(0, limit as number), more: commits.length > (limit as number) }
  }
  answers.project_commit = () => DETAILS
  answers.project_commit_diff = () => ({ text: '@@ -1 +1 @@\n-before\n+after\n', truncated: false })
  answers.project_commit_picture = ({ before }: Args) => ({
    kind: 'image',
    data_url: `data:image/png;base64,${before ? 'OLD' : 'NEW'}`,
  })
})

const history = async (name = '歷史') => within(await screen.findByRole('region', { name }))
const listed = (part: Awaited<ReturnType<typeof history>>) => part.queryAllByRole('button', { name: /^Commit/ })
const start = async () => {
  render(<App />)
  await openProject('one')
  await click(/^變更/)
}

test('the history of the project is below its changes, and is only read there', async () => {
  render(<App />)
  await openProject('one')
  await wait(50)
  expect(backend.sent('project_history')).toEqual([])
  await click(/^變更/)
  const part = await history()
  await waitFor(() => expect(listed(part)).toHaveLength(50))
  expect(backend.sent('project_history')[0]).toEqual({ projectId: 1, repo: '', all: true, limit: 50, known: null })
  // The list is narrow: one name, and how many more there are.
  const first = listed(part)[0]!
  expect(first.textContent).toBe('Commit 60目前所在main+2')
  expect(first.title).toContain('main, dev, origin/main')
  expect(first.title).toContain('Ming')
  expect(first.title).toContain('目前所在')
  expect(listed(part)[1]!.title).not.toContain('目前所在')
})

test('more commits come below those that are there', async () => {
  await start()
  const part = await history()
  await waitFor(() => expect(listed(part)).toHaveLength(50))
  let answer = () => {}
  const read = backend.answers.project_history!
  backend.answers.project_history = async (args) => {
    if (args.limit === 100) await new Promise<void>((done) => (answer = done))
    return read(args)
  }
  await userEvent.click(part.getByRole('button', { name: '載入更多' }))
  expect(listed(part)).toHaveLength(50)
  answer()
  await waitFor(() => expect(listed(part)).toHaveLength(60))
  expect(part.queryByRole('button', { name: '載入更多' })).toBeNull()
})

test('the list stays until a branch moves', async () => {
  await start()
  const part = await history()
  await waitFor(() => expect(listed(part)).toHaveLength(50))
  await click('重新整理')
  await waitFor(() => expect(backend.sent('project_history').at(-1)).toMatchObject({ known: 'one true 50' }))
  expect(listed(part)).toHaveLength(50)
  commits = [commit(61), ...commits]
  state = 'two'
  await click('重新整理')
  expect(await part.findByRole('button', { name: /^Commit 61/ })).toBeTruthy()
})

test('the history can be that of the current branch', async () => {
  await start()
  const part = await history()
  await userEvent.selectOptions(await part.findByRole('combobox', { name: '要顯示的分支' }), '目前分支')
  await waitFor(() => expect(backend.sent('project_history').at(-1)).toMatchObject({ all: false, limit: 50, known: null }))
})

test('several repositories have a history each, which is read when it is opened', async () => {
  backend.answers.project_changes = () => [repo('api'), repo('web'), repo('bad', { error: 'broken' })]
  await start()
  const web = await history('web 的歷史')
  await wait(50)
  expect(backend.sent('project_history')).toEqual([])
  expect(screen.queryByRole('region', { name: 'bad 的歷史' })).toBeNull()
  await userEvent.click(web.getByRole('button', { name: '歷史' }))
  await waitFor(() => expect(listed(web)).toHaveLength(50))
  expect(backend.sent('project_history')[0]).toMatchObject({ repo: 'web' })
  await userEvent.click(web.getByRole('button', { name: '歷史' }))
  expect(listed(web)).toHaveLength(0)
})

test('a commit opens in a tab, with its message and what it has changed', async () => {
  await start()
  await userEvent.click(await (await history()).findByRole('button', { name: /^Commit 60/ }))
  expect(await screen.findByRole('tab', { name: 'Commit 60' })).toBeTruthy()
  expect(await screen.findByText('Why it was needed.')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '改過的檔案 2' })).toBeTruthy()
  expect(backend.sent('project_commit')).toEqual([{ projectId: 1, repo: '', hash: DETAILS.hash }])
  expect((await (await history()).findByRole('button', { name: /^Commit 60/ })).getAttribute('aria-current')).toBe('true')

  expect(backend.sent('project_commit_diff')).toEqual([])
  await click(/a\.ts/)
  expect(await screen.findByText('after')).toBeTruthy()
  expect(backend.sent('project_commit_diff')).toEqual([
    { projectId: 1, repo: '', hash: DETAILS.hash, path: 'src/a.ts', oldPath: null },
  ])
  // Its lines are not those of the files today, so nothing can be written on them.
  expect(screen.queryByRole('button', { name: /第 1 行/ })).toBeNull()
  await click(/a\.ts/)
  expect(screen.queryByText('after')).toBeNull()
})

test('a commit that could not be read is tried again', async () => {
  backend.answers.project_commit = () => Promise.reject({ code: 'git', detail: 'busy' })
  await start()
  await userEvent.click(await (await history()).findByRole('button', { name: /^Commit 60/ }))
  expect((await screen.findByRole('alert')).textContent).toContain('busy')
  backend.answers.project_commit = () => DETAILS
  await click('重新整理')
  expect(await screen.findByText('Why it was needed.')).toBeTruthy()
  // It never changes, so once is enough.
  const reads = backend.sent('project_commit').length
  await click('重新整理')
  await wait(50)
  expect(backend.sent('project_commit')).toHaveLength(reads)
})

test('the history is as before after git could not be read for a moment', async () => {
  await start()
  await waitFor(async () => expect(listed(await history())).toHaveLength(50))
  await userEvent.click((await history()).getByRole('button', { name: '載入更多' }))
  await userEvent.selectOptions((await history()).getByRole('combobox'), '目前分支')
  await userEvent.click((await history()).getByRole('button', { name: '載入更多' }))
  await waitFor(async () => expect(listed(await history())).toHaveLength(60))
  const works = backend.answers.project_changes!
  backend.answers.project_changes = () => Promise.reject({ code: 'git', detail: 'locked' })
  await click('重新整理')
  await waitFor(() => expect(screen.queryByRole('region', { name: '歷史' })).toBeNull())
  backend.answers.project_changes = works
  await click('重新整理')
  await waitFor(async () => expect(listed(await history())).toHaveLength(60))
  expect((await history()).getByRole<HTMLSelectElement>('combobox').value).toBe('current')
})

test('a picture in a commit is shown before and after', async () => {
  await start()
  await userEvent.click(await (await history()).findByRole('button', { name: /^Commit 60/ }))
  await click(/logo\.png/)
  const sources = (await screen.findAllByRole('img', { name: 'logo.png' })).map((i) => i.getAttribute('src'))
  expect(sources).toEqual(['data:image/png;base64,OLD', 'data:image/png;base64,NEW'])
  expect(backend.sent('project_commit_picture').map(({ path, before }) => [path, before])).toEqual([
    ['old.png', true],
    ['logo.png', false],
  ])
})

test('a merge says what it is compared with, and a long list that it is cut', async () => {
  backend.answers.project_commit = () => ({ ...DETAILS, parents: [commit(59).hash, commit(3).hash], total: 900 })
  await start()
  await userEvent.click(await (await history()).findByRole('button', { name: /^Commit 60/ }))
  expect(await screen.findByText(/和第一個上層 commit 比較/)).toBeTruthy()
  expect(screen.getByRole('heading', { name: '改過的檔案 900' })).toBeTruthy()
  expect(screen.getByText('只列出前 2 個檔案。')).toBeTruthy()
})

test('a history that is empty or cannot be read says so', async () => {
  commits = []
  await start()
  expect(await screen.findByText('還沒有 commit。')).toBeTruthy()
  backend.answers.project_history = () => Promise.reject({ code: 'git', detail: 'bad object' })
  await click('重新整理')
  expect((await (await history()).findByRole('alert')).textContent).toContain('bad object')
  // The rest of the project goes on.
  expect(await button(/^檔案/)).toBeTruthy()
})
