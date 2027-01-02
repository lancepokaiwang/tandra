import { mockIPC } from '@tauri-apps/api/mocks'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Dispatch, Progress, Task } from './api'
import { App } from './App'
import { type DispatchAct, DispatchView } from './components/Dispatch'
import { useLoaded } from './hooks'
import { TextsContext, texts } from './i18n'
import { picture } from './picture'
import { button, openTabs } from './test-app'

type Args = Record<string, unknown>
let calls: [string, Args][]
let answers: Record<string, (args: Args) => unknown>

const entry = (path: string, is_dir = false) => ({ name: path.split('/').at(-1), path, is_dir })

/** The project itself, unless there is a path. */
const repository = (changes: unknown[], branch = 'main', path = '') => ({ path, branch, changes })

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW'])
  calls = []
  answers = {
    projects: () => [
      { id: 1, name: 'one', path: 'C:\\one', exists: true, auto_dispatch: false },
      { id: 2, name: 'two', path: 'C:\\two', exists: true },
      { id: 3, name: 'three', path: 'C:\\three', exists: false },
    ],
    project_dir: ({ projectId, path }) =>
      path === '' ? [entry('src', true), entry(`only-in-${projectId}.md`)] : [entry('src/main.rs')],
    open_tasks: () => [],
    project_tasks: () => [],
    project_conversations: () => [],
    terminal_open: () => 1,
    chat_open: () => 1,
    chat_send: () => null,
    chat_prepare: () => null,
    chat_set: () => null,
    chat_answer: () => null,
    chat_interrupt: () => null,
    chat_look: () => null,
    chat_stop: () => null,
    chat_close: () => null,
    terminal_resize: () => null,
    terminal_write: () => null,
    terminal_close: () => null,
    recent_activity: () => [],
    setup_plan: () => ({ changes: [], connected: { claude: true, codex: true, antigravity: true }, digest: '' }),
    github_account: () => ({ state: 'signed_in', name: 'octo' }),
    extensions: () => ({ servers: [], problems: [], skills: [], extras: [] }),
    decisions: () => [],
    notes: () => [],
    task_history: () => ({ events: [], handoffs: [], dispatches: [], progress: [], pauses: [] }),
    terminal_busy: () => false,
    terminals_busy: () => 0,
    work: () => [],
    agents: () => [],
    tokens: () => ({ spent: [], unread: 0 }),
    subscription_usage: () => [],
    update_auto: () => null,
    update_status: () => ({ version: '0.1.0', supported: false, ready: null }),
    project_changes: () => [repository([])],
    project_files: () => [],
    openers: () => ['vscode'],
    account: () => 'signed_in',
    notify: () => null,
    project_pulls: () => null,
    dispatch_claim: () => null,
    dispatch_link: () => null,
    dispatch_links: () => [],
    project_file: () => ({ kind: 'text', text: 'hello\nworld\n', truncated: false }),
  }
  mockIPC((command, args) => {
    calls.push([command, args as Args])
    const answer = answers[command]
    if (!answer) throw new Error(`unexpected ${command}`)
    return answer(args as Args)
  })
})

const click = (name: string | RegExp) => button(name).then((one) => userEvent.click(one))

/** The overview has buttons with the same names, so this looks in the sidebar. */
const openProject = async (name: string) => {
  const button = await within(screen.getByRole('navigation')).findByRole('button', {
    name: new RegExp(`^${name}`),
  })
  await userEvent.click(button)
}

test('the file tree loads a folder once it is opened', async () => {
  render(<App />)
  await openProject('one')
  await screen.findByText('only-in-1.md')
  expect(calls.some(([c, a]) => c === 'project_dir' && a.path === 'src')).toBe(false)
  await click('src')
  expect(await screen.findByText('main.rs')).toBeTruthy()
  await click('src')
  await waitFor(() => expect(screen.queryByText('main.rs')).toBeNull())
})

test('a file is shown when it is clicked', async () => {
  render(<App />)
  await openProject('one')
  await click('only-in-1.md')
  expect(await screen.findByText(/hello/)).toBeTruthy()
  expect(calls).toContainEqual(['project_file', { projectId: 1, path: 'only-in-1.md' }])
})

test('switching projects keeps each view as it was', async () => {
  render(<App />)
  await openProject('one')
  await click('src')
  const opened = await screen.findByText('main.rs')
  await openProject('two')
  await screen.findByText('only-in-2.md')
  expect(opened.isConnected).toBe(true)
  expect(opened.closest('[hidden]')).toBeTruthy()
  await openProject('one')
  expect(opened.closest('[hidden]')).toBeNull()
})

test('projects with the same name show where they are, also to screen readers', async () => {
  answers.projects = () => [
    { id: 1, name: 'web', path: 'C:\\client\\web', exists: true },
    { id: 2, name: 'web', path: 'C:\\server\\web', exists: true },
    { id: 3, name: 'api', path: 'C:\\server\\api', exists: true },
  ]
  render(<App />)
  const list = within(screen.getByRole('navigation'))
  const second = await list.findByRole('button', { name: 'web server/web' })
  expect(list.getByRole('button', { name: 'web client/web' }).querySelector('.number')!.textContent).toBe('1')
  expect(second.querySelector('.number')!.textContent).toBe('2')
  expect(list.getByRole('button', { name: 'api' }).querySelector('.number')).toBeNull()
  // The names stay for screen readers when only icons are shown.
  await userEvent.click(list.getByRole('button', { name: 'web server/web' }))
  expect(await screen.findByText('only-in-2.md')).toBeTruthy()
})

test('a project whose folder is missing shows the path, and nothing can start there', async () => {
  render(<App />)
  await openProject('three')
  expect((await screen.findByRole('alert')).textContent).toContain('C:\\three')
  for (const name of ['用 VS Code 開啟', '終端機', '在終端機啟動工具', /Claude Code/, /Codex/, /Antigravity/]) {
    expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
  }
  await click('重試')
  expect(await screen.findByText('還是找不到。')).toBeTruthy()
  expect(calls.some(([c]) => c === 'chat_open' || c === 'terminal_open')).toBe(false)
})

test('a folder that disappears keeps the draft, and all goes on when it is back', async () => {
  const at = (exists: boolean) => () => [{ id: 1, name: 'one', path: 'C:\\one', exists }]
  const [changes, dir] = [answers.project_changes!, answers.project_dir!]
  const gone = () => {
    throw { code: 'not_found', detail: 'not found' }
  }
  answers.projects = at(true)
  render(<App />)
  await openProject('one')
  await screen.findByText('only-in-1.md')
  await userEvent.click(await screen.findByRole('button', { name: /Claude Code/ }))
  const draft = (await screen.findByRole('textbox', { name: '訊息' })) as HTMLTextAreaElement
  await userEvent.type(draft, 'half')

  // The list of files notices it first, with an error of its own.
  answers.projects = () => new Promise((done) => setTimeout(() => done(at(false)()), 100))
  answers.project_changes = gone
  answers.project_dir = gone
  await click('重新整理')
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('C:\\one'))
  await userEvent.type(draft, ' done{Enter}')
  expect(draft.value).toBe('half done')
  expect((screen.getByRole('button', { name: '送出' }) as HTMLButtonElement).disabled).toBe(true)
  expect(calls.some(([c]) => c === 'chat_send' || c === 'chat_close')).toBe(false)

  answers.projects = at(true)
  answers.project_changes = changes
  answers.project_dir = dir
  await click('重試')
  expect(await screen.findByText('only-in-1.md')).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(screen.getByRole('textbox', { name: '訊息' })).toBe(draft)
  await userEvent.type(draft, '{Enter}')
  await waitFor(() => expect(calls.filter(([c]) => c === 'chat_send')).toHaveLength(1))
})

test('open files and changes are neither read nor opened elsewhere while the folder is missing', async () => {
  const at = (exists: boolean) => () => [{ id: 1, name: 'one', path: 'C:\\one', exists }]
  const changes = () => [repository([{ path: 'b/new.txt', old_path: null, kind: 'modified' }])]
  const gone = () => {
    throw { code: 'not_found', detail: 'not found' }
  }
  const page = { kind: 'text', text: '[more](more.md)\n\n![shot](shot.png)\n', truncated: false }
  const diff = { text: '@@ -1 +1 @@\n-before\n+after\n', truncated: false }
  answers.project_file = () => page
  answers.project_diff = () => diff
  const back = () => {
    answers.projects = at(true)
    answers.project_changes = changes
  }
  const OUTSIDE = ['project_file', 'project_diff', 'project_in_vscode', 'project_reveal']
  const used = () => calls.filter(([c]) => OUTSIDE.includes(c)).map(([c, args]) => `${c} ${args.path}`)
  const tab = (name: RegExp) => screen.getByRole('tab', { name })
  /** What the menu offers for the project outside of Tandra. */
  const offered = async (target: Element) => {
    fireEvent.contextMenu(target)
    expect(await screen.findByRole('menuitem', { name: '複製路徑' })).toBeTruthy()
    const outside = screen.queryAllByRole('menuitem', { name: /用 VS Code 開啟|顯示$/ })
    await userEvent.keyboard('{Escape}')
    return outside.length
  }
  back()
  render(<App />)
  await openProject('one')
  await userEvent.dblClick(await screen.findByRole('button', { name: 'only-in-1.md' }))
  await click('預覽')
  const link = await screen.findByRole('link', { name: 'more' })
  await click(/^變更/)
  await userEvent.dblClick(await screen.findByRole('button', { name: /new\.txt/ }))
  expect(await screen.findByText('after')).toBeTruthy()
  expect(await offered(tab(/new\.txt/))).toBe(2)

  answers.projects = at(false)
  // The files would still answer, so that only the number of reads counts.
  answers.project_changes = gone
  await click('重新整理')
  await screen.findByRole('button', { name: '重試' })
  const before = used().length
  const look = async () => {
    window.dispatchEvent(new Event('focus'))
    await act(() => new Promise((done) => setTimeout(done, 50)))
  }
  await look()
  for (const name of [/new\.txt/, /only-in-1\.md/]) {
    await userEvent.click(tab(name))
    await look()
    expect(await offered(tab(name))).toBe(0)
    expect(await offered(screen.getByRole('tabpanel'))).toBe(0)
  }
  // A new tab, and a tab that moves to the other side, have nothing to show yet.
  await userEvent.click(link)
  await screen.findByRole('tab', { name: /more\.md/ })
  await click('在另一側開啟')
  await look()
  expect(used().slice(before)).toEqual([])

  back()
  await click('重試')
  await waitFor(() => expect(screen.queryByRole('button', { name: '重試' })).toBeNull())
  await waitFor(() => expect(used().slice(before)).toContain('project_file more.md'))
  await userEvent.click(tab(/new\.txt/))
  await waitFor(() => expect(used().slice(before)).toContain('project_diff b/new.txt'))
  expect(await screen.findByText('after')).toBeTruthy()
  expect(await offered(tab(/new\.txt/))).toBe(2)
})

test('a small window narrows the file list, and the saved width comes back later', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ browseWidth: 480 }))
  let wide = 566
  const size = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => wide)
  const saved = () => JSON.parse(localStorage.getItem('tandra.settings')!).browseWidth
  try {
    const first = render(<App />)
    await openProject('one')
    const edge = () => screen.findByRole('separator', { name: '檔案清單的寬度' })
    const width = async () => Number((await edge()).getAttribute('aria-valuenow'))
    expect(await width()).toBe(298)
    ;(await edge()).focus()
    // There is no more room, so this is not a choice.
    await userEvent.keyboard('{ArrowRight}')
    expect(saved()).toBe(480)
    first.unmount()
    wide = 1046
    const second = render(<App />)
    await openProject('one')
    expect(await width()).toBe(480)
    second.unmount()
    wide = 566
    render(<App />)
    await openProject('one')
    ;(await edge()).focus()
    // From the width that is seen, not from the saved one.
    await userEvent.keyboard('{ArrowLeft}')
    expect(await width()).toBe(274)
    expect(saved()).toBe(274)
  } finally {
    size.mockRestore()
  }
})

test('backend errors are shown in the chosen language', async () => {
  answers.project_file = () => {
    throw { code: 'not_found', detail: 'not found' }
  }
  render(<App />)
  await openProject('one')
  await click('only-in-1.md')
  expect((await screen.findByRole('alert')).textContent).toBe('找不到這個檔案或資料夾。')
  await click('設定')
  await userEvent.selectOptions(screen.getByLabelText('語言'), 'en')
  expect(screen.getByRole('alert').textContent).toBe('This file or folder was not found.')
  expect(document.documentElement.lang).toBe('en')
  expect(JSON.parse(localStorage.getItem('tandra.settings')!).language).toBe('en')
})

test('a changed file shows its diff', async () => {
  answers.project_changes = () => [repository([{ path: 'b/new.txt', old_path: 'old.txt', kind: 'renamed' }])]
  answers.project_diff = () => ({ text: '@@ -1 +1 @@\n-before\n+after\n', truncated: false })
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  await click(/new\.txt/)
  expect(await screen.findByText('after')).toBeTruthy()
  expect(calls).toContainEqual([
    'project_diff',
    { projectId: 1, repo: '', path: 'b/new.txt', oldPath: 'old.txt' },
  ])
})

test('changes are read again when the window gets the focus', async () => {
  render(<App />)
  await openProject('one')
  await screen.findByText('only-in-1.md')
  const count = () => calls.filter(([c]) => c === 'project_changes').length
  await waitFor(() => expect(count()).toBeGreaterThan(0))
  const before = count()
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(count()).toBe(before + 1))
})

test('a chosen folder becomes a project', async () => {
  answers['plugin:dialog|open'] = () => 'C:\\four'
  answers.add_project = () => ({ id: 4, name: 'four', path: 'C:\\four', exists: true })
  render(<App />)
  await click('新增專案')
  await userEvent.click(await screen.findByRole('menuitem', { name: '加入現有資料夾…' }))
  expect(await screen.findByText('only-in-4.md')).toBeTruthy()
  expect(calls).toContainEqual(['add_project', { path: 'C:\\four' }])
})

test('without projects the window says how to start', async () => {
  answers.projects = () => []
  render(<App />)
  expect(await screen.findByRole('region', { name: '開始使用' })).toBeTruthy()
})

test('an old project list does not remove a project that was just added', async () => {
  render(<App />)
  await openProject('one')
  await screen.findByText('only-in-1.md')
  let answerOld = () => {}
  const old = answers.projects!({})
  answers.projects = () => new Promise((resolve) => (answerOld = () => resolve(old)))
  window.dispatchEvent(new Event('focus'))
  answers['plugin:dialog|open'] = () => 'C:\\four'
  answers.add_project = () => ({ id: 4, name: 'four', path: 'C:\\four', exists: true })
  await click('新增專案')
  await userEvent.click(await screen.findByRole('menuitem', { name: '加入現有資料夾…' }))
  await screen.findByText('only-in-4.md')
  answerOld()
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.getByText('only-in-4.md')).toBeTruthy()
})

test('an error of the project list goes away when it works again', async () => {
  const works = answers.projects!
  answers.projects = () => {
    throw { code: 'store', detail: 'locked' }
  }
  render(<App />)
  await screen.findByRole('alert')
  answers.projects = works
  window.dispatchEvent(new Event('focus'))
  await openProject('one')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a nested repository says why it has no diff', async () => {
  answers.project_changes = () => [repository([{ path: 'trees/foo', old_path: null, kind: 'repository' }])]
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  await click(/foo/)
  expect(await screen.findByText(/自己的 git repo/)).toBeTruthy()
  expect(calls.some(([c]) => c === 'project_diff')).toBe(false)
})

test('one path with two changes leaves no row behind', async () => {
  const row = (kind: string) => ({ path: 'f.txt', old_path: null, kind })
  const other = { path: 'a.md', old_path: null, kind: 'added' }
  answers.project_changes = () => [repository([other, row('deleted'), row('untracked')])]
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  expect((await screen.findAllByRole('button', { name: /f\.txt/ })).length).toBe(2)
  answers.project_changes = () => [repository([row('untracked')])]
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(screen.getAllByRole('button', { name: /f\.txt/ }).length).toBe(1))
})

const changeReads = () => calls.filter(([c]) => c === 'project_changes').length

test('the refresh button reads files and changes at once', async () => {
  render(<App />)
  await openProject('one')
  await screen.findByText('only-in-1.md')
  const [changes, dirs] = [changeReads(), calls.filter(([c]) => c === 'project_dir').length]
  await click('重新整理')
  expect(changeReads()).toBe(changes + 1)
  expect(calls.filter(([c]) => c === 'project_dir').length).toBe(dirs + 1)
})

test('changes are read every five seconds, less often without the focus, and never while hidden', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  // Only the interval, because React needs the other timers.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const readsIn = async (seconds: number) => {
    const before = changeReads()
    for (let i = 0; i < seconds; i++) {
      // A second is skipped while the reading before it still runs, which
      // `act` waits for however slow the computer is.
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
    }
    return changeReads() - before
  }
  try {
    render(<App />)
    await openProject('one')
    await screen.findByText('only-in-1.md')
    expect(await readsIn(15)).toBe(3)
    focus.mockReturnValue(false)
    expect(await readsIn(30)).toBe(2)
    hidden.mockReturnValue(true)
    expect(await readsIn(30)).toBe(0)
  } finally {
    vi.useRealTimers()
    focus.mockRestore()
    hidden.mockRestore()
  }
})

const rightClick = async (target: HTMLElement) =>
  userEvent.pointer({ keys: '[MouseRight]', target })

test('the menu of a file opens it, shows it and copies its path', async () => {
  answers.project_in_vscode = () => null
  answers.project_reveal = () => null
  answers['plugin:clipboard-manager|write_text'] = () => null
  render(<App />)
  await openProject('one')
  await click('src')
  const file = await screen.findByText('main.rs')
  for (const item of ['用 VS Code 開啟', /檔案總管|Finder|檔案管理員/, '複製路徑', '複製相對路徑']) {
    await rightClick(file)
    await userEvent.click(await screen.findByRole('menuitem', { name: item }))
    expect(screen.queryByRole('menu')).toBeNull()
  }
  const target = { projectId: 1, path: 'src/main.rs' }
  expect(calls).toContainEqual(['project_in_vscode', target])
  expect(calls).toContainEqual(['project_reveal', target])
  const copied = calls.filter(([c]) => c.endsWith('write_text')).map(([, a]) => a.text)
  expect(copied).toEqual(['C:\\one\\src\\main.rs', 'src/main.rs'])
})

