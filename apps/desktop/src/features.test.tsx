import { EditorView } from '@codemirror/view'
import { mockIPC } from '@tauri-apps/api/mocks'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'

type Args = Record<string, unknown>
let calls: [string, Args][]
let answers: Record<string, (args: Args) => unknown>
/** What has reached the backend with this command. */
const sent = (command: string) => calls.filter(([c]) => c === command).map(([, args]) => args)

const entry = (path: string) => ({ name: path.split('/').at(-1), path, is_dir: false })
const PROJECTS = [
  { id: 1, name: 'one', path: 'C:\\work\\one', exists: true, auto_dispatch: false },
  { id: 2, name: 'two', path: 'C:\\work\\two', exists: true, auto_dispatch: false },
]
const TASK = {
  id: 7,
  project_id: 1,
  title: 'Login page',
  description: 'Old words',
  status: 'todo',
  assignee: 'codex',
  updated_at: new Date().toISOString(),
  latest_handoff: null,
  latest_dispatch: null,
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW'])
  calls = []
  const nothing = () => null
  const none = () => []
  answers = {
    projects: () => PROJECTS,
    project_dir: () => [entry('notes.txt')],
    project_file: () => ({ kind: 'text', text: 'hello\n', truncated: false, editable: true }),
    project_files: () => ['src/main.rs', 'src/lib.rs', 'README.md'],
    project_changes: none,
    openers: () => ['vscode', 'cursor'],
    account: () => 'signed_in',
    terminal_open: () => 1,
    chat_open: () => 1,
    subscription_usage: none,
    work: none,
    tokens: () => ({ spent: [], unread: 0 }),
    update_status: () => ({ version: '0.1.0', supported: false, ready: null }),
    picture: () => ({ kind: 'image', data_url: 'data:image/png;base64,AA' }),
  }
  for (const c of ['open_tasks', 'project_tasks', 'project_conversations', 'recent_activity', 'agents', 'dispatch_links']) {
    answers[c] = none
  }
  for (const c of ['send', 'prepare', 'set', 'answer', 'interrupt', 'close']) answers[`chat_${c}`] = nothing
  for (const c of ['resize', 'write', 'close']) answers[`terminal_${c}`] = nothing
  for (const c of ['notify', 'update_auto', 'project_pulls', 'dispatch_claim', 'save_file', 'open_outside', 'project_open_in']) {
    answers[c] = nothing
  }
  answers['plugin:clipboard-manager|write_text'] = nothing
  mockIPC((command, args) => {
    calls.push([command, args as Args])
    const answer = answers[command]
    if (!answer) throw new Error(`unexpected ${command}`)
    return answer(args as Args)
  })
})

const button = (name: string | RegExp) => screen.findByRole('button', { name })
const click = async (name: string | RegExp) => userEvent.click(await button(name))
const choose = async (name: string | RegExp) => userEvent.click(await screen.findByRole('menuitem', { name }))
const rightClick = (target: HTMLElement) => userEvent.pointer({ keys: '[MouseRight]', target })
const sidebar = () => within(screen.getByRole('navigation', { name: '專案' }))
const openProject = async (name: string) =>
  userEvent.click(await sidebar().findByRole('button', { name: new RegExp(`^${name}`) }))

const say = (...events: unknown[]) => {
  const { events: channel } = sent('chat_open').at(-1) as { events: { onmessage: (events: unknown[]) => void } }
  act(() => channel.onmessage(events))
}
const READY = { type: 'ready', conversation: 'id-1', model: 'big' }
const composer = () => screen.findByRole('textbox', { name: '訊息' }) as Promise<HTMLTextAreaElement>
const newChat = async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  say(READY)
}
const texts = () => sent('chat_send').map(({ text }) => text)
const IDLE = { type: 'idle', error: null }

test('an @ offers the files of the project', async () => {
  await newChat()
  await userEvent.type(await composer(), 'look at @main')
  expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['main.rssrc/'])
  await userEvent.keyboard('{Enter}')
  expect((await composer()).value).toBe('look at @src/main.rs ')
  expect(texts()).toEqual([])
  await userEvent.keyboard('now{Enter}')
  expect(texts()).toEqual(['look at @src/main.rs now'])
})

