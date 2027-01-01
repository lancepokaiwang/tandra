import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { button, click, fakeBackend, openProject } from './test-app'

let backend: ReturnType<typeof fakeBackend>
const change = (path: string, kind = 'modified') => ({ path, old_path: null, kind, repo: '' })
const DIFF = ['@@ -1 +1 @@', '-let a = 1', '+let a = 2', '@@ -9 +9 @@', '-old', '+fresh', '@@ -20 +20 @@', '-x', '+y', ''].join('\n')
beforeEach(() => {
  backend = fakeBackend()
  backend.answers.project_diff = () => ({ text: DIFF, truncated: false })
  backend.answers.project_changes = () => [
    { path: '', branch: 'main', changes: [change('a.ts'), change('trees/foo', 'repository'), change('b.ts', 'deleted')] },
    { path: 'sub', branch: 'main', changes: [change('sub/logo.png')] },
  ]
  backend.answers.project_old_picture = () => ({ kind: 'image', data_url: 'data:image/png;base64,OLD' })
})
const open = async (name: RegExp) => {
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  await userEvent.click(await screen.findByRole('button', { name }))
}
const current = () => screen.getByRole('tab', { selected: true }).title
const isOff = async (name: string) => (await button(name)).hasAttribute('disabled')

test('the words of a change are coloured', async () => {
  await open(/^a\.ts/)
  const [word] = await screen.findAllByText('let')
  expect(word!.className).toBe('hljs-keyword')
  expect(word!.closest('td')!.textContent).toBe('let a = 1')
})

test('the next and the previous change of a file come into view, and after the last one the first', async () => {
  await open(/^a\.ts/)
  await screen.findByText('fresh')
  const rows = [...document.querySelectorAll<HTMLElement>('tr.hunk')]
  const box = document.querySelector<HTMLElement>('.content:not([hidden]) .code')!
  let top = 0
  box.getBoundingClientRect = () => ({ top: 100, bottom: 400 }) as DOMRect
  rows.forEach((row, i) => {
    row.getBoundingClientRect = () => ({ top: 100 + i * 500 - top, bottom: 120 + i * 500 - top }) as DOMRect
    row.scrollIntoView = () => void (top = i * 500)
  })
  const here = () => rows.findIndex((row) => row.classList.contains('here'))
  await click('下一處改動')
  expect([top, here()]).toEqual([500, 1])
  await click('下一處改動')
  expect([top, here()]).toEqual([1000, 2])
  await click('下一處改動')
  expect([top, here()]).toEqual([0, 0])
  await click('上一處改動')
  expect([top, here()]).toEqual([1000, 2])
  // What the user has scrolled to counts more than the last one.
  top = 100
  await click('上一處改動')
  expect([top, here()]).toEqual([0, 0])
})

test('a file with one change has no next one', async () => {
  backend.answers.project_diff = () => ({ text: '@@ -1 +1 @@\n-x\n+@@ -1 +1 @@\n', truncated: false })
  await open(/^a\.ts/)
  await waitFor(() => expect(document.querySelector('tr.add')?.textContent).toContain('@@ -1 +1 @@'))
  expect([await isOff('上一處改動'), await isOff('下一處改動')]).toEqual([true, true])
})

test('the next and the previous changed file are one click away, also past pictures and other repositories', async () => {
  await open(/^a\.ts/)
  await click('下一個變更的檔案')
  await waitFor(() => expect(current()).toBe('b.ts（變更）'))
  // The focus stays, so that the key can be pressed again.
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('下一個變更的檔案'))
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(current()).toBe('sub/logo.png（變更）'))
  await click('下一個變更的檔案')
  await waitFor(() => expect(current()).toBe('a.ts（變更）'))
  await click('上一個變更的檔案')
  await waitFor(() => expect(current()).toBe('sub/logo.png（變更）'))
  // Like a click in the list, it takes the place of the one before.
  expect(screen.getAllByRole('tab')).toHaveLength(1)
})

test('the only changed file has no next one', async () => {
  backend.answers.project_changes = () => [{ path: '', branch: 'main', changes: [change('a.ts')] }]
  await open(/^a\.ts/)
  expect([await isOff('上一個變更的檔案'), await isOff('下一個變更的檔案')]).toEqual([true, true])
})

test('the file of a change can be edited, unless it is gone', async () => {
  await open(/^a\.ts/)
  await click('編輯這個檔案')
  await waitFor(() => expect(current()).toBe('a.ts'))
  // The change stays open beside it.
  expect(screen.getAllByRole('tab').map((tab) => tab.title)).toEqual(['a.ts（變更）', 'a.ts'])
  await userEvent.click(screen.getAllByRole('tab')[0]!)
  await click('下一個變更的檔案')
  await waitFor(() => expect(current()).toBe('b.ts（變更）'))
  const title = within((await screen.findByText('b.ts', { selector: 'h3 .name' })).closest('h3')!)
  expect(title.getByRole('button', { name: '編輯這個檔案' }).hasAttribute('disabled')).toBe(true)
})

test('a change that becomes another kind keeps its place, and its file can be edited while it is there', async () => {
  let kind = 'untracked'
  backend.answers.project_changes = () => [{ path: '', branch: 'main', changes: [change('a.ts'), change('b.ts', kind), change('c.ts')] }]
  const become = async (next: string) => {
    kind = next
    await click('重新整理')
    await waitFor(() => expect(document.querySelector(`.changes .kind.${next}`)).toBeTruthy())
  }
  await open(/^b\.ts/)
  expect(await isOff('編輯這個檔案')).toBe(false)
  await become('deleted')
  expect(await isOff('編輯這個檔案')).toBe(true)
  await become('added')
  expect(await isOff('編輯這個檔案')).toBe(false)
  await click('下一個變更的檔案')
  await waitFor(() => expect(current()).toBe('c.ts（變更）'))
})

test('a page that is open already becomes its text to be edited', async () => {
  backend.answers.project_changes = () => [{ path: '', branch: 'main', changes: [change('README.md')] }]
  backend.answers.project_file = () => ({ kind: 'text', text: '# Title\n', truncated: false, editable: true })
  await open(/^README\.md/)
  const edit = async () => {
    await userEvent.click(screen.getAllByRole('tab')[0]!)
    await click('編輯這個檔案')
    await waitFor(() => expect(current()).toBe('README.md'))
  }
  await edit()
  for (let i = 0; i < 2; i++) {
    await click('預覽')
    expect(await screen.findByRole('heading', { name: 'Title' })).toBeTruthy()
    await edit()
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Title' })).toBeNull())
  }
})