test('the menu works with the keyboard', async () => {
  render(<App />)
  await openProject('one')
  const file = await screen.findByRole('button', { name: 'only-in-1.md' })
  file.focus()
  await rightClick(file)
  const items = await screen.findAllByRole('menuitem')
  expect(document.activeElement).toBe(items[0])
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(items[1])
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(file)
})

test('a deleted file can only be copied as a path', async () => {
  answers.project_changes = () => [repository([{ path: 'gone.txt', old_path: null, kind: 'deleted' }])]
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  await rightClick(await screen.findByRole('button', { name: /gone\.txt/ }))
  const names = (await screen.findAllByRole('menuitem')).map((i) => i.textContent)
  expect(names).toEqual(['複製路徑', '複製相對路徑'])
})

test('code in a known language is colored', async () => {
  answers.project_file = () => ({ kind: 'text', text: 'fn main() {}\n', truncated: false })
  render(<App />)
  await openProject('one')
  await click('src')
  await click('main.rs')
  expect((await screen.findByText('fn')).className).toContain('hljs-keyword')
})

const task = (id: number, project_id: number, title: string, status: string) => ({
  id,
  project_id,
  title,
  description: '',
  status,
  assignee: 'codex',
  updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  latest_handoff: null as object | null,
})

test('the overview comes first and shows the tasks of every project', async () => {
  const waiting = task(1, 1, '選資料庫', 'waiting')
  waiting.latest_handoff = {
    id: 1,
    task_id: 1,
    from: 'claude-code',
    to: 'codex',
    done: '比較完三種',
    next: '請你決定',
    at: waiting.updated_at,
  }
  answers.open_tasks = () => [waiting, task(2, 2, '寫測試', 'in_progress'), task(3, 2, '發布', 'todo')]
  render(<App />)
  const lane = async (name: string) => within(await screen.findByRole('region', { name }))
  const row = (await lane('等你處理')).getByRole('button', { name: /選資料庫/ })
  expect(row.textContent).toContain('one')
  expect(row.textContent).toContain('Codex')
  expect(row.textContent).toContain('請你決定')
  expect(row.textContent).toContain('5 分鐘前')
  expect((await lane('進行中')).getByText('寫測試')).toBeTruthy()
  expect((await lane('待辦')).getByText('發布')).toBeTruthy()
  const nav = within(screen.getByRole('navigation'))
  expect(nav.getByRole('button', { name: /總覽/ }).textContent).toContain('1')
  await userEvent.click(row)
  expect(await screen.findByText('only-in-1.md')).toBeTruthy()
})

test('the overview shows the git state of each project and opens it', async () => {
  answers.project_changes = ({ projectId }) =>
    projectId === 1
      ? [repository([{ path: 'a', old_path: null, kind: 'added' }], 'feature/x')]
      : []
  render(<App />)
  const cards = within(await screen.findByRole('region', { name: '專案' }))
  const one = await cards.findByRole('button', { name: /one/ })
  await waitFor(() => expect(one.textContent).toContain('feature/x'))
  expect(one.textContent).toContain('1 個變更')
  expect((cards.getByRole('button', { name: /three/ }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(cards.getByRole('button', { name: /two/ }))
  expect(await screen.findByText('only-in-2.md')).toBeTruthy()
})

test('going back to the overview keeps the opened project', async () => {
  render(<App />)
  await openProject('one')
  const file = await screen.findByText('only-in-1.md')
  await userEvent.click(screen.getByRole('button', { name: /總覽/ }))
  expect(file.closest('[hidden]')).toBeTruthy()
  expect(await screen.findByRole('region', { name: '等你處理' })).toBeTruthy()
})

test('settings apply at once and are remembered', async () => {
  const first = render(<App />)
  await click('設定')
  await userEvent.click(screen.getByRole('radio', { name: '深色' }))
  await userEvent.click(screen.getByRole('checkbox', { name: '動畫' }))
  expect(document.documentElement.dataset).toMatchObject({ theme: 'dark', motion: 'off' })
  await click('關閉')
  expect(screen.queryByRole('dialog')).toBeNull()
  first.unmount()
  render(<App />)
  expect(document.documentElement.dataset).toMatchObject({ theme: 'dark', motion: 'off' })
})

test('settings that cannot be read fall back to the defaults', async () => {
  localStorage.setItem('tandra.settings', '{"language":"xx","fontSize":"big","theme":7}')
  render(<App />)
  expect(await screen.findByRole('button', { name: '設定' })).toBeTruthy()
  expect(document.documentElement.dataset.theme).toBe('system')
})

test('a project shows its tasks, and a task shows its handoff', async () => {
  const open = task(1, 1, '選資料庫', 'waiting')
  open.description = '比較三種資料庫'
  open.latest_handoff = {
    id: 1,
    task_id: 1,
    from: 'claude-code',
    to: 'codex',
    done: '讀完文件',
    next: '請你決定',
    at: open.updated_at,
  }
  answers.project_tasks = () => [task(2, 1, '舊任務', 'done'), open]
  render(<App />)
  await openProject('one')
  const tab = await screen.findByRole('tab', { name: /^任務/ })
  // Done tasks do not count.
  await waitFor(() => expect(tab.textContent).toBe('任務1'))
  await userEvent.click(tab)
  // What is done stays out of the way until the user asks for it.
  expect(screen.queryByRole('button', { name: /舊任務/ })).toBeNull()
  await click(/^完成/)
  const rows = screen.getAllByRole('button', { name: /選資料庫|舊任務/ })
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringContaining('#1 選資料庫'),
    expect.stringContaining('#2 舊任務'),
  ])
  await userEvent.click(rows[0]!)
  for (const text of ['比較三種資料庫', '讀完文件', '請你決定'])
    expect(await screen.findByText(text)).toBeTruthy()
})

test('a done task whose review needs the user is listed once', async () => {
  const sent = { id: 3, project_id: 1, task_id: 2, kind: 'review', work_id: 1, from: 'codex', to: 'codex', status: 'failed', reason: null, attempts: 1, accepted: null, depends_on: [], created_at: '', updated_at: '' }
  answers.project_tasks = () => [{ ...task(2, 1, '舊任務', 'done'), latest_dispatch: sent }, task(3, 1, '更舊的任務', 'done')]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/^完成/)
  expect(screen.getAllByRole('button', { name: /#2 舊任務/ })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: /#3 更舊的任務/ })).toHaveLength(1)
  expect(screen.getByRole('button', { name: /^完成/ }).textContent).toBe('完成1')
})

test('a task in the overview opens in its project', async () => {
  const open = { ...task(1, 1, '選資料庫', 'waiting'), description: '比較三種資料庫' }
  answers.open_tasks = answers.project_tasks = () => [open]
  render(<App />)
  await click(/選資料庫/)
  expect(await screen.findByText('比較三種資料庫')).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^任務/ }).getAttribute('aria-selected')).toBe('true')
})

test('the overview lists what happened last', async () => {
  const at = new Date(Date.now() - 60_000).toISOString()
  const base = { project_id: 1, task_id: 1, title: '登入頁', at }
  answers.recent_activity = () => [
    { ...base, kind: 'handoff', from: 'claude-code', to: 'codex', next: '寫測試' },
    { ...base, kind: 'status', from: 'in_progress', to: 'done' },
    { ...base, kind: 'decision', task_id: null, title: '用 SQLite', reason: '單一檔案' },
  ]
  render(<App />)
  const region = within(await screen.findByRole('region', { name: '最近活動' }))
  const rows = (await region.findAllByRole('listitem')).map((r) => r.textContent)
  expect(rows[0]).toContain('Claude Code 交接給 Codex')
  expect(rows[0]).toContain('登入頁')
  expect(rows[1]).toContain('完成')
  expect(rows[2]).toContain('用 SQLite')
})

test('both sides fold away and stay that way', async () => {
  const first = render(<App />)
  await openProject('one')
  const file = await screen.findByText('only-in-1.md')
  await click('收合檔案清單')
  expect(file.closest('[inert]')).toBeTruthy()
  await click('固定展開側欄')
  first.unmount()
  render(<App />)
  expect(await screen.findByRole('button', { name: '讓側欄自動收合' })).toBeTruthy()
  // The names stay for screen readers when only the icons are visible.
  await openProject('one')
  await click('展開檔案清單')
  expect((await screen.findByText('only-in-1.md')).closest('[inert]')).toBeNull()
})

test('settings and other pages leave running terminals alone', async () => {
  answers.terminal_open = () => 7
  answers.terminal_resize = answers.terminal_close = () => null
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  await waitFor(() => expect(calls.some(([c]) => c === 'terminal_open')).toBe(true))
  await click('設定')
  await userEvent.click(screen.getByRole('radio', { name: '深色' }))
  await userEvent.selectOptions(screen.getByLabelText('終端機字級'), '18')
  await click('關閉')
  await click(/^總覽/)
  await openProject('one')
  const count = (command: string) => calls.filter(([c]) => c === command).length
  expect([count('terminal_open'), count('terminal_close')]).toEqual([1, 0])
  await click('關閉 終端機')
  await waitFor(() => expect(count('terminal_close')).toBe(1))
})

test('the overview says when git fails in a project', async () => {
  answers.project_changes = () => {
    throw { code: 'git', detail: 'dubious ownership' }
  }
  render(<App />)
  const cards = within(await screen.findByRole('region', { name: '專案' }))
  const warnings = await cards.findAllByText('無法讀取 git')
  expect(warnings[0]!.title).toContain('dubious ownership')
})

test('a folder has no entry for VS Code, which would open the whole project', async () => {
  render(<App />)
  await openProject('one')
  await rightClick(await screen.findByRole('button', { name: 'src' }))
  expect(await screen.findByRole('menuitem', { name: '複製路徑' })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: '用 VS Code 開啟' })).toBeNull()
})

test('the overview shows how much of each subscription is used', async () => {
  answers.subscription_usage = ({ program }) => {
    if (program === 'codex') throw { code: 'not_installed', detail: '' }
    return [
      { window: 'week', name: null, used: 83.4, resets_at: 1900000000 },
      { window: 'five_hours', name: 'Big', used: null, resets_at: null },
    ]
  }
  render(<App />)
  const panel = within(await screen.findByRole('region', { name: '用量限制' }))
  const claude = within(panel.getByRole('group', { name: 'Claude Code' }))
  expect(await claude.findByText('已用 83%')).toBeTruthy()
  expect(claude.getByRole('meter', { name: '每週' }).getAttribute('aria-valuenow')).toBe('83')
  expect(claude.getByText(/重設$/)).toBeTruthy()
  // Unknown is not the same as unused.
  expect(claude.getByText('無法取得')).toBeTruthy()
  expect(claude.getAllByRole('meter')).toHaveLength(1)
  expect(within(panel.getByRole('group', { name: 'Codex' })).getByText('沒有安裝。')).toBeTruthy()
})

test('every tool is asked by itself, and the answer stays', async () => {
  answers.subscription_usage = () => [{ window: 'week', name: null, used: 5, resets_at: null }]
  render(<App />)
  const asked = () => calls.filter(([c, a]) => c === 'subscription_usage' && a.program === 'antigravity')
  const card = async () => within(await screen.findByRole('group', { name: 'Antigravity' }))
  expect(await (await card()).findByText('已用 5%')).toBeTruthy()
  await openProject('one')
  await click(/^總覽/)
  expect((await card()).getByText('已用 5%')).toBeTruthy()
  expect(asked()).toHaveLength(1)
  await click('更新 Antigravity')
  await waitFor(() => expect(asked()).toHaveLength(2))
})

test('an old answer stays on screen when an update fails', async () => {
  answers.subscription_usage = () => [{ window: 'week', name: null, used: 5, resets_at: null }]
  render(<App />)
  const card = within(await screen.findByRole('group', { name: 'Claude Code' }))
  await card.findByText('已用 5%')
  answers.subscription_usage = () => {
    throw { code: 'usage', detail: 'offline' }
  }
  await click('更新 Claude Code')
  expect(await card.findByText(/^無法取得用量。.*offline/)).toBeTruthy()
  expect(card.getByText('已用 5%')).toBeTruthy()
})

const chat = (tool: string, id: string, title: string | null, at: number, more = {}) => ({
  tool, id, title, at, origin: 'terminal', resumable: true, ...more,
})

test('a project lists the conversations with all tools, newest first', async () => {
  answers.project_conversations = () => [
    { tool: 'claude', conversations: [chat('claude', 'a', 'Older', 1000)], error: null },
    { tool: 'codex', conversations: [], error: 'no such table' },
    { tool: 'antigravity', conversations: [chat('antigravity', 'b', null, 2000)], error: null },
  ]
  render(<App />)
  await openProject('one')
  expect(calls.some(([c]) => c === 'project_conversations')).toBe(false)
  await click('對話')
  const list = within(await screen.findByRole('list', { name: '對話' }))
  const rows = list.getAllByRole('button').map((b) => b.textContent)
  expect(rows[0]).toContain('沒有標題')
  expect(rows[1]).toContain('Older')
  expect(screen.getByRole('alert').textContent).toMatch(/無法讀取 Codex 的對話.*no such table/)
})

test('a conversation goes on in a terminal, and only once', async () => {
  answers.project_conversations = oneChat('codex')
  render(<App />)
  await chatMenu('在終端機接續')
  const opened = () => calls.filter(([c]) => c === 'terminal_open').map(([, a]) => a)
  await waitFor(() => expect(opened()).toHaveLength(1))
  expect(opened()[0]).toMatchObject({ projectId: 1, program: 'codex', resume: 'id-1' })
  await chatMenu('在終端機接續')
  expect(opened()).toHaveLength(1)
})

test('a conversation that has to be imported first says how', async () => {
  answers.project_conversations = () => [
    {
      tool: 'antigravity',
      conversations: [chat('antigravity', 'x', 'App', 1000, { origin: 'desktop', resumable: false })],
      error: null,
    },
  ]
  render(<App />)
  await openProject('one')
  await click('對話')
  await click(/App/)
  expect(await screen.findByText(/輸入 \/resume/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '在終端機接續' })).toBeNull()
})

test('the refresh button reads the conversations again at once', async () => {
  render(<App />)
  await openProject('one')
  await click('對話')
  const count = () => calls.filter(([c]) => c === 'project_conversations').length
  await waitFor(() => expect(count()).toBe(1))
  await click('重新整理')
  await waitFor(() => expect(count()).toBe(2), { timeout: 500 })
})

test('the width of the file list can be changed, and stays', async () => {
  const first = render(<App />)
  await openProject('one')
  const edge = () => screen.findByRole('separator', { name: '檔案清單的寬度' })
  const width = async () => Number((await edge()).getAttribute('aria-valuenow'))
  const before = await width()
  ;(await edge()).focus()
  await userEvent.keyboard('{ArrowRight}{ArrowRight}')
  const after = await width()
  expect(after).toBeGreaterThan(before)
  await userEvent.keyboard('{ArrowLeft>40/}')
  expect(await width()).toBe(200)
  await userEvent.keyboard('{ArrowRight}')
  const last = await width()
  first.unmount()
  render(<App />)
  // The same in every project.
  await openProject('two')
  expect(await width()).toBe(last)
  await userEvent.dblClick(await edge())
  expect(await width()).toBe(before)
  await click('收合檔案清單')
  expect(screen.queryByRole('separator', { name: '檔案清單的寬度' })).toBeNull()
})

test('conversations can be grouped by tool, and stay that way', async () => {
  answers.project_conversations = () => [
    {
      tool: 'claude',
      conversations: [chat('claude', 'a', 'C1', 3000), chat('claude', 'b', 'C2', 1000)],
      error: null,
    },
    { tool: 'codex', conversations: [chat('codex', 'c', 'X1', 2000)], error: null },
    { tool: 'antigravity', conversations: [], error: null },
  ]
  const names = () =>
    screen.getAllByRole('button', { name: /[CX]\d/ }).map((b) => b.textContent!.match(/[CX]\d/)![0])
  const first = render(<App />)
  await openProject('one')
  await click('對話')
  await screen.findByText('C1')
  expect(names()).toEqual(['C1', 'X1', 'C2'])
  await click('依平台')
  expect(names()).toEqual(['C1', 'C2', 'X1'])
  const list = (name: string) => screen.queryByRole('list', { name })
  expect([list('Claude Code'), list('Codex')].every(Boolean)).toBe(true)
  // No heading for a tool without conversations.
  expect(list('Antigravity')).toBeNull()
  first.unmount()
  render(<App />)
  await openProject('one')
  await click('對話')
  await screen.findByText('C1')
  expect(names()).toEqual(['C1', 'C2', 'X1'])
})

const oneChat = (tool: string, more = {}) => () => [
  { tool, conversations: [chat(tool, 'id-1', 'Fix it', 1000, more)], error: null },
]
const chatMenu = async (item: string) => {
  await openProject('one')
  await click('對話')
  const row = await screen.findByRole('button', { name: /Fix it/ })
  await userEvent.pointer({ keys: '[MouseRight]', target: row })
  return userEvent.click(await screen.findByRole('menuitem', { name: item }))
}
const deleted = () => calls.filter(([c]) => c === 'delete_conversation').map(([, a]) => a)

test('a conversation is deleted only after a confirmation', async () => {
  answers.project_conversations = oneChat('claude')
  answers.delete_conversation = () => {
    answers.project_conversations = () => []
    return null
  }
  render(<App />)
  await chatMenu('刪除…')
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText(/Fix it/)).toBeTruthy()
  expect(dialog.getByText(/資源回收筒/)).toBeTruthy()
  await userEvent.click(dialog.getByRole('button', { name: '取消' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(deleted()).toEqual([])

  await chatMenu('刪除…')
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '刪除' }))
  await waitFor(() => expect(deleted()).toEqual([{ projectId: 1, tool: 'claude', id: 'id-1' }]))
  await waitFor(() => expect(screen.queryByText('Fix it')).toBeNull())
})