test('Escape closes the list of files, and Enter sends then', async () => {
  await newChat()
  await userEvent.type(await composer(), 'ask @main')
  await screen.findByRole('listbox')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.keyboard('{Enter}')
  expect(texts()).toEqual(['ask @main'])
})

test('attached files go with the message, and are shown in it', async () => {
  answers['plugin:dialog|open'] = () => ['D:\\shots\\bug.png', 'D:\\clip.mp4']
  await newChat()
  await click('附加檔案')
  const files = await screen.findByRole('list', { name: '附加的檔案' })
  expect(files.textContent).toBe('bug.pngclip.mp4')
  await waitFor(() => expect(files.querySelector('img')).toBeTruthy())
  await click('移除 clip.mp4')
  await userEvent.type(await composer(), 'fix this{Enter}')
  expect(texts()).toEqual(['fix this\n\nAttached files:\n- D:\\shots\\bug.png'])
  const log = within(screen.getByRole('log'))
  expect(log.getByText('fix this')).toBeTruthy()
  expect(log.queryByText(/Attached files/)).toBeNull()
  await userEvent.click(log.getByRole('button', { name: 'bug.png' }))
  expect(sent('open_outside')).toEqual([{ path: 'D:\\shots\\bug.png' }])
})

test('messages wait in a queue while the agent works, and one can go first', async () => {
  await newChat()
  await userEvent.type(await composer(), 'first{Enter}')
  say({ type: 'working' })
  await userEvent.type(await composer(), 'second{Enter}')
  await userEvent.type(await composer(), 'third{Enter}')
  expect(texts()).toEqual(['first'])
  const queue = await screen.findByRole('region', { name: '排隊中的訊息' })
  const row = within(queue).getByText('third').closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: '立即插入' }))
  expect(sent('chat_interrupt')).toHaveLength(1)
  say(IDLE)
  await waitFor(() => expect(texts()).toEqual(['first', 'third']))
  say(IDLE)
  await waitFor(() => expect(texts()).toEqual(['first', 'third', 'second']))
  expect(screen.queryByRole('region', { name: '排隊中的訊息' })).toBeNull()
})

test('after a stop the queue waits for the user', async () => {
  await newChat()
  await userEvent.type(await composer(), 'first{Enter}')
  say({ type: 'working' })
  await userEvent.type(await composer(), 'second{Enter}')
  await click('停止')
  say(IDLE)
  expect(texts()).toEqual(['first'])
  await click('送出下一則')
  expect(texts()).toEqual(['first', 'second'])
})

const step = (id: string, state = 'done') => ({ type: 'tool', id, title: `run ${id}`, detail: null, output: null, state })

test('steps in a row are folded together', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say(step('a'), step('b', 'failed'), step('c', 'running'))
  const group = await button(/3 個步驟/)
  expect(group.textContent).toContain('1 個失敗')
  expect(group.textContent).toContain('run c')
  expect(screen.queryByText('run a')).toBeNull()
  await userEvent.click(group)
  expect(await screen.findByText('run a')).toBeTruthy()
})

test('a chat at its end stays there, unless the user scrolls up', async () => {
  await newChat()
  const log = screen.getByRole('log')
  let height = 1000
  Object.defineProperty(log, 'scrollHeight', { get: () => height })
  Object.defineProperty(log, 'clientHeight', { get: () => 100 })
  const scroll = (top: number) => {
    log.scrollTop = top
    fireEvent.scroll(log)
  }
  scroll(900)
  // The text gets shorter and longer again, as when it is drawn anew.
  height = 2000
  scroll(600)
  expect(log.scrollTop).toBe(2000)
  expect(screen.queryByRole('button', { name: '跳到最新' })).toBeNull()
  fireEvent.wheel(log, { deltaY: -100 })
  scroll(1500)
  expect(log.scrollTop).toBe(1500)
  await click('跳到最新')
  expect(log.scrollTop).toBe(2000)
  expect(screen.queryByRole('button', { name: '跳到最新' })).toBeNull()
})

test('names of files in a chat are links, also outside of the project', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'text', id: 't', role: 'agent', text: 'See `src/main.rs` and D:/out/plan.pdf', append: false })
  await userEvent.click(await screen.findByText('D:/out/plan.pdf'))
  expect(sent('open_outside')).toEqual([{ path: 'D:/out/plan.pdf' }])
  await userEvent.click(screen.getByText('src/main.rs'))
  await waitFor(() => expect(sent('project_file')).toContainEqual({ projectId: 1, path: 'src/main.rs' }))
})

