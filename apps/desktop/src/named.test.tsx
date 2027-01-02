import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { click, composer, fakeBackend, IDLE, openProject, READY } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
})

const TOOL = { type: 'tool', detail: null, output: null, state: 'done' }
/** A chat in which an agent has named a file. */
async function named(text: string, ...before: object[]) {
  render(<App />)
  await openProject('one')
  await click('與 Claude Code 的新對話')
  await composer()
  backend.say(READY, { type: 'working' }, ...before, { type: 'text', id: 't', role: 'agent', text, append: false }, IDLE)
}
const link = (name: string) => screen.findByRole('link', { name })
const opened = () => backend.sent('project_file').map(({ path }) => path)

test('a file is found also if the agent gives only the end of its path', async () => {
  backend.answers.project_find = () => ['app/src/a.ts']
  await named(
    'See `src/a.ts`.',
    { ...TOOL, id: '1', title: 'Read · C:\\work\\one\\app\\src\\a.ts' },
    { ...TOOL, id: '2', title: 'npm test && cat x.ts' },
    { ...TOOL, id: '3', title: 'app/b.ts\napp/c.ts' },
  )
  await userEvent.click(await link('src/a.ts'))
  await waitFor(() => expect(opened()).toContain('app/src/a.ts'))
  expect(opened()).not.toContain('src/a.ts')
  expect(backend.sent('project_find')).toEqual([
    {
      projectId: 1,
      path: 'src/a.ts',
      used: ['app/c.ts', 'app/b.ts', 'C:\\work\\one\\app\\src\\a.ts'],
      tool: 'claude',
      conversation: 'id-1',
    },
  ])
})

test('the user chooses if it can be more than one file', async () => {
  backend.answers.project_find = () => ['app/main.rs', 'C:\\tmp\\main.rs']
  await named('See `main.rs`.')
  await userEvent.click(await link('main.rs'))
  const menu = await screen.findByRole('menu')
  expect(within(menu).getAllByRole('menuitem').map((one) => one.textContent)).toEqual(['app/main.rs', 'C:\\tmp\\main.rs'])
  expect(opened()).toEqual([])
  await userEvent.click(within(menu).getByRole('menuitem', { name: 'app/main.rs' }))
  await waitFor(() => expect(opened()).toContain('app/main.rs'))
  await userEvent.click(await link('main.rs'))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'C:\\tmp\\main.rs' }))
  await waitFor(() => expect(backend.sent('open_outside')).toEqual([{ path: 'C:\\tmp\\main.rs' }]))
})

test('a file that is nowhere gives a reason in the chat, and no empty tab', async () => {
  backend.answers.project_find = () => []
  backend.answers.project_dir = ({ path }) => {
    if (path === 'gone.ts') throw { code: 'not_found', detail: '' }
    return []
  }
  await named('See `gone.ts`.')
  await userEvent.click(await link('gone.ts'))
  expect(await screen.findByText(/專案裡找不到「gone\.ts」/)).toBeTruthy()
  expect(opened()).toEqual([])
  expect(screen.queryByRole('tab', { name: /gone/ })).toBeNull()
})

test('another file than the one that was named in full is not opened without a word', async () => {
  backend.answers.project_find = () => ['app/src/a.ts']
  await named('See `C:\\work\\one\\src\\a.ts`.')
  await userEvent.click(await link('C:\\work\\one\\src\\a.ts'))
  expect(await screen.findByRole('menuitem', { name: 'app/src/a.ts' })).toBeTruthy()
  expect(opened()).toEqual([])
})

test('a long list of files says that there are more', async () => {
  backend.answers.project_find = () => Array.from({ length: 25 }, (_, i) => `m${i}/mod.rs`)
  await named('See `mod.rs`.')
  await userEvent.click(await link('mod.rs'))
  const items = await screen.findAllByRole('menuitem')
  expect(items).toHaveLength(21)
  expect(items.at(-1)!.textContent).toContain('還有至少 5 個')
})

test('a folder is shown in the file manager', async () => {
  backend.answers.project_find = () => []
  await named('See [the sources](src/).')
  await userEvent.click(await link('the sources'))
  await waitFor(() => expect(backend.sent('project_reveal')).toEqual([{ projectId: 1, path: 'src' }]))
  expect(screen.queryByText(/專案裡找不到/)).toBeNull()
})

test('a web page is shown as a page, in a frame of its own', async () => {
  let version = 0
  backend.answers.project_file = () => ({ kind: 'text', text: '<h1>hi</h1>', truncated: false, editable: true })
  backend.answers.page_open = () => ({ url: 'http://tandra-page.0.localhost/out/a.html', version })
  await named('Made `out/a.html`.')
  await userEvent.click(await link('out/a.html'))
  await waitFor(() => expect(document.querySelector('iframe')).toBeTruthy())
  const first = document.querySelector('iframe')!
  expect(first.src).toBe('http://tandra-page.0.localhost/out/a.html')
  // With an origin of its own, Tauri would take it for a part of Tandra.
  expect(first.getAttribute('sandbox')).toBe('allow-scripts allow-forms')

  // A page can ask for any address by itself, so nothing opens before the user has said yes.
  const say = (data: unknown, source: Window | null = first.contentWindow) =>
    act(async () => void window.dispatchEvent(new MessageEvent('message', { data, source })))
  const links = () => backend.sent('plugin:opener|open_url').map(({ url }) => url)
  await say({ tandraLink: 'https://b.example' }, window)
  await say({ tandraLink: 'file:///c:/x.exe' })
  await say(null)
  expect(screen.queryByText(/這個網頁要用瀏覽器開啟/)).toBeNull()
  await say({ tandraLink: 'https://c.example/a b' })
  await say({ tandraLink: 'https://d.example' })
  expect(links()).toEqual([])
  expect(screen.getByText(/這個網頁要用瀏覽器開啟/).textContent).toContain('https://c.example/a%20b')
  // Too early to have been meant for this.
  await click('開啟')
  expect(links()).toEqual([])
  await new Promise((done) => setTimeout(done, 750))
  await click('開啟')
  expect(links()).toEqual(['https://c.example/a%20b'])
  expect(screen.queryByText(/這個網頁要用瀏覽器開啟/)).toBeNull()
  await say({ tandraLink: 'https://d.example' })
  await click('取消')
  expect(links()).toEqual(['https://c.example/a%20b'])

  // It is loaded again only after a change.
  const asked = backend.sent('page_open').length
  await waitFor(() => expect(backend.sent('page_open').length).toBeGreaterThan(asked), { timeout: 3000 })
  expect(document.querySelector('iframe')).toBe(first)
  version = 1
  await waitFor(() => expect(document.querySelector('iframe')).not.toBe(first), { timeout: 3000 })

  await click('原始碼')
  expect(document.querySelector('iframe')).toBeNull()
  vi.restoreAllMocks()
})