test('a deleted conversation is gone even if the list is out of date', async () => {
  answers.project_conversations = oneChat('codex')
  answers.delete_conversation = () => null
  render(<App />)
  await chatMenu('刪除…')
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '刪除' }))
  await waitFor(() => expect(screen.queryByText('Fix it')).toBeNull())
})

test('a deletion that cannot be undone says so, and a failure is shown', async () => {
  answers.project_conversations = oneChat('codex')
  answers.delete_conversation = () => {
    throw { code: 'delete', detail: 'busy' }
  }
  render(<App />)
  await chatMenu('刪除…')
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText(/無法復原/)).toBeTruthy()
  await userEvent.click(dialog.getByRole('button', { name: '刪除' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/無法刪除.*busy/)
  expect(screen.getByRole('button', { name: /Fix it/ })).toBeTruthy()
})

test('the menu of a conversation continues it and copies the command', async () => {
  answers.project_conversations = oneChat('antigravity')
  let copied = ''
  answers['plugin:clipboard-manager|write_text'] = (args) => {
    copied = String(args.text)
    return null
  }
  render(<App />)
  await chatMenu('複製接續指令')
  await waitFor(() => expect(copied).toBe('agy --conversation id-1'))
  await chatMenu('在終端機接續')
  await waitFor(() => expect(calls.some(([c, a]) => c === 'terminal_open' && a.resume === 'id-1')).toBe(true))
})

test('a conversation of the Antigravity app cannot be deleted here', async () => {
  answers.project_conversations = oneChat('antigravity', { origin: 'desktop', resumable: false })
  render(<App />)
  await openProject('one')
  await click('對話')
  const row = await screen.findByRole('button', { name: /Fix it/ })
  await userEvent.pointer({ keys: '[MouseRight]', target: row })
  const item = await screen.findByRole<HTMLButtonElement>('menuitem', { name: '刪除…' })
  expect(item.disabled).toBe(true)
})

const manyFiles = () => {
  answers.project_dir = () => ['a.txt', 'b.txt', 'docs/x.md'].map((p) => entry(p))
  answers.project_file = ({ path }) => ({ kind: 'text', text: `content of ${path}`, truncated: false })
}
const listed = (name: string) =>
  within(document.querySelector<HTMLElement>('.browse')!).findByTitle(name)
const side = (n: number) => within(screen.getAllByRole('region', { name: /^編輯區/ })[n]!)
const tabNames = (n: number) =>
  side(n)
    .getAllByRole('tab')
    .map((tab) => tab.textContent)
const tabMenu = async (tab: string, item: string) => {
  await userEvent.pointer({ keys: '[MouseRight]', target: side(0).getByRole('tab', { name: tab }) })
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}

test('files open in tabs, and a double click keeps one', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  await userEvent.click(await listed('a.txt'))
  await userEvent.click(await listed('b.txt'))
  expect(tabNames(0)).toEqual(['b.txt'])
  await userEvent.dblClick(await listed('b.txt'))
  await userEvent.click(await listed('a.txt'))
  expect(tabNames(0)).toEqual(['b.txt', 'a.txt'])
  expect(await side(0).findByText('content of a.txt')).toBeTruthy()
  await userEvent.click(side(0).getByRole('tab', { name: 'b.txt' }))
  // The list shows which file is in front.
  expect((await listed('b.txt')).getAttribute('aria-current')).toBe('true')
  await userEvent.click(side(0).getByRole('button', { name: '關閉 b.txt' }))
  expect(tabNames(0)).toEqual(['a.txt'])
  await userEvent.click(side(0).getByRole('button', { name: '關閉 a.txt' }))
  expect(screen.getByText('選一個檔案來看，或是開始新對話。')).toBeTruthy()
})

const focused = () => document.activeElement as HTMLElement

test('the arrow keys go through the tabs, and leave the page alone', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  for (const name of ['a.txt', 'b.txt', 'x.md']) await userEvent.dblClick(await listed(name))
  side(0).getByRole('tab', { name: 'x.md' }).focus()
  await userEvent.keyboard('{ArrowRight}')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'a.txt', selected: true }))
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'b.txt', selected: true }))
  await userEvent.keyboard('{Home}')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'a.txt', selected: true }))
  await userEvent.keyboard('{End}')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'x.md', selected: true }))
  // In a chat they move the cursor.
  await click('新對話')
  await userEvent.click(screen.getByRole('menuitem', { name: '與 Codex 的新對話' }))
  await userEvent.type(await composer(), 'ab{ArrowLeft}c')
  expect((await composer()).value).toBe('acb')
  // The tab keeps the focus, also when a chat comes to the front.
  side(0).getByRole('tab', { name: 'x.md' }).focus()
  await userEvent.keyboard('{Enter}{ArrowRight}')
  expect(focused().getAttribute('role')).toBe('tab')
  expect(focused().getAttribute('aria-selected')).toBe('true')
})

test('closing a tab with the keyboard puts the focus where the user can go on', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  for (const name of ['a.txt', 'b.txt', 'x.md']) await userEvent.dblClick(await listed(name))
  const close = async (name: string) => {
    side(0).getByRole('button', { name: `關閉 ${name}` }).focus()
    await userEvent.keyboard('{Enter}')
  }
  await userEvent.click(side(0).getByRole('tab', { name: 'b.txt' }))
  // In the middle, then the last, then the only one.
  await close('b.txt')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'x.md', selected: true }))
  await close('x.md')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'a.txt', selected: true }))
  await close('a.txt')
  expect(focused().textContent).toContain('選一個檔案來看')
  expect(focused().tagName).not.toBe('BODY')
  // A key that is still held down starts nothing.
  await userEvent.keyboard('{Enter}')
  expect(sent('chat_open')).toEqual([])
})

test('closing with the menu or on one of two sides keeps the focus in the editor', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  for (const name of ['a.txt', 'b.txt']) await userEvent.dblClick(await listed(name))
  side(0).getByRole('tab', { name: 'b.txt' }).focus()
  await tabMenu('b.txt', '關閉')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'a.txt' }))
  await tabMenu('a.txt', '在另一側開啟')
  side(1).getByRole('button', { name: '關閉 a.txt' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(focused()).toBe(side(0).getByRole('tab', { name: 'a.txt' }))
})

test('a shell can be left and entered again with the keyboard, and goes on', async () => {
  answers.terminal_open = () => 7
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  const start = region.getByRole('button', { name: '終端機' })
  start.focus()
  await userEvent.keyboard('{Enter}')
  const input = await waitFor(() => {
    const input = document.querySelector<HTMLElement>('.xterm-helper-textarea')!
    expect(focused()).toBe(input)
    return input
  })
  const written = () => sent('terminal_write').map(({ data }) => data)
  // The way out can be seen, and is read out.
  const hint = region.getByText(/Ctrl\+Shift\+↑/)
  expect(input.getAttribute('aria-describedby')).toBe(hint.id)
  // The program gets Tab, which completes there.
  fireEvent.keyDown(input, { key: 'Tab', code: 'Tab', keyCode: 9 })
  await waitFor(() => expect(written()).toEqual(['\t']))
  expect(focused()).toBe(input)

  const chord = (target: HTMLElement, key: string, keyCode: number) =>
    fireEvent.keyDown(target, { key, code: key, keyCode, ctrlKey: true, shiftKey: true })
  chord(input, 'ArrowUp', 38)
  const tab = region.getByRole('tab', { name: '終端機', selected: true })
  expect(focused()).toBe(tab)
  chord(tab, 'ArrowDown', 40)
  expect(focused()).toBe(input)
  chord(input, 'ArrowUp', 38)
  await userEvent.keyboard('{Enter}')
  expect(focused()).toBe(input)
  await settle()
  expect(written()).toEqual(['\t'])
  expect(sent('terminal_open')).toHaveLength(1)
  expect(sent('terminal_close')).toHaveLength(0)
})

test('closing the last terminal leads back to where one is started', async () => {
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  region.getByRole('button', { name: '關閉 終端機' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(focused()).toBe(region.getByRole('button', { name: '終端機' }))
})

test('closing the last terminal keeps the focus there when the folder is missing', async () => {
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  answers.projects = () => [{ id: 1, name: 'one', path: 'C:\\one', exists: false }]
  fireEvent.focus(window)
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('C:\\one'))
  region.getByRole('button', { name: '關閉 終端機' }).focus()
  await userEvent.keyboard('{Enter}')
  expect(focused()).not.toBe(document.body)
  expect(screen.getByRole('region', { name: '終端機' }).contains(document.activeElement)).toBe(true)
})

test('the list of a project does not have the icon of the sidebar', async () => {
  render(<App />)
  await openProject('one')
  const icon = (name: string) => screen.getByRole('button', { name }).querySelector('.icon')!.innerHTML
  expect(icon('收合檔案清單')).not.toBe(icon('固定展開側欄'))
})

test('two files can be seen side by side', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  await userEvent.dblClick(await listed('a.txt'))
  await userEvent.dblClick(await listed('b.txt'))
  await tabMenu('a.txt', '在另一側開啟')
  expect([tabNames(0), tabNames(1)]).toEqual([['a.txt', 'b.txt'], ['a.txt']])
  expect(await side(0).findByText('content of b.txt')).toBeTruthy()
  expect(await side(1).findByText('content of a.txt')).toBeTruthy()
  // A click into one side makes it the one where files open.
  await userEvent.click(side(0).getByText('content of b.txt'))
  await userEvent.dblClick(await listed('x.md'))
  expect(tabNames(0)).toEqual(['a.txt', 'b.txt', 'x.md'])
  await tabMenu('x.md', '關閉其他')
  expect(tabNames(0)).toEqual(['x.md'])
  await userEvent.click(side(1).getByRole('button', { name: '關閉 a.txt' }))
  expect(screen.getAllByRole('region', { name: /^編輯區/ })).toHaveLength(1)
})

test('closing one side leaves the other as it is', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  await userEvent.dblClick(await listed('x.md'))
  await tabMenu('x.md', '在另一側開啟')
  await userEvent.click(await side(1).findByRole('button', { name: '預覽' }))
  await userEvent.click(side(0).getByRole('button', { name: '關閉 x.md' }))
  expect(side(0).getByRole('article')).toBeTruthy()
})

test('a hidden tab does not ask for its file again and again', async () => {
  manyFiles()
  render(<App />)
  await openProject('one')
  await userEvent.dblClick(await listed('a.txt'))
  await userEvent.dblClick(await listed('b.txt'))
  const reads = (path: string) => calls.filter(([c, a]) => c === 'project_file' && a.path === path).length
  const before = reads('a.txt')
  const other = reads('b.txt')
  await click('重新整理')
  await waitFor(() => expect(reads('b.txt')).toBeGreaterThan(other))
  expect(reads('a.txt')).toBe(before)
})

test('a Markdown file has a preview', async () => {
  manyFiles()
  const pixel = 'data:image/png;base64,AAAA'
  answers.project_file = ({ path }) => {
    if (path === 'docs/x.md')
      return {
        kind: 'text',
        truncated: false,
        text: '# Title\n\n<script>bad()</script>\n\n- [x] done\n\n[other](../a%20b.txt) [web](https://example.com/) [bad](javascript:alert(1))\n\n![pic](img/p.png) ![far](https://example.com/p.png)',
      }
    if (path === 'docs/img/p.png') return { kind: 'image', data_url: pixel }
    return { kind: 'text', text: `content of ${path}`, truncated: false }
  }
  answers['plugin:opener|open_url'] = () => null
  render(<App />)
  await openProject('one')
  await userEvent.click(await listed('a.txt'))
  await side(0).findByText('content of a.txt')
  expect(screen.queryByRole('button', { name: '預覽' })).toBeNull()
  await userEvent.dblClick(await listed('x.md'))
  await click('預覽')
  const page = within(await screen.findByRole('article'))
  expect(page.getByRole('heading', { name: 'Title' })).toBeTruthy()
  expect(document.querySelector('article script')).toBeNull()
  expect(page.getByText(/☑ done/)).toBeTruthy()
  await waitFor(() => expect(page.getByAltText('pic').getAttribute('src')).toBe(pixel))
  // Nothing is loaded from the network.
  expect(page.queryByAltText('far')).toBeNull()
  expect(page.queryByRole('link', { name: 'bad' })).toBeNull()
  // The right button only opens the menu.
  await userEvent.pointer({ keys: '[MouseRight]', target: page.getByRole('link', { name: 'web' }) })
  expect(calls.some(([c]) => c === 'plugin:opener|open_url')).toBe(false)
  await userEvent.keyboard('{Escape}')
  await userEvent.click(page.getByRole('link', { name: 'web' }))
  await waitFor(() =>
    expect(calls.some(([c, a]) => c === 'plugin:opener|open_url' && a.url === 'https://example.com/')).toBe(true),
  )
  await userEvent.click(page.getByRole('link', { name: 'other' }))
  expect(await side(0).findByText('content of a b.txt')).toBeTruthy()
  // The page with the link stays, and what it opened makes room for the next.
  expect(tabNames(0)).toEqual(['x.md', 'a b.txt'])
  await userEvent.click(await listed('a.txt'))
  expect(tabNames(0)).toEqual(['x.md', 'a.txt'])
  await userEvent.click(side(0).getByRole('tab', { name: 'x.md' }))
  // Still the preview.
  expect(await screen.findByRole('article')).toBeTruthy()
  await click('原始碼')
  expect(screen.queryByRole('article')).toBeNull()
})

test('the project can be opened in other ways too', async () => {
  answers.project_reveal = () => null
  render(<App />)
  await openProject('one')
  await click('其他開啟方式')
  expect(screen.getByRole('menuitem', { name: '用 VS Code 開啟' })).toBeTruthy()
  await userEvent.click(screen.getByRole('menuitem', { name: /檔案總管|Finder|檔案管理員/ }))
  await waitFor(() => expect(calls).toContainEqual(['project_reveal', { projectId: 1, path: '' }]))
})

/** Lets the tool of the chat that was opened last say something. */
const say = async (...events: unknown[]) => {
  await waitFor(() => expect(calls.some(([c]) => c === 'chat_open')).toBe(true))
  const channel = calls.findLast(([c]) => c === 'chat_open')![1].events as {
    onmessage: (events: unknown[]) => void
  }
  act(() => channel.onmessage(events))
}
const sent = (command: string) => calls.filter(([c]) => c === command).map(([, a]) => a)
const READY = { type: 'ready', conversation: 'id-1', model: 'big' }
const newChat = async () => {
  await openProject('one')
  await click('與 Codex 的新對話')
}
const composer = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: '訊息' })

test('a chat shows the message and the answer', async () => {
  render(<App />)
  await newChat()
  expect(sent('chat_open')[0]).toMatchObject({ projectId: 1, tool: 'codex', resume: null })
  await say(READY)
  await userEvent.type(await composer(), 'Do it{Shift>}{Enter}{/Shift}now{Enter}')
  expect(sent('chat_send')).toEqual([{ id: 1, text: 'Do it\nnow', typed: true }])
  expect((await composer()).value).toBe('')
  const log = within(screen.getByRole('log'))
  expect(log.getByText(/Do it/)).toBeTruthy()
  expect(screen.getByRole('tab', { name: /Do it/ })).toBeTruthy()
  // One message at a time: now there is a button to stop.
  await userEvent.type(await composer(), 'more{Enter}')
  expect(sent('chat_send')).toHaveLength(1)
  await click('停止')
  expect(sent('chat_interrupt')).toEqual([{ id: 1 }])
  await say({ type: 'text', id: 'a', role: 'agent', text: '**Do', append: true })
  await say({ type: 'text', id: 'a', role: 'agent', text: 'ne**', append: true }, { type: 'idle', error: null })
  expect((await log.findByText('Done')).tagName).toBe('STRONG')
  expect(screen.getByRole('button', { name: '送出' })).toBeTruthy()
})

test('Enter in an input method does not send', async () => {
  render(<App />)
  await newChat()
  const box = await composer()
  await userEvent.type(box, 'ni')
  fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
  expect(sent('chat_send')).toEqual([])
})

test('a question names the helper that asks, also after the answer of the agent', async () => {
  render(<App />)
  await openProject('one')
  await click('與 Claude Code 的新對話')
  await say(
    READY,
    { type: 'helper', id: 'h', parent: null, kind: 'agent', title: 'Look around', tool: null, state: 'running', note: null, can_stop: true },
    { type: 'ask', id: 'q', helper: 'h', title: 'tool', detail: 'rm x', choices: ['allow', 'deny'], always: [], questions: [] },
    { type: 'idle', error: null },
  )
  expect(screen.getByRole('group', { name: '要允許這個動作嗎？' }).textContent).toContain('子代理 · Look around')
})

test('the agent acts only after a yes', async () => {
  render(<App />)
  await newChat()
  const choices = ['allow', 'allow_always', 'deny']
  const always = [
    { what: 'Bash(rm:*)', place: 'localSettings' },
    { what: 'addDirectories: C:\\x', place: 'session' },
  ]
  await say(READY, { type: 'ask', id: 'q', helper: null, title: 'command', detail: 'rm x', choices, always, questions: [] })
  const ask = within(await screen.findByRole('group', { name: '要執行這個指令嗎？' }))
  expect(ask.getByText('rm x')).toBeTruthy()
  // It says how far the second button goes.
  expect(ask.getByText('Bash(rm:*)').parentElement!.textContent).toContain('以後在這個專案都允許')
  expect(ask.getByText('使用資料夾 C:\\x')).toBeTruthy()
  await userEvent.click(ask.getByRole('button', { name: '拒絕' }))
  expect(sent('chat_answer')).toEqual([{ id: 1, ask: 'q', answer: { choice: 'deny', answers: {} } }])
  await say({ type: 'answered', id: 'q' })
  expect(screen.queryByText('rm x')).toBeNull()
})