test('a message is copied with one click', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'text', id: 't', role: 'agent', text: '**done**', append: false })
  await screen.findByText('done')
  const [mine, theirs] = await screen.findAllByRole('button', { name: '複製訊息' })
  await userEvent.click(mine!)
  await userEvent.click(theirs!)
  expect(sent('plugin:clipboard-manager|write_text').map(({ text }) => text)).toEqual(['go', '**done**'])
})

test('a chat that is over tells the user who is elsewhere', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await openProject('two')
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  say(IDLE)
  await waitFor(() => expect(sent('notify')).toEqual([{ title: 'Codex 已完成', body: 'go\none' }]))
  await userEvent.click(await sidebar().findByRole('button', { name: /^通知 ?1$/ }))
  await userEvent.click(await button(/Codex 已完成/))
  expect((await composer()).closest('[hidden]')).toBeNull()
  expect(sidebar().getByRole('button', { name: '通知' })).toBeTruthy()
})

test('what the user has stopped or sees is no news', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await click('停止')
  await openProject('two')
  say(IDLE)
  await new Promise((r) => setTimeout(r, 30))
  expect(sent('notify')).toEqual([])
  expect(sidebar().getByRole('button', { name: '通知' })).toBeTruthy()
})

test('the sidebar opens under the mouse and closes again', async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^one/ })
  const nav = screen.getByRole('navigation', { name: '專案' })
  expect(nav.className).toContain('rail')
  fireEvent.pointerEnter(nav)
  await waitFor(() => expect(nav.className).toContain('above'))
  fireEvent.pointerLeave(nav)
  await waitFor(() => expect(nav.className).toContain('rail'))
  await userEvent.click(sidebar().getByRole('button', { name: '固定展開側欄' }))
  fireEvent.pointerLeave(nav)
  expect(nav.className).not.toContain('rail')
})

test('a project is renamed and removed from its menu', async () => {
  answers.rename_project = answers.remove_project = () => null
  render(<App />)
  await rightClick(await sidebar().findByRole('button', { name: /^one/ }))
  await choose('重新命名…')
  const name = await screen.findByLabelText(/名稱/)
  await userEvent.clear(name)
  await userEvent.type(name, 'shop{Enter}')
  expect(sent('rename_project')).toEqual([{ projectId: 1, name: 'shop' }])
  answers.projects = () => [{ ...PROJECTS[0], name: 'shop' }, PROJECTS[1]]
  await rightClick(await sidebar().findByRole('button', { name: /^shop/ }))
  await choose('從 Tandra 移除…')
  expect(await screen.findByText(/資料夾和裡面的檔案都會保留/)).toBeTruthy()
  answers.projects = () => [PROJECTS[1]]
  await click('移除')
  expect(sent('remove_project')).toEqual([{ projectId: 1 }])
  await waitFor(() => expect(sidebar().queryByRole('button', { name: /^shop/ })).toBeNull())
})

test('a project that is still in use says so', async () => {
  answers.remove_project = () => {
    throw { code: 'in_use', detail: '' }
  }
  render(<App />)
  await rightClick(await sidebar().findByRole('button', { name: /^one/ }))
  await choose('從 Tandra 移除…')
  await click('移除')
  expect((await screen.findByRole('alert')).textContent).toContain('還有派工在使用它')
  expect(sidebar().getByRole('button', { name: /^one/ })).toBeTruthy()
})

test('a task is edited and deleted by hand', async () => {
  answers.project_tasks = () => [TASK]
  answers.update_task = answers.delete_task = () => null
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  const row = () => within(document.querySelector<HTMLElement>('.browse')!).findByRole('button', { name: /Login page/ })
  await userEvent.click(await row())
  await rightClick(await row())
  await choose('編輯…')
  await userEvent.selectOptions(await screen.findByLabelText('狀態'), 'waiting')
  await click('儲存')
  // Nothing else, because an agent may have changed the rest.
  expect(sent('update_task')).toEqual([{ projectId: 1, taskId: 7, status: 'waiting' }])
  await rightClick(await row())
  await choose('刪除…')
  answers.project_tasks = () => []
  await click('刪除')
  expect(sent('delete_task')).toEqual([{ projectId: 1, taskId: 7 }])
  await waitFor(() => expect(screen.queryByRole('tab', { name: /Login page/ })).toBeNull())
})

const editor = async () =>
  EditorView.findFromDOM((await screen.findByRole('textbox', { name: 'notes.txt 的內容' })).closest('.cm-editor')!)!
const write = (view: EditorView, text: string) =>
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }))
const openNotes = async () => {
  render(<App />)
  await openProject('one')
  await click('notes.txt')
  return editor()
}

test('a file is edited and saved, with its own line ends', async () => {
  let text = 'a\r\nb\r\n'
  answers.project_file = () => ({ kind: 'text', text, truncated: false, editable: true })
  answers.save_file = (args) => {
    text = args.text as string
    return null
  }
  const view = await openNotes()
  expect(view.state.doc.toString()).toBe('a\nb\n')
  write(view, 'a\nc\n')
  expect((await screen.findByRole('tab', { name: /notes/ })).textContent).toContain('尚未儲存')
  await click('儲存')
  expect(sent('save_file')).toEqual([{ projectId: 1, path: 'notes.txt', text: 'a\r\nc\r\n', before: 'a\r\nb\r\n' }])
  await waitFor(() => expect(screen.queryByRole('button', { name: '儲存' })).toBeNull())
  expect((await editor()).state.doc.toString()).toBe('a\nc\n')
})

test('a file that has changed on the disk is not overwritten unasked', async () => {
  const view = await openNotes()
  write(view, 'mine\n')
  answers.project_file = () => ({ kind: 'text', text: 'theirs\n', truncated: false, editable: true })
  window.dispatchEvent(new Event('focus'))
  expect((await screen.findByRole('alert')).textContent).toContain('被其他程式修改')
  expect(((await button('儲存')) as HTMLButtonElement).disabled).toBe(true)
  await click('用我的內容覆寫')
  expect(sent('save_file')).toMatchObject([{ text: 'mine\n', before: 'theirs\n' }])
})

test('closing a file asks before changes are lost', async () => {
  const view = await openNotes()
  write(view, 'mine\n')
  await click('關閉 notes.txt')
  await click('取消')
  expect(screen.getByRole('tab', { name: /notes/ })).toBeTruthy()
  await click('關閉 notes.txt')
  await click('不儲存')
  await waitFor(() => expect(screen.queryByRole('tab', { name: /notes/ })).toBeNull())
  expect(sent('save_file')).toEqual([])
})

test('changes that were not saved are there after a restart', async () => {
  write(await openNotes(), 'mine\n')
  window.dispatchEvent(new Event('pagehide'))
  document.body.innerHTML = ''
  render(<App />)
  await openProject('one')
  expect((await editor()).state.doc.toString()).toBe('mine\n')
})

test('a changed picture is shown before and after', async () => {
  const change = { path: 'logo.png', old_path: null, kind: 'modified' }
  answers.project_changes = () => [{ path: '', branch: 'main', changes: [change] }]
  answers.project_old_picture = () => ({ kind: 'image', data_url: 'data:image/png;base64,OLD' })
  answers.project_file = () => ({ kind: 'image', data_url: 'data:image/png;base64,NEW' })
  render(<App />)
  await openProject('one')
  await click(/^變更/)
  await click(/logo\.png/)
  const sources = (await screen.findAllByRole('img', { name: 'logo.png' })).map((i) => i.getAttribute('src'))
  expect(sources).toEqual(['data:image/png;base64,OLD', 'data:image/png;base64,NEW'])
  expect(sent('project_diff')).toEqual([])
})

test('repositories below the project are listed one by one', async () => {
  const changed = (path: string) => [{ path, old_path: null, kind: 'modified' }]
  answers.project_changes = () => [
    { path: 'api', branch: 'main', changes: changed('api/a.rs') },
    { path: 'web', branch: 'dev', changes: changed('web/a.rs') },
  ]
  answers.project_diff = () => ({ text: '@@ -1 +1 @@\n-x\n+y\n', truncated: false })
  render(<App />)
  await openProject('one')
  await click(/^變更 ?2/)
  const web = within(await screen.findByRole('region', { name: 'web 的變更' }))
  await userEvent.click(web.getByRole('button', { name: /a\.rs/ }))
  await waitFor(() => expect(sent('project_diff')).toEqual([{ projectId: 1, repo: 'web', path: 'web/a.rs', oldPath: null }]))
})