test('a question of the agent can be answered', async () => {
  render(<App />)
  await newChat()
  const questions = [{ id: 'q1', text: 'Which?', options: [{ label: 'A', description: null }, { label: 'B', description: null }], several: false, secret: false }]
  await say(READY, { type: 'ask', id: 'q', helper: null, title: 'question', detail: '', choices: ['allow', 'deny'], always: [], questions })
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: '回答' })).disabled).toBe(true)
  await click('A')
  await click('B')
  await click('回答')
  expect(sent('chat_answer')[0]).toMatchObject({ answer: { choice: 'allow', answers: { q1: ['B'] } } })
})

test('an earlier conversation opens as a chat, once for both sides', async () => {
  answers.project_conversations = oneChat('claude')
  render(<App />)
  await openProject('one')
  await click('對話')
  await click(/Fix it/)
  await say({ type: 'text', id: 'a', role: 'user', text: 'Earlier', append: false }, READY)
  expect(await screen.findByText('Earlier')).toBeTruthy()
  expect(sent('chat_open')).toMatchObject([{ tool: 'claude', resume: 'id-1' }])
  await click('在另一側開啟')
  expect(await screen.findAllByText('Earlier')).toHaveLength(2)
  expect(sent('chat_open')).toHaveLength(1)
  // The tool ends with the last tab.
  await userEvent.click(side(0).getByRole('button', { name: '關閉 Fix it' }))
  expect(sent('chat_close')).toEqual([])
  await userEvent.click(side(0).getByRole('button', { name: '關閉 Fix it' }))
  await waitFor(() => expect(sent('chat_close')).toEqual([{ id: 1 }]))
})

test('a new chat is found again in the list', async () => {
  answers.project_conversations = oneChat('codex')
  render(<App />)
  await newChat()
  await say(READY)
  await click('對話')
  const row = await screen.findByRole('button', { name: /Fix it/ })
  expect(row.getAttribute('aria-current')).toBe('true')
  await userEvent.click(row)
  expect(sent('chat_open')).toHaveLength(1)
})

test('a tool that ends says why and can be started again', async () => {
  render(<App />)
  await newChat()
  await say(READY, { type: 'closed', error: 'no such option' })
  expect((await screen.findByRole('alert')).textContent).toContain('no such option')
  expect(screen.getByText(/還沒登入/)).toBeTruthy()
  await click('重新連線')
  await waitFor(() => expect(sent('chat_open')).toHaveLength(2))
  expect(sent('chat_open')[1]).toMatchObject({ resume: 'id-1' })
})

test('model, effort and permissions can be chosen', async () => {
  render(<App />)
  await newChat()
  // The tool starts now, to say what there is.
  await waitFor(() => expect(sent('chat_prepare')).toHaveLength(1))
  const setting = (kind: string, value: string, ...others: string[]) => ({
    id: kind,
    kind,
    value,
    options: [value, ...others].map((v) => ({ value: v, name: v.toUpperCase() })),
  })
  const settings = [setting('model', 'big', 'small'), setting('effort', 'high', 'low'), setting('mode', 'ask', 'auto')]
  await say(READY, { type: 'settings', settings })
  await userEvent.selectOptions(await screen.findByLabelText('權限'), '自動模式（auto）')
  await userEvent.selectOptions(screen.getByLabelText('模型'), 'SMALL')
  await userEvent.selectOptions(screen.getByLabelText('思考強度'), '低')
  expect(sent('chat_set')).toEqual([
    { id: 1, setting: 'mode', value: 'auto' },
    { id: 1, setting: 'model', value: 'small' },
    { id: 1, setting: 'effort', value: 'low' },
  ])
  // What the tool says counts.
  await say({ type: 'problem', error: 'not allowed' }, { type: 'settings', settings })
  expect(screen.getByLabelText<HTMLSelectElement>('權限').value).toBe('ask')
  expect(screen.getByRole('alert').textContent).toContain('not allowed')
})

const choice = (kind: string, value: string, ...others: string[]) => ({
  id: kind,
  kind,
  value,
  options: [value, ...others].map((v) => ({ value: v, name: v.toUpperCase() })),
})
const wishes = () => sent('chat_open').map((chat) => chat.wishes)
const AUTO = { kind: 'mode', value: 'auto' }

test('a new chat starts in auto mode with the model and the effort that the user chose last', async () => {
  render(<App />)
  await newChat()
  await say(READY, { type: 'settings', settings: [choice('model', 'big', 'small'), choice('effort', 'high', 'low'), choice('mode', 'ask', 'plan')] })
  await userEvent.selectOptions(await screen.findByLabelText('模型'), 'SMALL')
  await userEvent.selectOptions(screen.getByLabelText('思考強度'), '低')
  await userEvent.selectOptions(screen.getByLabelText('權限'), 'plan')
  const again = async (tool: string) => {
    await userEvent.click(screen.getByRole('button', { name: '新對話' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: `與 ${tool} 的新對話` }))
  }
  await again('Codex')
  await again('Claude Code')
  await waitFor(() => expect(wishes()).toHaveLength(3))
  expect(wishes()).toEqual([
    [AUTO],
    [{ kind: 'model', value: 'small' }, { kind: 'effort', value: 'low' }, AUTO],
    // Each tool has models of its own.
    [AUTO],
  ])
})

test('what the tool changes by itself is not remembered', async () => {
  render(<App />)
  await newChat()
  await say(READY, { type: 'settings', settings: [choice('model', 'big', 'small')] })
  await say({ type: 'settings', settings: [choice('model', 'small', 'big')] })
  await userEvent.click(screen.getByRole('button', { name: '新對話' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '與 Codex 的新對話' }))
  await waitFor(() => expect(wishes()).toEqual([[AUTO], [AUTO]]))
})

test('saved choices for new chats that make no sense are left out', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ chatDefaults: { codex: { model: 5, effort: 'low' }, shell: { model: 'x' } } }))
  render(<App />)
  await newChat()
  await waitFor(() => expect(wishes()).toEqual([[{ kind: 'effort', value: 'low' }, AUTO]]))
})

test('an earlier conversation keeps its model and goes on in auto mode', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ chatDefaults: { claude: { model: 'small' } } }))
  answers.project_conversations = oneChat('claude')
  render(<App />)
  await openProject('one')
  await click('對話')
  await click(/Fix it/)
  await waitFor(() => expect(wishes()).toEqual([[AUTO]]))
})

test('a conversation keeps the mode that the user chose in it after a restart', async () => {
  answers.project_conversations = oneChat('claude')
  const start = async () => {
    const { unmount } = render(<App />)
    await openProject('one')
    await click('對話')
    // The tab is open again after the restart, and its button to close has the name, too.
    await click(/^(?!關閉).*Fix it/)
    return unmount
  }
  const end = await start()
  await say(READY, { type: 'settings', settings: [choice('mode', 'auto', 'plan')] })
  await userEvent.selectOptions(await screen.findByLabelText('權限'), 'plan')
  end()
  await start()
  await waitFor(() => expect(wishes()).toEqual([[AUTO], [{ kind: 'mode', value: 'plan' }]]))
})

test('the mode chosen in a new chat is kept once the chat has a conversation', async () => {
  render(<App />)
  await newChat()
  await say({ ...READY, conversation: null }, { type: 'settings', settings: [choice('mode', 'auto', 'ask')] })
  await userEvent.selectOptions(await screen.findByLabelText('權限'), 'ask')
  const modes = () => JSON.parse(localStorage.getItem('tandra.settings') ?? '{}').chatModes ?? {}
  expect(modes()).toEqual({})
  await say({ ...READY, conversation: 'fresh' })
  expect(modes()).toEqual({ fresh: 'ask' })
  // Auto is the normal case and needs no note.
  await userEvent.selectOptions(screen.getByLabelText('權限'), 'auto')
  expect(modes()).toEqual({})
})

/** One conversation of Claude Code has dispatched work to Codex, and reviews it in another one. */
const dispatchedChats = () => {
  answers.project_conversations = () => [
    { tool: 'claude', conversations: [chat('claude', 'boss', 'Plan the login', 1000), chat('claude', 'review', 'Review the…', 3000)], error: null },
    { tool: 'codex', conversations: [chat('codex', 'work', 'Take over task…', 2000), chat('codex', 'alone', 'Fonts', 2500)], error: null },
  ]
  const link = { dispatch_id: 1, task_id: 21, title: 'Login API', parent: { agent: 'claude-code', conversation: 'boss' } }
  answers.dispatch_links = () => [
    { ...link, kind: 'work', agent: 'codex', conversation: 'work' },
    { ...link, kind: 'review', agent: 'claude-code', conversation: 'review' },
  ]
}
const showChats = async () => {
  render(<App />)
  await openProject('one')
  await click('對話')
}
const below = (name: string) => screen.queryByRole('list', { name: `「${name}」派出的對話` })

test('unfinished conversations are marked, and can be shown alone', async () => {
  dispatchedChats()
  const links = answers.dispatch_links as () => object[]
  let status = 'in_progress'
  answers.dispatch_links = () => links().map((link) => ({ ...link, status }))
  await showChats()
  const row = (await screen.findByText('Plan the login')).closest('button')!
  expect(within(row).getByRole('img', { name: '完成 0/1' })).toBeTruthy()
  await click('未完成')
  expect(screen.getByText('Plan the login')).toBeTruthy()
  expect(screen.queryByText('Fonts')).toBeNull()
  status = 'done'
  await click('重新整理')
  expect(await screen.findByText('沒有未完成的對話')).toBeTruthy()
  await click('未完成')
  expect(await screen.findByText('Fonts')).toBeTruthy()
})