test('a new project is made, and the agent starts to plan it', async () => {
  const made = { id: 3, name: 'shop', path: 'C:\\work\\shop', exists: true, auto_dispatch: false }
  answers.create_project = () => {
    answers.projects = () => [...PROJECTS, made]
    return made
  }
  render(<App />)
  await sidebar().findByRole('button', { name: /^one/ })
  await click('新增專案')
  await choose('建立全新專案…')
  await userEvent.type(await screen.findByLabelText('名稱'), 'shop')
  await userEvent.type(screen.getByLabelText(/想做什麼/), 'Sell tea')
  expect(screen.getByText('會建立資料夾 C:\\work\\shop')).toBeTruthy()
  await click('建立')
  expect(sent('create_project')).toEqual([{ parent: 'C:\\work', name: 'shop', purpose: 'Sell tea', git: true }])
  await waitFor(() => expect(texts()).toHaveLength(1))
  expect(sent('chat_open')).toMatchObject([{ projectId: 3, tool: 'claude' }])
  expect(texts()[0]).toContain('Sell tea')
})

test('the terminals are closed at first, and go on while they are', async () => {
  render(<App />)
  await openProject('one')
  const region = within(await screen.findByRole('region', { name: '終端機' }))
  expect(region.getByRole('button', { name: '展開終端機區' }).getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(region.getByRole('button', { name: '終端機' }))
  await waitFor(() => expect(sent('terminal_open')).toHaveLength(1))
  await userEvent.click(region.getByRole('button', { name: '收合終端機區' }))
  expect(region.getByText('1 個執行中')).toBeTruthy()
  expect(sent('terminal_close')).toEqual([])
})

test('a project opens in other programs, and the last one is offered first', async () => {
  render(<App />)
  await openProject('one')
  await click('其他開啟方式')
  await choose('用 Cursor 開啟')
  expect(sent('project_open_in')).toEqual([{ projectId: 1, opener: 'cursor', path: '' }])
  await click('用 Cursor 開啟')
  expect(sent('project_open_in')).toHaveLength(2)
})

test('the settings say which tools are connected, and connect the others', async () => {
  answers.account = ({ program }) => (program === 'codex' ? 'signed_out' : 'signed_in')
  answers.terminal_account = () => 1
  render(<App />)
  await click('設定')
  const dialog = within(await screen.findByRole('dialog', { name: '設定' }))
  const codex = within(dialog.getByRole('group', { name: 'Codex' }))
  await codex.findByText('尚未連接')
  await userEvent.click(codex.getByRole('button', { name: '連接 Codex' }))
  await waitFor(() => expect(sent('terminal_account')).toMatchObject([{ program: 'codex', signIn: true }]))
  const claude = within(dialog.getByRole('group', { name: 'Claude Code' }))
  await userEvent.click(claude.getByRole('button', { name: '管理 Claude Code' }))
  expect(claude.getByRole('button', { name: '登出' })).toBeTruthy()
})

test('the cards of the overview are moved and resized, and stay so', async () => {
  const first = render(<App />)
  const order = () => [...document.querySelectorAll<HTMLElement>('[data-widget]')].map((w) => w.dataset.widget)
  await waitFor(() => expect(order().slice(0, 3)).toEqual(['waiting', 'in_progress', 'todo']))
  const grip = await button('移動「等你處理」')
  grip.focus()
  await userEvent.keyboard('{ArrowRight}')
  expect(order().slice(0, 3)).toEqual(['in_progress', 'waiting', 'todo'])
  await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}')
  first.unmount()
  render(<App />)
  await waitFor(() => expect(order().slice(0, 3)).toEqual(['in_progress', 'waiting', 'todo']))
  expect(document.querySelector<HTMLElement>('[data-widget=waiting]')!.style.gridColumn).toBe('span 5')
  await click('還原版面')
  expect(order().slice(0, 3)).toEqual(['waiting', 'in_progress', 'todo'])
})

test('the usage says at what time it was read', async () => {
  render(<App />)
  const claude = await screen.findByRole('group', { name: 'Claude Code' })
  await waitFor(() => expect(claude.textContent).toMatch(/更新（\d\d:\d\d）/))
})