test('dispatched conversations are below the one that dispatched them, and unfold', async () => {
  dispatchedChats()
  await showChats()
  await screen.findByText('Plan the login')
  const fold = screen.getByRole('button', { name: '「Plan the login」派出的對話' })
  expect(fold.getAttribute('aria-expanded')).toBe('false')
  expect(below('Plan the login')).toBeNull()
  await userEvent.click(fold)
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  const rows = within(below('Plan the login')!).getAllByRole('button')
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringMatching(/驗收 #21.*Login API/),
    expect.stringMatching(/執行 #21.*Login API/),
  ])
  // It stays that way while another list is shown.
  await click('檔案')
  await click('對話')
  await screen.findByText('Plan the login')
  expect(below('Plan the login')).toBeTruthy()
  await click('「Plan the login」派出的對話')
  expect(below('Plan the login')).toBeNull()
  await click('「Plan the login」派出的對話')
  await userEvent.click(within(below('Plan the login')!).getByRole('button', { name: /執行 #21/ }))
  await waitFor(() => expect(sent('chat_open')).toMatchObject([{ tool: 'codex', resume: 'work' }]))
})

test('grouped by tool, dispatched conversations stay with the one that dispatched them', async () => {
  dispatchedChats()
  await showChats()
  await click('依平台')
  expect(within(screen.getByRole('list', { name: 'Codex' })).getAllByRole('button')).toHaveLength(1)
  await click('「Plan the login」派出的對話')
  expect(within(screen.getByRole('list', { name: 'Claude Code' })).getByRole('button', { name: /執行 #21/ })).toBeTruthy()
})

test('work whose dispatcher is deleted is listed below its task', async () => {
  dispatchedChats()
  answers.delete_conversation = () => null
  await showChats()
  await userEvent.pointer({ keys: '[MouseRight]', target: await screen.findByRole('button', { name: /^Claude Code.*Plan the login/ }) })
  await userEvent.click(await screen.findByRole('menuitem', { name: '刪除…' }))
  await userEvent.click(await screen.findByRole('button', { name: '刪除' }))
  const task = await screen.findByRole('button', { name: '#21 Login API' })
  expect(task.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(task)
  expect(within(screen.getByRole('list', { name: '#21 Login API' })).getAllByRole('button')).toHaveLength(2)
})

const menuOf = async (name: string | RegExp) =>
  userEvent.pointer({ keys: '[MouseRight]', target: await screen.findByRole('button', { name }) })
const BOSS = /^Claude Code.*Plan the login/

test('a conversation is deleted together with those that it has dispatched', async () => {
  dispatchedChats()
  answers.delete_conversation = () => null
  await showChats()
  await menuOf(BOSS)
  await userEvent.click(await screen.findByRole('menuitem', { name: '刪除整組對話（3 個）…' }))
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getAllByRole('listitem').map((one) => one.textContent)).toEqual([
    'Plan the login',
    expect.stringMatching(/執行 #21 Login API/),
    expect.stringMatching(/驗收 #21 Login API/),
  ])
  expect(dialog.getByText(/Claude Code 的對話檔案會移到資源回收筒/)).toBeTruthy()
  expect(dialog.getByText(/Codex 會永久刪除/)).toBeTruthy()
  expect(deleted()).toEqual([])
  await userEvent.click(dialog.getByRole('button', { name: '刪除' }))
  await waitFor(() => expect(deleted().map(({ id }) => id)).toEqual(['review', 'work', 'boss']))
  await waitFor(() => expect(screen.queryByText('Plan the login')).toBeNull())
  // What does not belong to it stays.
  expect(screen.getByRole('button', { name: /Fonts/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /#21/ })).toBeNull()
})

test('the group of a task is deleted from its own menu, except for what only its app can delete', async () => {
  dispatchedChats()
  answers.project_conversations = () => [
    { tool: 'codex', conversations: [chat('codex', 'work', 'Take over task…', 2000)], error: null },
    { tool: 'claude', conversations: [{ ...chat('claude', 'review', 'Review the…', 3000), resumable: false }], error: null },
  ]
  answers.delete_conversation = () => null
  await showChats()
  await menuOf('#21 Login API')
  await userEvent.click(await screen.findByRole('menuitem', { name: '刪除整組對話（1 個）…' }))
  expect(await screen.findByText(/另外 1 個只能在原本的應用程式裡刪除/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: '刪除' }))
  await waitFor(() => expect(deleted().map(({ id }) => id)).toEqual(['work']))
})

test('a group in which an agent still works cannot be deleted at once', async () => {
  dispatchedChats()
  answers.agents = () => [agent({ tool: 'codex', id: 'work', state: 'busy' })]
  await showChats()
  await click('「Plan the login」派出的對話')
  await screen.findByRole('button', { name: /執行 #21/ })
  await menuOf(BOSS)
  const item = await screen.findByRole<HTMLButtonElement>('menuitem', { name: '刪除整組對話（還有對話在執行）' })
  expect(item.disabled).toBe(true)
})

test('when one of a group cannot be deleted, its dispatcher stays', async () => {
  dispatchedChats()
  answers.delete_conversation = ({ id }) => {
    if (id === 'work') throw { code: 'delete', detail: 'busy' }
    return null
  }
  await showChats()
  await click('「Plan the login」派出的對話')
  await menuOf(BOSS)
  await userEvent.click(await screen.findByRole('menuitem', { name: /刪除整組/ }))
  await userEvent.click(await screen.findByRole('button', { name: '刪除' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/無法刪除.*busy/)
  expect(deleted().map(({ id }) => id)).toEqual(['review', 'work'])
  expect(within(below('Plan the login')!).getAllByRole('button')).toHaveLength(1)
})

test('the menu of a dispatched conversation is its own', async () => {
  dispatchedChats()
  await showChats()
  await click('「Plan the login」派出的對話')
  await userEvent.pointer({ keys: '[MouseRight]', target: await screen.findByRole('button', { name: /執行 #21/ }) })
  await userEvent.click(await screen.findByRole('menuitem', { name: '開啟對話' }))
  await waitFor(() => expect(sent('chat_open')).toMatchObject([{ resume: 'work' }]))
})

test('without the records of dispatches the conversations are listed as they are', async () => {
  dispatchedChats()
  answers.dispatch_links = () => {
    throw { code: 'db', detail: 'locked' }
  }
  await showChats()
  await screen.findByText('Plan the login')
  expect(screen.getAllByRole('button', { name: /Plan the login|Review the|Take over|Fonts/ })).toHaveLength(4)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('the colors can be chosen, and stay that way', async () => {
  const { unmount } = render(<App />)
  await click('設定')
  await userEvent.click(screen.getByRole('radio', { name: '鋼藍' }))
  expect(document.documentElement.dataset.palette).toBe('steel')
  unmount()
  delete document.documentElement.dataset.palette
  render(<App />)
  await waitFor(() => expect(document.documentElement.dataset.palette).toBe('steel'))
})

test('what was typed stays when another conversation is opened', async () => {
  answers.project_conversations = () => [
    { tool: 'claude', conversations: [chat('claude', 'a', 'First', 1), chat('claude', 'b', 'Second', 2)], error: null },
  ]
  render(<App />)
  await openProject('one')
  await click('對話')
  await click(/First/)
  await userEvent.type(await composer(), 'draft')
  await click(/Second/)
  await userEvent.click(await screen.findByRole('tab', { name: 'First' }))
  expect((await composer()).value).toBe('draft')
})

test('a conversation runs in a terminal or in a chat, not in both', async () => {
  answers.project_conversations = oneChat('codex')
  const order: string[] = []
  answers.chat_close = () => order.push('close')
  answers.terminal_open = () => order.push('terminal')
  render(<App />)
  await openProject('one')
  await click('對話')
  await click(/Fix it/)
  await say(READY)
  const row = await within(document.querySelector<HTMLElement>('.browse')!).findByRole('button', { name: /Fix it/ })
  await userEvent.pointer({ keys: '[MouseRight]', target: row })
  await userEvent.click(await screen.findByRole('menuitem', { name: '在終端機接續' }))
  await waitFor(() => expect(order).toEqual(['close', 'terminal']))
  expect(screen.queryByRole('log')).toBeNull()
  await userEvent.click(row)
  expect(screen.queryByRole('log')).toBeNull()
  expect(sent('chat_open')).toHaveLength(1)
})

const spent = (more: object) => ({
  tool: 'claude', project_id: 1, month: '2026-12', model: 'claude-opus-5-6', long: false, fast: false,
  input: 0, cached: 0, write_short: 0, write_long: 0, output: 0, ...more,
})

test('the bill adds up by project, and leaves out what has no price', async () => {
  answers.tokens = () => ({
    unread: 0,
    spent: [
      spent({ output: 1_000_000 }),
      spent({ tool: 'codex', project_id: null, model: 'codex-auto-review', input: 5_000_000 }),
      spent({ month: '2026-11', input: 1_000_000 }),
    ],
  })
  render(<App />)
  await click('統計與帳單')
  const bill = await screen.findByRole('region', { name: 'AI 帳單' })
  const text = () => bill.querySelector('.receipt')!.textContent
  expect(within(bill).getByRole('region', { name: 'one' }).textContent).toMatch(/^one\$20\.00/)
  expect(within(bill).getByRole('region', { name: '其他資料夾' }).textContent).toContain('未定價')
  expect(text()).toContain('合計$20.00')
  expect(text()).toContain('不含單價表裡沒有價格的模型：codex-auto-review')
  expect(text()).toContain('Antigravity無資料')
  expect(text()).toContain('僅供娛樂，非真實帳單')
  // A price of one's own.
  await userEvent.click(within(bill).getByText('單價表'))
  await userEvent.type(within(bill).getByLabelText('codex-auto-review 輸入'), '2')
  // The other prices are not zero, but still not known.
  expect(text()).toContain('合計$20.00')
  await userEvent.type(within(bill).getByLabelText('codex-auto-review 快取'), '0')
  await userEvent.type(within(bill).getByLabelText('codex-auto-review 輸出'), '0')
  expect(text()).toContain('合計$30.00')
  const input = within(bill).getByLabelText('codex-auto-review 輸入')
  await userEvent.clear(input)
  await userEvent.type(input, '4')
  expect(text()).toContain('合計$40.00')
  await userEvent.click(within(bill).getByRole('button', { name: '還原' }))
  expect(text()).toContain('合計$20.00')
  await userEvent.selectOptions(within(bill).getByLabelText('月份'), '2026-11')
  expect(text()).toContain('合計$4.00')
})

test('the statistics add up by project and by agent', async () => {
  const task = (id: number, more: object) => ({
    task_id: id, project_id: 1, status: 'todo', assignee: null, seconds: 0, done_at: null, ...more,
  })
  answers.work = () => [
    task(1, { status: 'done', assignee: 'codex', seconds: 5400, done_at: new Date().toISOString() }),
    task(2, { status: 'in_progress', assignee: 'codex', seconds: 1800 }),
    task(3, { project_id: 2 }),
  ]
  render(<App />)
  await click('統計與帳單')
  const part = await screen.findByRole('region', { name: '統計' })
  const row = (name: string) => within(part).getByRole('row', { name: new RegExp(`^${name}`) }).textContent
  expect(row('one')).toBe('one1 / 22 小時 0 分')
  expect(row('two')).toBe('two0 / 10 分')
  expect(row('Codex')).toBe('Codex1 / 22 小時 0 分')
  expect(part.querySelector('.weeks li:last-child b')!.textContent).toBe('1')
})

test('the bill has a sum for each project and each series of models', async () => {
  answers.tokens = () => ({
    unread: 0,
    spent: [
      spent({ output: 100_000 }),
      spent({ project_id: 2, output: 1_000_000 }),
      spent({ project_id: 2, model: 'claude-opus-5', output: 1_000_000 }),
      spent({ project_id: 2, model: 'claude-sonnet-5-6', output: 1_000_000 }),
      spent({ project_id: 2, model: 'claude-odd-1', output: 1_000_000 }),
    ],
  })
  render(<App />)
  await click('統計與帳單')
  const bill = await screen.findByRole('region', { name: 'AI 帳單' })
  // What costs most comes first.
  const names = [...bill.querySelectorAll('.receipt h4')].map((h) => h.textContent)
  expect(names).toEqual(['two$55.00', 'one$2.00'])
  const two = within(within(bill).getByRole('region', { name: 'two' }))
  const row = (name: string) => two.getByRole('listitem', { name })
  expect(row('Claude Opus').textContent).toContain('$45.00')
  expect(within(row('Claude Opus')).getByText('claude-opus-5').closest('p')!.textContent).toContain('$25.00')
  expect(row('Claude Sonnet').textContent).toContain('$10.00')
  expect(row('Claude Odd').textContent).toContain('未定價')
})

test('the statistics do not wait for the tokens, and missing files are told', async () => {
  let answer: (value: unknown) => void = () => {}
  answers.tokens = () => new Promise((resolve) => (answer = resolve))
  render(<App />)
  await click('統計與帳單')
  await screen.findByRole('region', { name: '統計' })
  expect(screen.queryByRole('region', { name: 'AI 帳單' })).toBeNull()
  answer({ spent: [], unread: 2 })
  expect((await screen.findByRole('region', { name: 'AI 帳單' })).textContent).toContain('有 2 個紀錄檔讀不到')
})

vi.mock('./picture', () => ({ picture: vi.fn() }))

test('the bill is shared as a picture, without names of projects unless wanted', async () => {
  answers.tokens = () => ({ unread: 0, spent: [spent({ output: 1_000_000 })] })
  answers.save_picture = () => true
  const seen: string[] = []
  vi.mocked(picture).mockImplementation(async (paper) => {
    seen.push(paper.textContent!)
    return new Blob(['png'], { type: 'image/png' })
  })
  render(<App />)
  await click('統計與帳單')
  await click('分享')
  const dialog = within(await screen.findByRole('dialog', { name: '分享帳單' }))
  await dialog.findByRole('img', { name: 'AI 帳單' })
  await userEvent.click(dialog.getByRole('button', { name: '另存圖片' }))
  await dialog.findByText('已儲存圖片。')
  expect(seen[0]).toContain('專案 1')
  expect(seen[0]).toContain('$20.00')
  expect(seen[0]).not.toContain('one')
  expect(calls.filter(([command]) => command === 'save_picture')).toHaveLength(1)

  await userEvent.click(dialog.getByRole('checkbox', { name: '顯示專案名稱' }))
  expect(dialog.queryByText('已儲存圖片。')).toBeNull()
  await dialog.findByRole('img', { name: 'AI 帳單' })
  // The user can also change their mind in the window of the system.
  answers.save_picture = () => false
  await userEvent.click(dialog.getByRole('button', { name: '另存圖片' }))
  await waitFor(() => expect(calls.filter(([command]) => command === 'save_picture')).toHaveLength(2))
  expect(seen).toHaveLength(2)
  expect(seen[1]).toContain('one')
  expect(dialog.queryByText('已儲存圖片。')).toBeNull()
})

const agent = (more: object) => ({ tool: 'claude', id: 'c1', project_id: 1, state: 'waiting', since: Date.now(), ...more })
const toDo = (more: object) => ({
  id: 7, project_id: 1, title: 'Fix it', description: '', status: 'in_progress', assignee: 'codex',
  updated_at: '2026-12-25T00:00:00Z', latest_handoff: null, ...more,
})

test('the overview and the sidebar show which agent waits for the user', async () => {
  answers.agents = () => [agent({}), agent({ tool: 'antigravity', id: 'g', project_id: 2, state: 'busy' })]
  answers.project_conversations = () => [
    { tool: 'claude', error: null, conversations: [{ tool: 'claude', id: 'c1', title: 'Login page', at: 1, origin: 'vscode', resumable: true }] },
  ]
  render(<App />)
  await click(/^通知/)
  const panel = within(await screen.findByRole('dialog', { name: '通知' }))
  const row = await panel.findByRole('button', { name: /Login page/ })
  expect(row.textContent).toContain('等你回覆')
  await userEvent.click(panel.getByRole('button', { name: /執行中/ }))
  expect(panel.getByRole('button', { name: /two/ }).textContent).toContain('執行中')
  const nav = within(screen.getByRole('navigation'))
  expect(nav.getByRole('button', { name: /^one/ }).textContent).toContain('等你回覆')
  expect(nav.getByRole('button', { name: /^通知/ }).textContent).toContain('1')
  // It leads to the conversations of the project, where the state is seen, too.
  await userEvent.click(row)
  const list = await screen.findByRole('list', { name: '對話' })
  expect(within(list).getByRole('button', { name: /Login page/ }).textContent).toContain('等你回覆')
})

test('a chat that asks something shows in the sidebar at once', async () => {
  render(<App />)
  await newChat()
  await say(READY)
  await userEvent.type(await composer(), 'go{Enter}')
  const place = () => within(screen.getByRole('navigation')).getByRole('button', { name: /^one/ }).textContent
  await waitFor(() => expect(place()).toContain('執行中'))
  await say({ type: 'ask', id: 'q', helper: null, title: 'command', detail: 'rm x', choices: ['allow', 'deny'], always: [], questions: [] })
  await waitFor(() => expect(place()).toContain('等你回覆'))
})

test('a question in the text shows wherever the chat is listed, until the user answers', async () => {
  answers.project_conversations = oneChat('codex')
  render(<App />)
  await newChat()
  await say(READY)
  await userEvent.type(await composer(), 'go{Enter}')
  await say({ type: 'text', id: 'a', role: 'agent', text: '要用 A 還是 B？', append: false }, { type: 'idle', error: null })
  await click('對話')
  const nav = () => within(screen.getByRole('navigation')).getByRole('button', { name: /^one/ }).textContent
  const row = async () => (await screen.findByRole('button', { name: /Fix it/ })).textContent
  const tab = () => openTabs()[0]!.textContent
  const WAITS = '等你回覆'
  await waitFor(() => expect(nav()).toContain(WAITS))
  expect([await row(), tab()]).toEqual([expect.stringContaining(WAITS), expect.stringContaining(WAITS)])
  await userEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: /^總覽/ }))
  await click(/^通知/)
  const panel = within(await screen.findByRole('dialog', { name: '通知' }))
  await userEvent.click(await panel.findByRole('button', { name: new RegExp(WAITS) }))
  // Looking at it is not an answer.
  expect(nav()).toContain(WAITS)
  await userEvent.type(await composer(), 'A{Enter}')
  await waitFor(() => expect(nav()).not.toContain(WAITS))
  expect(await row()).not.toContain(WAITS)
  expect(tab()).not.toContain(WAITS)
})

test('a group that is folded away shows that something in it waits', async () => {
  dispatchedChats()
  answers.agents = () => [agent({ tool: 'codex', id: 'work' })]
  await showChats()
  const fold = await screen.findByRole('button', { name: /「Plan the login」派出的對話/ })
  const boss = () => screen.getByRole('button', { name: /^Claude Code.*Plan the login/ }).textContent
  await waitFor(() => expect(boss()).toContain('等你回覆'))
  await userEvent.click(fold)
  expect(screen.getByRole('button', { name: /執行 #21/ }).textContent).toContain('等你回覆')
  expect(boss()).not.toContain('等你回覆')
})

test('a task is handed to another agent with one click', async () => {
  answers.project_tasks = () => [toDo({})]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/Fix it/)
  await userEvent.click(within(screen.getByRole('group', { name: '交接給' })).getByRole('button', { name: 'Claude Code' }))
  await waitFor(() => expect(sent('chat_send')).toHaveLength(1))
  expect(sent('chat_open')[0]).toMatchObject({ projectId: 1, tool: 'claude', resume: null })
  const text = sent('chat_send')[0]!.text as string
  expect(text).toContain('#7 "Fix it"')
  expect(text).toContain('claude-code')
  expect(screen.getByRole('log', { name: /Claude Code/ })).toBeTruthy()
})

const handOverTo = async (group: string) => {
  render(<App />)
  await openProject('one')
  await userEvent.click(await screen.findByRole('tab', { name: /^(任務|Tasks)/ }))
  await click(/Fix it/)
  return within(screen.getByRole('group', { name: group }))
}

test.each([
  ['zh-TW', '交接給', /立即.*送出.*改派/],
  ['en', 'Hand over to', /right away.*assign/],
])('what handing over does can be seen and is read out before it is done (%s)', async (language, group, words) => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([language])
  answers.project_tasks = () => [toDo({ status: 'waiting' })]
  const place = await handOverTo(group)
  const hint = place.getByText(words)
  const buttons = place.getAllByRole('button')
  expect(buttons).toHaveLength(3)
  for (const button of buttons) expect(button.getAttribute('aria-describedby')).toBe(hint.id)
  expect(document.getElementById(hint.id)).toBe(hint)
  expect(sent('chat_open')).toEqual([])
})

test.each([
  ['a double click', (button: HTMLElement) => userEvent.dblClick(button)],
  ['Enter that is held', async (button: HTMLElement) => {
    button.focus()
    await userEvent.keyboard('{Enter>3/}')
  }],
  ['the space bar', async (button: HTMLElement) => {
    button.focus()
    await userEvent.keyboard(' ')
  }],
])('%s hands a task over once', async (_, press) => {
  answers.project_tasks = () => [toDo({})]
  const place = await handOverTo('交接給')
  await press(place.getByRole('button', { name: 'Codex' }))
  await waitFor(() => expect(sent('chat_send')).toHaveLength(1))
  await settle()
  expect(sent('chat_open')).toHaveLength(1)
  expect(sent('chat_send')).toHaveLength(1)
})

test('a finished task has nothing to hand over', async () => {
  answers.project_tasks = () => [toDo({ status: 'done' })]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/^完成/)
  await click(/Fix it/)
  expect(screen.queryByRole('group', { name: '交接給' })).toBeNull()
})

/** The code in the message that asks for a handoff. */
const codeOf = (message: number) => /request "([^"]+)"/.exec(sent('chat_send')[message]!.text as string)![1]

test('a chat writes its handoff, and then the next agent starts', async () => {
  const old = { id: 3, from: 'codex', to: 'antigravity', done: 'x', next: 'y', at: '2026-12-25T00:00:00Z' }
  answers.project_tasks = () => [toDo({ latest_handoff: old })]
  render(<App />)
  await newChat()
  await say(READY)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '交接…' }).disabled).toBe(true)
  await userEvent.type(await composer(), 'go{Enter}')
  await say({ type: 'idle', error: null })
  await click('交接…')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Antigravity' }))
  await waitFor(() => expect(sent('chat_send')).toHaveLength(2))
  expect(sent('chat_send')[1]!.text).toContain('add_handoff')
  expect(sent('chat_open')).toHaveLength(1)
  answers.project_tasks = () => [toDo({ latest_handoff: { ...old, id: 4, request: codeOf(1) } })]
  await say({ type: 'idle', error: null })
  await waitFor(() => expect(sent('chat_send')).toHaveLength(3))
  expect(sent('chat_open')[1]).toMatchObject({ tool: 'antigravity' })
  expect(sent('chat_send')[2]!.text).toContain('#7 "Fix it"')
  expect(screen.queryByRole('group', { name: /要交接哪個任務/ })).toBeNull()
})

test('without a handoff no other agent starts', async () => {
  render(<App />)
  await newChat()
  await say(READY)
  await userEvent.type(await composer(), 'go{Enter}')
  await say({ type: 'idle', error: null })
  await click('交接…')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Claude Code' }))
  await waitFor(() => expect(sent('chat_send')).toHaveLength(2))
  await say({ type: 'idle', error: null })
  expect((await screen.findByRole('alert')).textContent).toContain('沒有寫下交接')
  expect(sent('chat_open')).toHaveLength(1)
})

/** A chat with a draft that is being handed to Antigravity. */
const passingOn = async () => {
  render(<App />)
  await newChat()
  await say(READY)
  await userEvent.type(await composer(), 'go{Enter}')
  await say({ type: 'idle', error: null })
  await userEvent.type(await composer(), 'my draft')
  await click('交接…')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Antigravity' }))
  await waitFor(() => expect(sent('chat_send')).toHaveLength(2))
}
const draft = async () => ((await composer()) as HTMLTextAreaElement).value

test('handing a chat over keeps what is written but not sent', async () => {
  await passingOn()
  expect(await draft()).toBe('my draft')
  await say({ type: 'unsent' })
  expect(await draft()).toBe('my draft')
})

test('after a stop nobody takes over, and nothing is said about it', async () => {
  answers.project_tasks = () => [toDo({})]
  await passingOn()
  const handoff = { id: 4, from: 'codex', to: 'antigravity', done: 'x', next: 'y', at: '2026-12-25T00:00:00Z' }
  answers.project_tasks = () => [toDo({ latest_handoff: handoff })]
  await click('停止')
  await say({ type: 'idle', error: null })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(sent('chat_open')).toHaveLength(1)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a handoff of another agent does not count', async () => {
  answers.project_tasks = () => [toDo({})]
  await passingOn()
  const handoff = { id: 4, from: 'claude-code', to: 'antigravity', done: 'x', next: 'y', at: '2026-12-25T00:00:00Z' }
  answers.project_tasks = () => [toDo({ latest_handoff: handoff })]
  await say({ type: 'idle', error: null })
  expect((await screen.findByRole('alert')).textContent).toContain('沒有寫下交接')
  expect(sent('chat_open')).toHaveLength(1)
})

const passed = (id: number, more: object = {}) => ({
  id, from: 'codex', to: 'antigravity', done: 'x', next: 'y', at: '2026-12-25T00:00:00Z', request: null, ...more,
})
const whichTask = () => screen.findByRole('group', { name: /要交接哪個任務/ })
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

test('the handoff of this chat counts, also when another chat has handed over later', async () => {
  answers.project_tasks = () => [toDo({})]
  await passingOn()
  answers.project_tasks = () => [
    toDo({ id: 99, title: 'Other chat', latest_handoff: passed(5, { request: 'of-another-chat' }) }),
    toDo({ latest_handoff: passed(4, { request: codeOf(1) }) }),
  ]
  await say({ type: 'idle', error: null })
  await waitFor(() => expect(sent('chat_send')).toHaveLength(3))
  expect(sent('chat_send')[2]!.text).toContain('#7 "Fix it"')
  await settle()
  expect(sent('chat_open')).toHaveLength(2)
})

test('a single handoff that cannot be checked starts nobody until the user chooses it', async () => {
  answers.project_tasks = () => [toDo({})]
  await passingOn()
  answers.project_tasks = () => [
    toDo({}),
    toDo({ id: 99, title: 'Other chat', latest_handoff: passed(5) }),
  ]
  await say({ type: 'idle', error: null })
  const group = await whichTask()
  expect(sent('chat_open')).toHaveLength(1)
  const row = within(group).getByRole('button', { name: /#99.*Other chat/ })
  // Two clicks at once still start one agent.
  act(() => {
    fireEvent.click(row)
    fireEvent.click(row)
  })
  await waitFor(() => expect(sent('chat_send')).toHaveLength(3))
  await settle()
  expect(sent('chat_open')).toHaveLength(2)
  expect(sent('chat_send')).toHaveLength(3)
  expect(sent('chat_send')[2]!.text).toContain('#99 "Other chat"')
})

test('a handoff that cannot be checked can be left alone', async () => {
  answers.project_tasks = () => [toDo({})]
  await passingOn()
  answers.project_tasks = () => [toDo({ latest_handoff: passed(4, { request: 'of-another-chat' }) })]
  await say({ type: 'idle', error: null })
  await userEvent.click(within(await whichTask()).getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('group', { name: /要交接哪個任務/ })).toBeNull()
  await settle()
  expect(sent('chat_open')).toHaveLength(1)
  expect(sent('chat_send')).toHaveLength(2)
  expect(await draft()).toBe('my draft')
})

test('the first request that is written stays the only one while it runs', async () => {
  const waiting: (() => void)[] = []
  answers.project_tasks = () => [toDo({})]
  render(<App />)
  await newChat()
  await say(READY)
  await userEvent.type(await composer(), 'go{Enter}')
  await say({ type: 'idle', error: null })
  await settle()
  answers.project_tasks = () => new Promise((resolve) => waiting.push(() => resolve([toDo({})])))
  for (let i = 0; i < 2; i++) {
    await click('交接…')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Antigravity' }))
  }
  answers.project_tasks = () => [toDo({})]
  await act(async () => waiting.forEach((answer) => answer()))
  await settle()
  expect(sent('chat_send').filter(({ text }) => /add_handoff/.test(text as string))).toHaveLength(1)
})

test('a message is not lost when the tool cannot be started', async () => {
  let refuse: (error: unknown) => void = () => {}
  answers.chat_open = () => new Promise((_, reject) => (refuse = reject))
  render(<App />)
  await newChat()
  await userEvent.type(await composer(), 'unsent message{Enter}')
  await userEvent.type(await composer(), 'later draft')
  await act(async () => refuse({ code: 'not_installed', detail: 'codex' }))
  answers.chat_open = () => 2
  await click('重新連線')
  expect(await draft()).toBe('unsent message\nlater draft')
  await settle()
  expect(sent('chat_send')).toEqual([])
  await say(READY)
  await userEvent.type(await composer(), '{Enter}')
  expect(sent('chat_send')).toEqual([{ id: 2, text: 'unsent message\nlater draft', typed: true }])
})

test('a task that could not be handed over is sent again by hand, apart from the draft', async () => {
  answers.project_tasks = () => [toDo({})]
  let refuse: (error: unknown) => void = () => {}
  answers.chat_open = () => new Promise((_, reject) => (refuse = reject))
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/Fix it/)
  await userEvent.click(within(screen.getByRole('group', { name: '交接給' })).getByRole('button', { name: 'Claude Code' }))
  await userEvent.type(await composer(), 'mine')
  await act(async () => refuse({ code: 'not_installed', detail: 'claude' }))
  answers.chat_open = () => 2
  await click('重新連線')
  expect(await draft()).toBe('mine')
  await settle()
  expect(sent('chat_send')).toEqual([])
  await click('送出接手指示')
  await waitFor(() => expect(sent('chat_send')).toHaveLength(1))
  expect(sent('chat_send')[0]!.text).toContain('#7 "Fix it"')
  expect(await draft()).toBe('mine')
  expect(screen.queryByRole('button', { name: '送出接手指示' })).toBeNull()
})

const HELPER = { type: 'helper', id: 'h', parent: null, kind: 'agent', title: 'Look around', tool: 's', state: 'running', note: null, can_stop: true } as const

test('a chat shows that it works, and what runs beside it', async () => {
  render(<App />)
  await newChat()
  await say(READY)
  expect(screen.queryByText(/執行中…/)).toBeNull()
  await userEvent.type(await composer(), 'go{Enter}')
  expect(await screen.findByText(/執行中…/)).toBeTruthy()
  await say({ type: 'tool', id: 's', title: 'Agent', detail: null, output: null, state: 'running' })
  await say(HELPER)
  await say({ type: 'inside', id: 'h', events: [{ type: 'text', id: 'x', role: 'agent', text: 'inside text', append: false }] })
  await say({ type: 'idle', error: null })
  // The answer is there, but something still goes on.
  expect(screen.getByRole('progressbar', { name: '已結束（0）' })).toBeTruthy()
  expect(screen.getByText('背景還有 1 項在執行')).toBeTruthy()
  expect(openTabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!.textContent).toContain('執行中')
  expect(screen.queryByText('inside text')).toBeNull()
  await click('查看過程')
  expect(await screen.findByText('inside text')).toBeTruthy()
  expect(sent('chat_look')).toContainEqual({ id: 1, helper: 'h' })
  await click('停止這一項')
  expect(sent('chat_stop')).toEqual([{ id: 1, helper: 'h' }])
  await click('返回對話')
  expect(screen.queryByText('inside text')).toBeNull()
  await say({ ...HELPER, title: null, state: 'done' })
  expect(screen.queryByText(/在執行/)).toBeNull()
  // There is nothing left to wait for.
  expect(screen.queryByRole('progressbar', { name: '已結束（1）' })).toBeNull()
  // One that is over can still be looked at.
  await click('已結束（1）')
  await click(/Look around/)
  expect(await screen.findByText('inside text')).toBeTruthy()
})

const pull = {
  number: 9,
  title: 'Show PRs',
  url: 'https://github.com/a/b/pull/9',
  author: 'ann',
  branch: 'feat/prs',
  draft: false,
  updated_at: '2026-12-25T22:40:06Z',
  review: 'approved',
  checks: 'failed',
}

test('the overview lists the open pull requests of all projects, and opens them', async () => {
  answers.project_pulls = ({ projectId }) =>
    projectId === 1 ? { pulls: [pull], checks_hidden: false } : null
  answers['plugin:opener|open_url'] = () => null
  render(<App />)
  const list = await screen.findByRole('region', { name: '開啟中的 PR' })
  const row = await within(list).findByRole('button', { name: /Show PRs/ })
  for (const part of ['#9', 'one', '已核准', '檢查失敗']) expect(row.textContent).toContain(part)
  fireEvent.click(row)
  await waitFor(() => expect(sent('plugin:opener|open_url')[0]).toMatchObject({ url: pull.url }))
  // Not of a folder that is gone.
  expect(sent('project_pulls').map(({ projectId }) => projectId)).toEqual([1, 2])
})

test('the overview says nothing about pull requests without GitHub', async () => {
  answers.project_pulls = ({ projectId }) => {
    if (projectId === 1) throw { code: 'not_installed', detail: 'gh' }
    return null
  }
  render(<App />)
  await waitFor(() => expect(sent('project_pulls')).toHaveLength(2))
  expect(screen.queryByRole('region', { name: '開啟中的 PR' })).toBeNull()
})

test('a project shows its pull requests, and reads them again only when asked', async () => {
  answers.project_pulls = () => ({ pulls: [{ ...pull, checks: null }], checks_hidden: true })
  render(<App />)
  await openProject('one')
  fireEvent.click(await screen.findByRole('tab', { name: 'PR1' }))
  expect((await screen.findByRole('button', { name: /Show PRs/ })).textContent).not.toContain('檢查')
  expect(screen.getByText(/沒有權限讀取檢查結果/)).toBeTruthy()
  const reads = sent('project_pulls').filter(({ projectId }) => projectId === 1).length
  await click('重新整理')
  await waitFor(() =>
    expect(sent('project_pulls').filter(({ projectId }) => projectId === 1)).toHaveLength(reads + 1),
  )
})

test('a project says what is missing for pull requests', async () => {
  answers.project_pulls = () => {
    throw { code: 'not_installed', detail: 'gh' }
  }
  render(<App />)
  await openProject('one')
  await click('PR')
  expect((await screen.findByRole('alert')).textContent).toContain('GitHub CLI')
  answers.project_pulls = () => null
  await click('重新整理')
  await screen.findByText('這個專案沒有連到 GitHub。')
})

test('known pull requests stay when GitHub cannot be asked', async () => {
  let offline = false
  answers.project_pulls = ({ projectId }) => {
    if (projectId === 2) throw { code: 'github', detail: 'offline' }
    if (offline) throw { code: 'github', detail: 'offline' }
    return { pulls: [], checks_hidden: false }
  }
  render(<App />)
  // The other project may have some.
  const all = await screen.findByRole('region', { name: '開啟中的 PR' })
  await within(all).findByText('有些專案讀取失敗，列表可能不完整。')
  expect(within(all).queryByText('沒有開啟中的 PR。')).toBeNull()

  answers.project_pulls = () => {
    if (offline) throw { code: 'github', detail: 'offline' }
    return { pulls: [pull], checks_hidden: false }
  }
  await openProject('one')
  await click('PR')
  await click('重新整理')
  await screen.findByRole('button', { name: /Show PRs/ })
  offline = true
  await click('重新整理')
  expect((await screen.findByRole('alert')).textContent).toContain('offline')
  expect(screen.getByRole('button', { name: /Show PRs/ })).toBeTruthy()
})

test('the project that is opened comes before the others', async () => {
  const waiting: (() => void)[] = []
  answers.projects = () =>
    ['one', 'two', 'four'].map((name, i) => ({ id: i + 1, name, path: name, exists: true }))
  answers.project_pulls = () => new Promise((done) => waiting.push(() => done(null)))
  render(<App />)
  await waitFor(() => expect(waiting).toHaveLength(1))
  await openProject('four')
  waiting[0]!()
  await waitFor(() => expect(sent('project_pulls').map(({ projectId }) => projectId)).toEqual([1, 3]))
})

const dispatched = (more: object = {}): Dispatch => ({
  id: 40, project_id: 1, task_id: 7, kind: 'work', work_id: null, from: 'claude-code', to: 'codex',
  status: 'queued', reason: null, attempts: 0, accepted: null, depends_on: [],
  created_at: '2026-12-25T00:00:00Z', updated_at: '2026-12-25T00:00:00Z', ...more,
})
const review = (more: object = {}) =>
  dispatched({ id: 41, kind: 'review', work_id: 40, from: 'codex', to: 'claude-code', ...more })
const taskWith = (latest_dispatch: Dispatch | null, more: object = {}) =>
  toDo({ status: 'todo', latest_dispatch, ...more }) as Task

const showDispatch = (
  shown: Task,
  { tasks = [shown], missing = false, here = true, hasChat = true, language = 'zh-TW' as 'zh-TW' | 'en', onAct = (_: DispatchAct) => {} } = {},
) =>
  render(
    <TextsContext value={texts[language]}>
      <DispatchView task={shown} tasks={tasks} missing={missing} here={here} hasChat={hasChat} onAct={onAct} />
    </TextsContext>,
  )
const buttons = () => screen.queryAllByRole('button').map((button) => button.textContent)

test.each([
  ['pending', ['允許', '取消']],
  ['queued', ['取消']],
  ['running', ['停止', '開啟對話']],
  ['waiting', ['停止', '開啟對話']],
  ['failed', ['重試', '取消']],
  ['interrupted', ['重試', '取消']],
  ['finished', []],
  ['cancelled', []],
])('a %s dispatch has only its own buttons', (status, expected) => {
  showDispatch(taskWith(dispatched({ status })))
  expect(buttons()).toEqual(expected)
})

test.each([
  ['pending', ['允許']],
  ['failed', ['重試']],
  ['running', []],
])('without the folder a %s dispatch cannot start, but can still be ended', (status, off) => {
  showDispatch(taskWith(dispatched({ status })), { missing: true })
  const disabled = screen.getAllByRole<HTMLButtonElement>('button').filter((button) => button.disabled)
  expect(disabled.map((button) => button.textContent)).toEqual(off)
})

test('a task of a project without its folder says why nobody can take over', async () => {
  answers.project_tasks = () => [toDo({ status: 'todo' })]
  render(<App />)
  await openProject('three')
  await click(/^任務/)
  await click(/Fix it/)
  const group = await screen.findByRole('group', { name: '交接給' })
  const takers = within(group).getAllByRole<HTMLButtonElement>('button')
  expect(takers.map((button) => button.disabled)).toEqual([true, true, true])
  for (const part of [group, ...takers]) {
    expect(document.getElementById(part.getAttribute('aria-describedby')!)!.textContent).toBe('找不到資料夾')
  }
})

test('only the window that runs a dispatch can stop it or open its chat', () => {
  showDispatch(taskWith(dispatched({ status: 'running' })), { here: false })
  expect(buttons()).toEqual([])
})

test.each([
  ['a run that ended', dispatched({ status: 'finished', attempts: 1 }), ['通過']],
  ['a failed run', dispatched({ status: 'failed', attempts: 1 }), ['取消', '通過']],
  ['a run that never started', dispatched({ status: 'cancelled' }), []],
  ['a run that has not ended', dispatched({ status: 'running', attempts: 1 }), ['停止', '開啟對話']],
  ['a queued review', review(), ['取消', '通過']],
  ['a running review', review({ status: 'running', attempts: 1 }), ['停止', '開啟對話', '通過']],
  ['a failed review', review({ status: 'failed', attempts: 1 }), ['重試', '取消', '通過']],
  ['a cancelled review', review({ status: 'cancelled' }), ['通過']],
  ['an accepted run', review({ status: 'finished', accepted: true }), []],
  ['a returned run', review({ status: 'finished', accepted: false }), ['通過']],
])('for a done task, %s', (_, latest, expected) => {
  showDispatch(taskWith(latest, { status: 'done' }))
  expect(buttons()).toEqual(expected)
})

test('a dispatch says why it stopped, what it waits for and how often it has run', () => {
  const shown = taskWith(dispatched({ status: 'failed', reason: 'stopped', attempts: 2, depends_on: [8, 9, 10, 11] }))
  const tasks = [
    shown,
    taskWith(dispatched({ status: 'finished' }), { id: 8, title: 'Schema', status: 'done' }),
    taskWith(null, { id: 9, title: 'Docs', status: 'done' }),
    // Cancelled before it ever ran, which the core does not count.
    taskWith(dispatched({ status: 'cancelled' }), { id: 10, title: 'Icons', status: 'done' }),
    taskWith(null, { id: 11, title: 'Tests' }),
  ]
  showDispatch(shown, { tasks })
  const text = screen.getByRole('region', { name: '派工' }).textContent
  expect(text).toContain('已停止。')
  expect(text).toContain('第 2 次')
  // Done, but its work has not passed: it is not "unfinished".
  expect(text).toContain('#8 Schema（未通過）')
  expect(text).toContain('#11 Tests（未完成）')
  expect(text).toContain('#9 Docs')
  expect(text).not.toContain('#9 Docs（未完成）')
  expect(text).toContain('#10 Icons')
  expect(text).not.toContain('#10 Icons（未完成）')
})

test('other reasons are shown as they are, and the English page is in English', () => {
  const closed = showDispatch(taskWith(dispatched({ status: 'failed', reason: 'closed' })), { language: 'en' })
  expect(screen.getByRole('region', { name: 'Dispatch' }).textContent).toContain('The chat was closed.')
  expect(buttons()).toEqual(['Retry', 'Cancel'])
  closed.unmount()
  showDispatch(taskWith(dispatched({ status: 'failed', reason: 'no such folder' })), { language: 'en' })
  expect(screen.getByText('no such folder')).toBeTruthy()
})

test.each([
  ['done_before_start', '任務在開始前就已經完成。', 'The task was done before it could start.'],
  ['no_folder', '找不到專案的資料夾。', 'The folder of the project was not found.'],
  ['handed_to:claude-code', '任務已交接給 Claude Code。', 'The task was handed to Claude Code.'],
])('the reason %s is translated', (reason, chinese, english) => {
  for (const [language, text] of [['zh-TW', chinese], ['en', english]] as const) {
    const view = showDispatch(taskWith(dispatched({ status: 'cancelled', reason })), { language })
    expect(screen.getByText(text)).toBeTruthy()
    view.unmount()
  }
})

test('a review names the agent that reviews as the one who dispatched', () => {
  showDispatch(taskWith(review(), { status: 'done' }))
  const value = (name: string) => screen.getByText(name, { selector: 'dt' }).nextElementSibling!.textContent
  expect(value('派工者')).toBe('Claude Code')
  expect(value('執行者')).toBe('Codex')
  expect(value('驗收者')).toBe('Claude Code')
  expect(value('驗收結果')).toBe('未驗收')
})

/** The task tab with the one task of project one opened. */
const openDispatched = async (latest: Dispatch, more: object = {}) => {
  let current = taskWith(latest, more)
  answers.project_tasks = () => [{ ...current }]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  if (current.status === 'done' && !screen.queryByRole('button', { name: /Fix it/ })) await click(/^完成/)
  await click(/Fix it/)
  return (next: Task) => (current = next)
}
const listedRow = () => document.querySelector<HTMLElement>('.task-row .row')!
const dispatchPart = () => within(screen.getByRole('region', { name: '派工' }))
const handOverButton = () =>
  within(screen.getByRole('group', { name: '交接給' })).getByRole<HTMLButtonElement>('button', { name: 'Claude Code' })

test('allowing a dispatch asks once, also after two clicks, and loads the tasks again', async () => {
  const change = await openDispatched(dispatched({ status: 'pending' }))
  expect(listedRow().textContent).toContain('等你允許')
  answers.dispatch_allow = () => {
    change(taskWith(dispatched()))
    return dispatched()
  }
  await userEvent.dblClick(dispatchPart().getByRole('button', { name: '允許' }))
  await waitFor(() => expect(dispatchPart().queryByRole('button', { name: '允許' })).toBeNull())
  expect(sent('dispatch_allow')).toEqual([{ projectId: 1, id: 40 }])
  expect(listedRow().textContent).toContain('排隊中')
})

test('an act is not sent again while it is still running, also after the tasks are loaded again', async () => {
  await openDispatched(dispatched({ status: 'pending' }))
  let fail = (_: Error) => {}
  answers.dispatch_allow = () => new Promise((_, reject) => (fail = reject))
  const allow = () => userEvent.click(dispatchPart().getByRole('button', { name: '允許' }))
  await allow()
  const loads = sent('project_tasks').length
  fireEvent.focus(window)
  await waitFor(() => expect(sent('project_tasks').length).toBeGreaterThan(loads))
  await settle()
  await allow()
  expect(sent('dispatch_allow')).toHaveLength(1)
  // Once it has settled, it can be tried again.
  await act(async () => fail(new Error('database is locked')))
  await allow()
  expect(sent('dispatch_allow')).toHaveLength(2)
})

test('a refused act is shown with the other errors of the project', async () => {
  await openDispatched(dispatched({ status: 'failed' }))
  answers.dispatch_retry = () => {
    throw new Error('task 7 is already dispatched')
  }
  await userEvent.click(dispatchPart().getByRole('button', { name: '重試' }))
  expect((await screen.findByRole('alert')).textContent).toContain('already dispatched')
})

test('accepting a review accepts its work', async () => {
  await openDispatched(review(), { status: 'done' })
  answers.dispatch_accept = () => review()
  await userEvent.click(dispatchPart().getByRole('button', { name: '通過' }))
  expect(sent('dispatch_accept')).toEqual([{ projectId: 1, id: 40 }])
})

test('the switch starts off, and shows on once that is saved', async () => {
  let save = () => {}
  answers.set_auto_dispatch = () => new Promise<void>((resolve) => (save = resolve))
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  const box = screen.getByRole<HTMLInputElement>('checkbox', { name: '自動派工' })
  expect(box.checked).toBe(false)
  expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toContain('不用你允許')
  await userEvent.click(box)
  expect(sent('set_auto_dispatch')).toEqual([{ projectId: 1, on: true }])
  expect(box.checked).toBe(false)
  await act(async () => save())
  expect(box.checked).toBe(true)
})

test('a switch that cannot be saved stays off', async () => {
  answers.set_auto_dispatch = () => {
    throw new Error('database is locked')
  }
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  const box = screen.getByRole<HTMLInputElement>('checkbox', { name: '自動派工' })
  await userEvent.click(box)
  expect((await screen.findByRole('alert')).textContent).toContain('database is locked')
  expect(box.checked).toBe(false)
})

test.each(['pending', 'queued'])('handing over a %s task cancels its dispatch first', async (status) => {
  await openDispatched(dispatched({ status }))
  answers.dispatch_cancel = () => dispatched({ status: 'cancelled' })
  await userEvent.click(handOverButton())
  await waitFor(() => expect(sent('chat_open')).toHaveLength(1))
  const order = calls.map(([command]) => command).filter((c) => c === 'dispatch_cancel' || c === 'chat_open')
  expect(order).toEqual(['dispatch_cancel', 'chat_open'])
  expect(sent('dispatch_cancel')).toEqual([{ projectId: 1, id: 40 }])
})

test('nobody takes over when the dispatch cannot be cancelled', async () => {
  await openDispatched(dispatched())
  answers.dispatch_cancel = () => {
    throw new Error('dispatch 40 is running')
  }
  await userEvent.click(handOverButton())
  expect((await screen.findByRole('alert')).textContent).toContain('dispatch 40 is running')
  await settle()
  expect(sent('chat_open')).toEqual([])
})

test.each(['running', 'waiting'])('a %s task cannot be handed over, and says why', async (status) => {
  await openDispatched(dispatched({ status }))
  const button = handOverButton()
  expect(button.disabled).toBe(true)
  const why = document.getElementById(button.closest('[role=group]')!.getAttribute('aria-describedby')!)!
  expect(why.textContent).toContain('不能交接')
})

test('a dispatch that has started since the list was read stops the handover', async () => {
  const change = await openDispatched(dispatched())
  change(taskWith(dispatched({ status: 'running' })))
  await userEvent.click(handOverButton())
  await waitFor(() => expect(handOverButton().disabled).toBe(true))
  expect(screen.getByText(/不能交接/)).toBeTruthy()
  expect(sent('chat_open')).toEqual([])
  expect(sent('dispatch_cancel')).toEqual([])
})

/** The chat writes the handoff of the task, while the task has this dispatch. */
const passDispatched = async (latest: Dispatch) => {
  answers.project_tasks = () => [taskWith(latest)]
  await passingOn()
  const handoff = passed(4, { request: codeOf(1) })
  answers.project_tasks = () => [taskWith(latest, { latest_handoff: handoff })]
  await say({ type: 'idle', error: null })
}

test('the handover of a chat starts nobody while the dispatch of the task runs', async () => {
  await passDispatched(dispatched({ status: 'running' }))
  expect((await screen.findByRole('alert')).textContent).toContain('不能交接')
  expect(sent('chat_open')).toHaveLength(1)
})

test('the handover of a chat cancels a queued dispatch first', async () => {
  answers.dispatch_cancel = () => dispatched({ status: 'cancelled' })
  await passDispatched(dispatched())
  await waitFor(() => expect(sent('chat_open')).toHaveLength(2))
  expect(sent('dispatch_cancel')).toEqual([{ projectId: 1, id: 40 }])
})

test('a load that is asked for now is not skipped, and an older answer does not replace it', async () => {
  const answer: ((value: string) => void)[] = []
  const load = () => new Promise<string>((resolve) => answer.push(resolve))
  const view = renderHook((now) => useLoaded('key', 0, load, now), { initialProps: 0 })
  view.rerender(1)
  expect(answer).toHaveLength(2)
  await act(async () => answer[1]!('new'))
  await act(async () => answer[0]!('old'))
  expect(view.result.current.value).toBe('new')
})

test('a pause drops the load that is under way, and its end loads at once', async () => {
  const answer: { done: (value: string) => void; fail: (error: string) => void }[] = []
  const load = () => new Promise<string>((done, fail) => answer.push({ done, fail }))
  const view = renderHook((paused) => useLoaded('key', 0, load, 0, paused), { initialProps: false })
  await act(async () => answer[0]!.done('first'))
  view.rerender(true)
  view.rerender(false)
  expect(answer).toHaveLength(2)
  // The folder goes away during this load, which then fails.
  view.rerender(true)
  await act(async () => answer[1]!.fail('gone'))
  expect(view.result.current).toMatchObject({ value: 'first' })
  view.rerender(false)
  expect(answer).toHaveLength(3)
  // Away and back again, before there was an answer.
  view.rerender(true)
  view.rerender(false)
  expect(answer).toHaveLength(4)
  await act(async () => answer[2]!.done('old'))
  expect(view.result.current.value).toBe('first')
  await act(async () => answer[3]!.done('new'))
  expect(view.result.current.value).toBe('new')
})

test('a double click on a handover button starts one agent', async () => {
  await openDispatched(dispatched())
  answers.dispatch_cancel = () => dispatched({ status: 'cancelled' })
  await userEvent.dblClick(handOverButton())
  await waitFor(() => expect(sent('chat_open')).toHaveLength(1))
  await settle()
  expect(sent('chat_open')).toHaveLength(1)
  expect(sent('dispatch_cancel')).toHaveLength(1)
})

/** Two handoffs that cannot be checked, one of a task with this dispatch. */
const askWhich = async (latest: Dispatch) => {
  answers.project_tasks = () => [taskWith(latest)]
  await passingOn()
  answers.project_tasks = () => [
    taskWith(latest, { latest_handoff: passed(4) }),
    taskWith(null, { id: 99, title: 'Other chat', latest_handoff: passed(5) }),
  ]
  await say({ type: 'idle', error: null })
  await whichTask()
}
const chooseFirst = async () =>
  userEvent.click(within(await whichTask()).getByRole('button', { name: /Fix it/ }))

test('a choice of a task with a running dispatch starts nobody, and can be made again', async () => {
  await askWhich(dispatched({ status: 'running' }))
  await chooseFirst()
  expect((await screen.findByRole('alert')).textContent).toContain('不能交接')
  expect(sent('chat_open')).toHaveLength(1)
  answers.project_tasks = () => [taskWith(dispatched({ status: 'finished' }))]
  await chooseFirst()
  await waitFor(() => expect(sent('chat_open')).toHaveLength(2))
  expect(screen.queryByRole('group', { name: /要交接哪個任務/ })).toBeNull()
})

test('a choice of a queued task cancels its dispatch first, and can be made again if that fails', async () => {
  await askWhich(dispatched())
  answers.dispatch_cancel = () => {
    throw new Error('database is locked')
  }
  await chooseFirst()
  expect((await screen.findByRole('alert')).textContent).toContain('database is locked')
  expect(sent('chat_open')).toHaveLength(1)
  answers.dispatch_cancel = () => dispatched({ status: 'cancelled' })
  await chooseFirst()
  await waitFor(() => expect(sent('chat_open')).toHaveLength(2))
  const order = calls.map(([command]) => command).filter((c) => c === 'dispatch_cancel' || c === 'chat_open')
  expect(order).toEqual(['chat_open', 'dispatch_cancel', 'dispatch_cancel', 'chat_open'])
})

const ROUND = 5000
/** Lets the next round begin, after what is still under way. */
const round = async () => {
  await settle()
  act(() => void vi.advanceTimersByTime(ROUND))
  await settle()
}
afterEach(() => void vi.useRealTimers())

const STATUS = { working: 'running', asking: 'waiting', rested: 'waiting', failed: 'failed' }
const claimed = (more: object = {}) => ({ ...dispatched({ status: 'running', attempts: 1, ...more }), title: 'Fix it' })
/** The claims get these, one after the other. Gives a function that adds more. */
const queue = (...claims: object[]) => {
  // Only the interval, because React and `settle` need the other timers.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  answers.dispatch_claim = () => claims.shift() ?? null
  answers.dispatch_report = ({ id, attempt, progress }) =>
    claimed({ id, attempts: attempt, status: STATUS[(progress as Progress).state] })
  let chats = 0
  answers.chat_open = () => ++chats
  return (more: object) => void claims.push(more)
}
/** The reports in their order, for example "working" or "failed: stopped". */
const reports = () =>
  sent('dispatch_report').map(({ progress }) => {
    const said = progress as Progress
    return said.state === 'failed' ? `failed: ${said.reason}` : said.state
  })
const messages = () => sent('chat_send').map(({ text }) => text as string)
const QUESTION = { type: 'ask', id: 'q', helper: null, title: 'command', detail: 'rm x', choices: ['allow', 'deny'], always: [], questions: [] }
/** Starts the app with one claimed run. */
const running = async (more: object = {}) => {
  const add = queue(claimed(more))
  render(<App />)
  await settle()
  return add
}

test('nothing is claimed before the projects are known, and then at once', async () => {
  queue()
  let load = () => {}
  const { projects } = answers
  answers.projects = () => new Promise((resolve) => (load = () => resolve(projects!({}))))
  render(<App />)
  await round()
  expect(sent('dispatch_claim')).toEqual([])
  await act(async () => load())
  await settle()
  expect(sent('dispatch_claim')).toEqual([{ held: [] }])
  await round()
  expect(sent('dispatch_claim')).toHaveLength(2)
})

test('a claimed task starts one chat in a project that was never opened, which stays in the back', async () => {
  await running({ project_id: 2 })
  await round()
  fireEvent.focus(window)
  await round()
  expect(sent('chat_open')).toHaveLength(1)
  expect(sent('chat_open')[0]).toMatchObject({ projectId: 2, tool: 'codex', resume: null, wishes: [AUTO] })
  expect(messages()).toHaveLength(1)
  expect(messages()[0]).toContain('Take over task #7 "Fix it"')
  expect(messages()[0]).not.toContain('earlier run')
  expect(screen.getByRole('heading', { name: '總覽' })).toBeTruthy()
  expect(screen.queryByRole('log')).toBeNull()
})

test('claims go out one after the other, and name what is held', async () => {
  queue()
  const answer: ((claim: object | null) => void)[] = []
  answers.dispatch_claim = () => new Promise((resolve) => answer.push(resolve))
  render(<App />)
  await round()
  await round()
  expect(sent('dispatch_claim')).toEqual([{ held: [] }])
  await act(async () => answer[0]!(claimed()))
  await settle()
  await act(async () => answer[1]!(claimed({ id: 50, task_id: 8, to: 'claude-code' })))
  await settle()
  expect(sent('dispatch_claim')).toEqual([{ held: [] }, { held: [40] }, { held: [40, 50] }])
  expect(sent('chat_open')).toHaveLength(2)
})

test('a chat that starts by itself does not take the tab in front or the focus', async () => {
  const add = queue()
  render(<App />)
  await openProject('one')
  await click(/only-in-1/)
  add(claimed())
  await round()
  expect(tabNames(0)).toHaveLength(2)
  expect(openTabs()[0]!.getAttribute('aria-selected')).toBe('true')
})

test('a chat that starts in an empty editor is shown, but does not take the focus', async () => {
  const add = queue()
  render(<App />)
  await openProject('one')
  const place = document.activeElement
  add(claimed())
  await round()
  expect(screen.getByRole('log')).toBeTruthy()
  expect(document.activeElement).toBe(place)
})

test('a review is asked for with the number of the dispatch', async () => {
  await running({ id: 41, kind: 'review', work_id: 40, from: 'codex', to: 'claude-code' })
  expect(sent('chat_open')[0]).toMatchObject({ tool: 'claude' })
  expect(messages()[0]).toContain('review_dispatch')
  expect(messages()[0]).toContain('dispatch_id 41')
  expect(messages()[0]).toContain('#7 "Fix it"')
})

test('a later attempt is told to look for what the earlier one left', async () => {
  await running({ attempts: 2 })
  expect(messages()[0]).toContain('Take over task #7')
  expect(messages()[0]).toContain('unfinished changes')
  expect(sent('dispatch_report')[0]).toEqual({ id: 40, attempt: 2, progress: { state: 'working' } })
})

test('a question waits for the user, and every state is reported again in each round', async () => {
  await running()
  await say(READY, QUESTION)
  await settle()
  expect(reports()).toEqual(['working', 'asking'])
  expect(sent('chat_answer')).toEqual([])
  await say({ type: 'answered', id: 'q' })
  await settle()
  expect(reports()).toEqual(['working', 'asking', 'working'])
  await say({ type: 'idle', error: null })
  await round()
  expect(reports().slice(3)).toEqual(['rested', 'rested'])
  // The task became done after the turn.
  answers.dispatch_report = () => claimed({ status: 'finished' })
  await round()
  await round()
  expect(reports().slice(5)).toEqual(['rested'])
  expect(sent('dispatch_claim').at(-1)).toEqual({ held: [] })
  expect(sent('chat_close')).toEqual([])
})

test('a message of the user in a waiting chat makes the run work again', async () => {
  await running()
  await openProject('one')
  await say(READY, { type: 'idle', error: null })
  await settle()
  await userEvent.type(await composer(), 'Go on{Enter}')
  await settle()
  expect(reports()).toEqual(['working', 'rested', 'working'])
})

test('closing the tab fails the run once', async () => {
  await running()
  await openProject('one')
  await say(READY)
  await click(/^關閉/)
  await click('停止並關閉')
  await round()
  expect(reports()).toEqual(['working', 'failed: stopped'])
  expect(sent('chat_close')).toHaveLength(1)
  expect(sent('dispatch_claim').at(-1)).toEqual({ held: [] })
})

test('a chat that cannot be opened fails the run once', async () => {
  const add = queue()
  answers.chat_open = () => {
    throw { code: 'not_installed', detail: 'codex is not installed' }
  }
  add(claimed())
  render(<App />)
  await round()
  await round()
  expect(reports().filter((said) => said !== 'working')).toEqual(['failed: not_installed'])
})

test('a run in a project that was added outside of the window loads the list and starts', async () => {
  const { projects } = answers
  const added = { id: 9, name: 'nine', path: 'C:\\nine', exists: true }
  answers.projects = () => [...(projects!({}) as object[]), ...(sent('projects').length > 1 ? [added] : [])]
  await running({ project_id: 9 })
  await round()
  await round()
  expect(sent('chat_open')).toHaveLength(1)
  expect(sent('chat_open')[0]).toMatchObject({ projectId: 9 })
  expect(new Set(reports())).toEqual(new Set(['working']))
})

test.each([
  ['without its folder', 3],
  ['that is not in the list', 9],
])('a run in a project %s fails once', async (_, project_id) => {
  await running({ project_id })
  await round()
  await round()
  expect(reports()).toEqual(['failed: no_folder'])
  expect(sent('chat_open')).toEqual([])
})

test('a run whose project leaves the list fails, so that its agent is free', async () => {
  await running()
  answers.projects = () => [{ id: 2, name: 'two', path: 'C:\\two', exists: true }]
  fireEvent.focus(window)
  await round()
  expect(reports()).toEqual(['working', 'failed: stopped'])
})

test('a run that belongs to somebody else stops, says why, and is not reported again', async () => {
  await running()
  await openProject('one')
  answers.dispatch_report = () => null
  await round()
  const before = reports().length
  expect(sent('chat_close')).toEqual([{ id: 1 }])
  await round()
  expect((await screen.findByRole('alert')).textContent).toContain('不再執行這筆派工')
  expect(reports()).toHaveLength(before)
  expect(sent('dispatch_claim').at(-1)).toEqual({ held: [] })
})

test('a new attempt ends the tool of the one before, and starts its own chat', async () => {
  const add = await running()
  add(claimed({ attempts: 2 }))
  await round()
  const order = calls.map(([command]) => command).filter((c) => /^chat_(open|close)$/.test(c))
  expect(order).toEqual(['chat_open', 'chat_close', 'chat_open'])
  await round()
  expect(sent('dispatch_report').at(-1)).toMatchObject({ attempt: 2 })
  expect(sent('dispatch_claim').at(-1)).toEqual({ held: [40] })
  expect(messages()).toHaveLength(2)
})

test('claims that fail again and again are shown', async () => {
  queue()
  answers.dispatch_claim = () => {
    throw new Error('database is locked')
  }
  render(<App />)
  await round()
  expect(screen.queryByRole('alert')).toBeNull()
  await round()
  expect(screen.getByRole('alert').textContent).toContain('database is locked')
})

test('a report that fails is tried again in the next round', async () => {
  await running()
  const { dispatch_report } = answers
  answers.dispatch_report = () => {
    throw new Error('database is locked')
  }
  await say(READY, { type: 'idle', error: null })
  await settle()
  expect(reports()).toEqual(['working', 'rested'])
  expect(sent('chat_interrupt')).toEqual([])
  answers.dispatch_report = dispatch_report!
  await round()
  expect(reports()).toEqual(['working', 'rested', 'rested'])
  expect(sent('dispatch_claim').at(-1)).toEqual({ held: [40] })
})

test('the reports of a run go out one after the other, and the last state wins', async () => {
  queue(claimed())
  const { dispatch_report } = answers
  const answer: (() => void)[] = []
  answers.dispatch_report = (args) => new Promise((resolve) => answer.push(() => resolve(dispatch_report!(args))))
  render(<App />)
  await settle()
  await say(READY, QUESTION)
  await say({ type: 'answered', id: 'q' }, { type: 'idle', error: null })
  await round()
  expect(reports()).toEqual(['working'])
  await act(async () => answer[0]!())
  await settle()
  expect(reports()).toEqual(['working', 'rested'])
})

test('a problem beside the turn leaves the run as it is', async () => {
  await running()
  await say(READY, { type: 'problem', error: 'not allowed' })
  await round()
  await say({ type: 'idle', error: null }, { type: 'problem', error: 'not allowed' })
  await round()
  expect([...new Set(reports())]).toEqual(['working', 'rested'])
  expect(sent('chat_interrupt')).toEqual([])
  expect(sent('dispatch_claim').at(-1)).toEqual({ held: [40] })
})

test('a run whose turn fails is reported once, and its tool ends if a helper goes on', async () => {
  await running()
  await say(READY, HELPER, { type: 'idle', error: 'limit reached' })
  await round()
  await round()
  expect(reports()).toEqual(['working', 'failed: limit reached'])
  expect(sent('chat_close')).toEqual([{ id: 1 }])
})

test('a chat whose turn has failed stays open if nothing works there', async () => {
  await running()
  await say(READY, { type: 'idle', error: 'limit reached' })
  await round()
  expect(reports()).toEqual(['working', 'failed: limit reached'])
  expect(sent('chat_close')).toEqual([])
})

/** The task tab beside the chat of its run. */
const openRunning = async (more: object = {}) => {
  answers.project_tasks = () => [taskWith(claimed())]
  await running(more)
  await openProject('one')
  await click(/^任務/)
  await userEvent.click(listedRow())
}

test('stopping ends the tool and fails the run, also after two clicks', async () => {
  await openRunning()
  await userEvent.dblClick(dispatchPart().getByRole('button', { name: '停止' }))
  await round()
  expect(sent('chat_close')).toEqual([{ id: 1 }])
  expect(reports()).toEqual(['working', 'failed: stopped'])
  expect(dispatchPart().queryByRole('button', { name: '停止' })).toBeNull()
  // The chat is still there, says why, and can be opened again.
  await userEvent.click(screen.getByRole('tab', { name: /Take over task #7/ }))
  expect(screen.queryByRole('group', { name: '接手任務的指示還沒送出' })).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('派工已停止')
  // Nobody has to sign in again for that.
  expect(screen.queryByText(/還沒登入/)).toBeNull()
  expect(screen.getByRole('button', { name: '重新連線' })).toBeTruthy()
})

test('stopping a run that waits ends its tool, too', async () => {
  await openRunning()
  await say(READY, { type: 'idle', error: null })
  await userEvent.click(dispatchPart().getByRole('button', { name: '停止' }))
  await round()
  expect(sent('chat_close')).toEqual([{ id: 1 }])
  expect(reports()).toEqual(['working', 'rested', 'failed: stopped'])
})

test('stopping the turn in the chat fails the run, too', async () => {
  await running()
  await openProject('one')
  await say(READY)
  await click('停止')
  await round()
  // An interrupt alone may not reach the tool.
  expect(sent('chat_close')).toEqual([{ id: 1 }])
  expect(reports()).toEqual(['working', 'failed: stopped'])
})

test('the chat of a run can be brought to the front', async () => {
  await openRunning()
  const log = () => screen.queryByRole('log')
  expect(log()).toBeNull()
  await userEvent.click(dispatchPart().getByRole('button', { name: '開啟對話' }))
  expect(log()).toBeTruthy()
  expect(sent('chat_open')).toHaveLength(1)
})

test('a run of another window or of a later attempt cannot be stopped here', async () => {
  await openRunning({ attempts: 2 })
  expect(dispatchPart().queryByRole('button', { name: '停止' })).toBeNull()
})

test('an attempt that waits for the old tool can be stopped, but has no chat to open', async () => {
  const add = queue(claimed())
  let current = taskWith(claimed())
  answers.project_tasks = () => [{ ...current }]
  answers.chat_close = () => new Promise(() => {})
  render(<App />)
  await settle()
  await openProject('one')
  await click(/^任務/)
  await userEvent.click(listedRow())
  expect(dispatchPart().getByRole('button', { name: '開啟對話' })).toBeTruthy()
  current = taskWith(claimed({ attempts: 2 }))
  add(claimed({ attempts: 2 }))
  await round()
  fireEvent.focus(window)
  await settle()
  expect(dispatchPart().getByRole('button', { name: '停止' })).toBeTruthy()
  expect(dispatchPart().queryByRole('button', { name: '開啟對話' })).toBeNull()
})

const TAKEN = '已有人在處理這項任務，所以不會啟動。'

test.each(['pending', 'queued'])('a %s dispatch of a task that somebody works on says so', (status) => {
  for (const task of ['in_progress', 'waiting']) {
    const view = showDispatch(taskWith(dispatched({ status }), { status: task }))
    expect(screen.getByText(TAKEN)).toBeTruthy()
    view.unmount()
  }
  showDispatch(taskWith(dispatched({ status }), { status: 'in_progress' }), { language: 'en' })
  expect(screen.getByText('Somebody already works on this task, so it does not start.')).toBeTruthy()
})

test.each([
  ['a task that is to do', dispatched(), 'todo'],
  ['a review', review(), 'in_progress'],
  ['a dispatch that runs', dispatched({ status: 'running' }), 'in_progress'],
])('nobody is said to be in the way of %s', (_, latest, status) => {
  showDispatch(taskWith(latest, { status }))
  expect(screen.queryByText(TAKEN)).toBeNull()
})

const REVIEW_WAITS = '任務目前不是「完成」，驗收會等任務再次完成才開始。'

test.each(['pending', 'queued'])('a %s review of a task that is no longer done says what it waits for', (status) => {
  for (const task of ['todo', 'in_progress', 'waiting']) {
    const view = showDispatch(taskWith(review({ status }), { status: task }))
    expect(screen.getByText(REVIEW_WAITS)).toBeTruthy()
    view.unmount()
  }
  showDispatch(taskWith(review({ status }), { status: 'in_progress' }), { language: 'en' })
  expect(screen.getByText('The task is not done, so the review waits until it is done again.')).toBeTruthy()
})

test.each([
  ['a queued review of a done task', review(), 'done'],
  ['a running review', review({ status: 'running' }), 'in_progress'],
  ['queued work', dispatched(), 'in_progress'],
])('%s does not wait for the task to be done again', (_, latest, status) => {
  showDispatch(taskWith(latest, { status }))
  expect(screen.queryByText(REVIEW_WAITS)).toBeNull()
})

test.each([
  ['work that another agent has begun', dispatched({ status: 'failed' }), 'in_progress', 'antigravity', ['取消']],
  ['work that waits with another agent', dispatched({ status: 'interrupted' }), 'waiting', 'antigravity', ['取消']],
  ['work that its own agent has begun', dispatched({ status: 'failed' }), 'in_progress', 'codex', ['重試', '取消']],
  ['work that nobody has', dispatched({ status: 'failed' }), 'in_progress', null, ['重試', '取消']],
  ['a task that is to do', dispatched({ status: 'failed' }), 'todo', 'antigravity', ['重試', '取消']],
  ['a review', review({ status: 'failed' }), 'in_progress', 'antigravity', ['重試', '取消']],
])('only work that no other agent has can be tried again: %s', (_, latest, status, assignee, expected) => {
  showDispatch(taskWith(latest, { status, assignee }))
  expect(buttons()).toEqual(expected)
})

/** What a screen reader says of the part that has the focus. */
const focusSays = () => {
  const part = document.activeElement!
  const status = document.getElementById(part.getAttribute('aria-describedby') ?? '')
  return `${part.getAttribute('aria-label')}: ${status?.textContent}`
}

test('when the button that was used is gone, the focus moves to the dispatch and its new status', async () => {
  const change = await openDispatched(dispatched({ status: 'failed' }))
  answers.dispatch_retry = () => {
    change(taskWith(dispatched()))
    return dispatched()
  }
  dispatchPart().getByRole('button', { name: '重試' }).focus()
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(dispatchPart().queryByRole('button', { name: '重試' })).toBeNull())
  expect(focusSays()).toBe('派工: 排隊中')
})

test('the focus waits for the new status when a stopped run loses its button before', async () => {
  let current = taskWith(claimed())
  await openRunning()
  let load = () => {}
  answers.project_tasks = () => new Promise((resolve) => (load = () => resolve([current])))
  current = taskWith(claimed({ status: 'failed', reason: 'stopped' }))
  dispatchPart().getByRole('button', { name: '停止' }).focus()
  await userEvent.keyboard('{Enter}')
  await settle()
  expect(dispatchPart().queryByRole('button', { name: '停止' })).toBeNull()
  expect(document.activeElement).toBe(document.body)
  await act(async () => load())
  await settle()
  expect(focusSays()).toBe('派工: 失敗')
})

test('the focus stays where the user has moved it after an act', async () => {
  const change = await openDispatched(dispatched({ status: 'pending' }))
  let allow = () => {}
  answers.dispatch_allow = () =>
    new Promise((resolve) => {
      allow = () => {
        change(taskWith(dispatched()))
        resolve(dispatched())
      }
    })
  const use = () => userEvent.click(dispatchPart().getByRole('button', { name: '允許' }))
  await use()
  listedRow().focus()
  await act(async () => allow())
  await waitFor(() => expect(dispatchPart().queryByRole('button', { name: '允許' })).toBeNull())
  expect(document.activeElement).toBe(listedRow())

  // Also when it is nowhere, because the user has clicked on the page.
  change(taskWith(dispatched({ status: 'pending' })))
  fireEvent.focus(window)
  await waitFor(() => expect(dispatchPart().getByRole('button', { name: '允許' })).toBeTruthy())
  await use()
  await userEvent.click(document.body)
  await act(async () => allow())
  await waitFor(() => expect(dispatchPart().queryByRole('button', { name: '允許' })).toBeNull())
  expect(document.activeElement).toBe(document.body)

  // And on macOS, where a click does not give the focus to a button.
  change(taskWith(dispatched({ status: 'pending' })))
  fireEvent.focus(window)
  await waitFor(() => expect(dispatchPart().getByRole('button', { name: '允許' })).toBeTruthy())
  listedRow().focus()
  fireEvent.click(dispatchPart().getByRole('button', { name: '允許' }))
  await act(async () => allow())
  await waitFor(() => expect(dispatchPart().queryByRole('button', { name: '允許' })).toBeNull())
  expect(document.activeElement).toBe(listedRow())
})

test('a button that is still there after an act keeps the focus', async () => {
  await openDispatched(dispatched({ status: 'failed' }))
  answers.dispatch_retry = () => {
    throw new Error('task 7 is already dispatched')
  }
  const retry = dispatchPart().getByRole('button', { name: '重試' })
  await userEvent.click(retry)
  await screen.findByRole('alert')
  await settle()
  expect(document.activeElement).toBe(retry)
})

/** The two ways in which a chat can fail to get the instruction that it was started with. */
const lost = {
  'cannot be opened': () => {
    const opened = answers.chat_open!
    answers.chat_open = () => {
      answers.chat_open = opened
      throw { code: 'not_installed', detail: 'codex is not installed' }
    }
  },
  'ends before the instruction arrives': () => {},
}
const loseIt = async (how: keyof typeof lost) => {
  if (how === 'ends before the instruction arrives') await say({ type: 'closed', error: 'exit code 1' })
  await settle()
}
const offered = () => screen.queryByRole('button', { name: '送出接手指示' })

test.each(Object.keys(lost) as (keyof typeof lost)[])(
  'the chat of a run that %s never offers to send its instruction',
  async (how) => {
    const add = queue()
    lost[how]()
    add(claimed())
    render(<App />)
    await round()
    await openProject('one')
    await userEvent.click(screen.getByRole('tab', { name: /Codex|Take over/ }))
    await loseIt(how)
    expect(offered()).toBeNull()
    await click('重新連線')
    await settle()
    expect(offered()).toBeNull()
  },
)

test.each(Object.keys(lost) as (keyof typeof lost)[])(
  'the chat of a manual handover that %s still offers to send the instruction',
  async (how) => {
    answers.project_tasks = () => [taskWith(null)]
    lost[how]()
    render(<App />)
    await openProject('one')
    await click(/^任務/)
    await click(/Fix it/)
    await userEvent.click(handOverButton())
    await loseIt(how)
    expect(offered()).toBeTruthy()
    await click('重新連線')
    await settle()
    expect(offered()).toBeTruthy()
  },
)

/** Answers as a Tandra that came with an installer. */
const installed = (ready: string | null = null) => {
  const status = { version: '0.1.0', supported: true, ready }
  answers.update_status = () => ({ ...status, ready: null })
  answers.update_check = () => status
}
const callsOf = (command: string) => calls.filter(([c]) => c === command).map(([, args]) => args)

test('looks for an update at the start and every six hours', async () => {
  installed()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    render(<App />)
    await waitFor(() => expect(callsOf('update_check')).toHaveLength(1))
    expect(callsOf('update_auto')).toEqual([{ on: true }])
    await act(async () => {
      vi.advanceTimersByTime(6 * 60 * 60 * 1000 - 1)
    })
    expect(callsOf('update_check')).toHaveLength(1)
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(callsOf('update_check')).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})

test('without automatic updates it does not look by itself', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ autoUpdate: false }))
  installed()
  render(<App />)
  await click('設定')
  await screen.findByRole('button', { name: '立即檢查' })
  await settle()
  expect(callsOf('update_auto')).toEqual([{ on: false }])
  expect(callsOf('update_check')).toEqual([])
})

test('automatic updates can be turned off', async () => {
  installed()
  render(<App />)
  await click('設定')
  await userEvent.click(await screen.findByLabelText('自動更新'))
  await waitFor(() => expect(callsOf('update_auto')).toEqual([{ on: true }, { on: false }]))
  expect(JSON.parse(localStorage.getItem('tandra.settings')!).autoUpdate).toBe(false)
})

test('a downloaded update can be installed at once', async () => {
  installed('0.2.0')
  answers.update_restart = () => {
    throw { code: 'update', detail: 'disk full' }
  }
  render(<App />)
  const button = await within(screen.getByRole('navigation')).findByRole('button', {
    name: '重新啟動並更新',
  })
  expect(button.title).toContain('0.2.0')
  await userEvent.click(button)
  expect(callsOf('update_restart')).toHaveLength(1)
  expect((await screen.findByRole('alert')).textContent).toBe('無法更新：disk full')
})

test('there is no button to update without an update', async () => {
  installed()
  render(<App />)
  await waitFor(() => expect(callsOf('update_check')).toHaveLength(1))
  await settle()
  expect(screen.queryByRole('button', { name: '重新啟動並更新' })).toBeNull()
})

test('only a check that the user asked for shows its error', async () => {
  installed()
  answers.update_check = () => {
    throw { code: 'update', detail: 'offline' }
  }
  render(<App />)
  await waitFor(() => expect(callsOf('update_check')).toHaveLength(1))
  await settle()
  await click('設定')
  expect(screen.queryByRole('alert')).toBeNull()
  await click('立即檢查')
  expect((await screen.findByRole('alert')).textContent).toBe('無法更新：offline')
  // Turning automatic updates off stops only the first of them.
  expect(callsOf('update_check')).toEqual([{ asked: false }, { asked: true }])
  installed()
  await click('立即檢查')
  expect(await screen.findByText('已是最新版')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a build from source says that it does not update itself', async () => {
  render(<App />)
  await click('設定')
  expect(await screen.findByText('這是從原始碼編譯的版本，不會自動更新。')).toBeTruthy()
  expect(screen.getByText('0.1.0')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '立即檢查' })).toBeNull()
  expect(screen.queryByLabelText('自動更新')).toBeNull()
  expect(callsOf('update_check')).toEqual([])
})

test('takes over settings that another window has changed', async () => {
  installed()
  render(<App />)
  await waitFor(() => expect(callsOf('update_auto')).toEqual([{ on: true }]))
  localStorage.setItem('tandra.settings', JSON.stringify({ autoUpdate: false }))
  // The event of the storage may not reach other processes on every system.
  act(() => void window.dispatchEvent(new Event('focus')))
  await waitFor(() => expect(callsOf('update_auto')).toEqual([{ on: true }, { on: false }]))
  localStorage.setItem('tandra.settings', JSON.stringify({ autoUpdate: true }))
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'tandra.settings' })))
  await waitFor(() => expect(callsOf('update_auto')).toHaveLength(3))
})

test('changing a setting keeps what another window has changed', async () => {
  installed()
  render(<App />)
  await click('設定')
  await screen.findByLabelText('自動更新')
  localStorage.setItem('tandra.settings', JSON.stringify({ autoUpdate: false }))
  await userEvent.click(screen.getByLabelText('動畫'))
  const saved = JSON.parse(localStorage.getItem('tandra.settings')!)
  expect(saved).toMatchObject({ autoUpdate: false, motion: false })
})
