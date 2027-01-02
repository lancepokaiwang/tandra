import { EditorView } from '@codemirror/view'
import { mockIPC } from '@tauri-apps/api/mocks'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button } from './test-app'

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
    project_find: ({ path }) => [path],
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
  for (const c of ['notify', 'update_auto', 'project_pulls', 'dispatch_claim', 'save_file', 'open_outside', 'project_open_in', 'audio_output']) {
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
/** The messages of the system. */
const told = () => sent('notify').map(({ title, body }) => ({ title, body }))
const clickNotification = () => {
  const { clicked } = sent('notify').at(-1) as { clicked: { onmessage: (message: null) => void } }
  act(() => clicked.onmessage(null))
}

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
  say({ type: 'text', id: 't', role: 'agent', text: '**All** good', append: false }, IDLE)
  await waitFor(() => expect(told()).toEqual([{ title: 'one · go', body: 'All good' }]))
  // What was said is only for the message of the system.
  await waitFor(() => expect(localStorage.getItem('tandra.notices')).toContain('done'))
  expect(JSON.stringify({ ...localStorage })).not.toContain('All good')
  await userEvent.click(await sidebar().findByRole('button', { name: /^通知 ?1$/ }))
  await userEvent.click(await button(/Codex 已完成/))
  expect((await composer()).closest('[hidden]')).toBeNull()
  expect(sidebar().getByRole('button', { name: '通知' })).toBeTruthy()
})

test('a notification of a failure says so before the words of the agent', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await openProject('two')
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  say({ type: 'text', id: 't', role: 'agent', text: 'I will run the tests.', append: false }, { type: 'idle', error: 'overloaded' })
  await waitFor(() => expect(told()).toEqual([{ title: 'one · go', body: 'Codex 因為錯誤而停止\nI will run the tests.' }]))
})

test('a project shows that its chat is over until the user looks, also if no record knows it', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await openProject('two')
  const one = () => sidebar().getByRole('button', { name: /^one/ }).textContent
  expect(one()).toContain('執行中')
  say(IDLE)
  await waitFor(() => expect(one()).toContain('已停下'))
  await openProject('one')
  await waitFor(() => expect(one()).not.toContain('已停下'))
})

test('a notification without words of the agent says what has happened', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await openProject('two')
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  say({ type: 'text', id: 't', role: 'agent', text: '```\ncode\n```', append: false }, IDLE)
  await waitFor(() => expect(told()).toEqual([{ title: 'one · go', body: 'Codex 已完成' }]))
})

test('a click on a notification opens its chat, above whatever is open', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await openProject('two')
  await click('設定')
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  say(IDLE)
  await waitFor(() => expect(told()).toHaveLength(1))
  expect(screen.getByRole('dialog', { name: '設定' })).toBeTruthy()
  focus.mockReturnValue(true)
  clickNotification()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '設定' })).toBeNull())
  expect((await composer()).closest('[hidden]')).toBeNull()
  // The user has seen it now.
  await waitFor(() => expect(sidebar().getByRole('button', { name: '通知' })).toBeTruthy())
})

test('a click on a notification of a project that is gone opens nothing', async () => {
  await newChat()
  await userEvent.type(await composer(), 'go{Enter}')
  say({ type: 'working' })
  await openProject('two')
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  say(IDLE)
  await waitFor(() => expect(told()).toHaveLength(1))
  answers.projects = () => PROJECTS.filter(({ name }) => name !== 'one')
  focus.mockReturnValue(true)
  fireEvent.focus(window)
  await waitFor(() => expect(sidebar().queryByRole('button', { name: /^one/ })).toBeNull())
  clickNotification()
  expect(sidebar().getByRole('button', { name: /^two/ }).getAttribute('aria-current')).toBeTruthy()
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
  await userEvent.click(await screen.findByRole('tab', { name: /^變更 ?2/ }))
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

const suggestions = () => within(screen.getByRole('group', { name: '可能的回覆' }))

test('after a turn the user can pick an answer, and still change it', async () => {
  await newChat()
  expect(screen.queryByRole('group', { name: '可能的回覆' })).toBeNull()
  await userEvent.type(await composer(), 'hi{Enter}')
  say({ type: 'working' }, { type: 'text', id: 'a', role: 'agent', text: 'Done.', append: false }, IDLE)
  say({ type: 'suggested', text: 'run the tests' })
  expect(suggestions().getAllByRole('button')[0]!.textContent).toBe('run the tests')
  await userEvent.click(suggestions().getByRole('button', { name: 'run the tests' }))
  expect((await composer()).value).toBe('run the tests')
  expect(texts()).toEqual(['hi'])
  expect(screen.queryByRole('group', { name: '可能的回覆' })).toBeNull()
})

test('a question gets answers that fit, and an error gets none', async () => {
  await newChat()
  await userEvent.type(await composer(), 'hi{Enter}')
  say({ type: 'working' }, { type: 'text', id: 'a', role: 'agent', text: 'Shall I?', append: false }, IDLE)
  expect(suggestions().getByRole('button', { name: '好，請繼續' })).toBeTruthy()
  say({ type: 'working' }, { type: 'idle', error: 'no' })
  expect(screen.queryByRole('group', { name: '可能的回覆' })).toBeNull()
})

test('the message shows what the user types with', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  answers.input_method = () => 'chinese'
  await newChat()
  await userEvent.click(await composer())
  expect((await screen.findByRole('img', { name: '目前輸入中文' })).textContent).toBe('中')
})

const PARTS = [
  { ...TASK, id: 8, title: 'Whole', assignee: null, parent_id: null, after: [] },
  { ...TASK, id: 9, title: 'First', parent_id: 8, after: [], status: 'done' },
  { ...TASK, id: 10, title: 'Second', parent_id: 8, after: [9] },
  { ...TASK, id: 11, title: 'Third', parent_id: 8, after: [10] },
]

test('the parts of a big task stand below it in their order', async () => {
  answers.project_tasks = () => PARTS.toReversed()
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  const whole = within(await screen.findByRole('region', { name: '#8 Whole' }))
  expect(whole.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    expect.stringContaining('#9 First'),
    expect.stringMatching(/^2#10 Second/),
    expect.stringMatching(/^3#11 Third等 #10 完成/),
  ])
  expect(whole.getByRole('progressbar', { name: '1/3' })).toBeTruthy()
  await userEvent.click(whole.getByRole('button', { name: /Second/ }))
  await userEvent.click(within(await screen.findByRole('region', { name: '先後順序' })).getByRole('button', { name: /Third/ }))
  await click(/屬於 #8 Whole/)
  expect(await screen.findByRole('heading', { name: '#8 Whole' })).toBeTruthy()
})

test('work that waits for permission stands out and is allowed in the list', async () => {
  const dispatch = { id: 40, project_id: 1, task_id: 7, kind: 'work', work_id: null, from: 'claude-code', to: 'codex', status: 'pending', reason: null, attempts: 0, accepted: null, depends_on: [], created_at: TASK.updated_at, updated_at: TASK.updated_at }
  answers.project_tasks = () => [{ ...TASK, latest_dispatch: dispatch }]
  answers.dispatch_allow = () => dispatch
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  const group = within(await screen.findByRole('region', { name: '等你處理' }))
  expect(group.getByRole('button', { name: /Login page/ }).textContent).toContain('等你允許')
  await userEvent.click(group.getByRole('button', { name: '允許 #7' }))
  expect(sent('dispatch_allow')).toEqual([{ projectId: 1, id: 40 }])
})

test('a task leads to its conversation, and that leads back', async () => {
  const conversation = { tool: 'codex', id: 'id-9', title: 'Work', at: TASK.updated_at, resumable: true }
  answers.project_tasks = () => [TASK]
  answers.dispatch_links = () => [
    { dispatch_id: 1, task_id: 7, title: 'Login page', kind: 'work', agent: 'codex', conversation: 'id-9', parent: null },
  ]
  answers.project_conversations = () => [{ tool: 'codex', conversations: [conversation], error: null }]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click('開啟 #7 的對話')
  await composer()
  expect(sent('chat_open').at(-1)).toMatchObject({ resume: 'id-9' })
  await click(/^返回任務/)
  expect(await screen.findByRole('heading', { name: '#7 Login page' })).toBeTruthy()
  expect(await button('開啟 Codex 的對話')).toBeTruthy()
})

test('a chat without a project has a place of its own', async () => {
  const general = { id: 9, name: 'Tandra', path: 'C:\\data\\chats', exists: true, auto_dispatch: false, general: true }
  answers.general_project = () => general
  render(<App />)
  await openProject('one')
  await userEvent.click(sidebar().getByRole('button', { name: '聊天' }))
  expect(await screen.findByRole('heading', { name: '聊天' })).toBeTruthy()
  expect(screen.queryAllByRole('tab', { name: /^變更/ }).filter((one) => !one.closest('[hidden]'))).toEqual([])
  // It is not one of the projects.
  expect(sidebar().queryByRole('button', { name: /^Tandra/ })).toBeNull()
})

test('a schedule is written down and can start at once', async () => {
  localStorage.removeItem('tandra.schedules')
  answers.tool_schedules = () => [{ tool: 'codex', name: 'Hourly check', rule: 'FREQ=HOURLY;INTERVAL=2', active: false }]
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '排程' }))
  expect((await screen.findByText('Hourly check')).closest('li')!.textContent).toContain('每 2 小時已暫停')
  await click('新增排程')
  const dialog = within(await screen.findByRole('dialog', { hidden: true }))
  await userEvent.type(dialog.getByLabelText('標題'), 'Morning')
  await userEvent.type(dialog.getByLabelText('要 AI 做什麼'), 'Look at the news')
  await userEvent.click(dialog.getByRole('button', { name: '儲存', hidden: true }))
  expect((await screen.findByText('Morning')).closest('li')!.textContent).toContain('每天 09:00 · one')
  await click('立即執行')
  await waitFor(() => expect(texts()).toEqual(['Look at the news']))
  expect(sent('chat_open').at(-1)).toMatchObject({ tool: 'claude', projectId: 1 })
  localStorage.removeItem('tandra.schedules')
})

test('each piece of code can be copied, also while the message goes on', async () => {
  await newChat()
  const text = (text: string) => say({ type: 'text', id: 'a', role: 'agent', text, append: true })
  text('One:\n\n```sh\nnpm ci\n```\n')
  await click('複製程式碼')
  text('\nTwo:\n\n```js\nconst a = "<b>"\n\nrun(a)\n```\n')
  const buttons = await screen.findAllByRole('button', { name: '複製程式碼' })
  expect(buttons).toHaveLength(2)
  await userEvent.click(buttons[1]!)
  const copied = sent('plugin:clipboard-manager|write_text').map((args) => args.text)
  expect(copied).toEqual(['npm ci', 'const a = "<b>"\n\nrun(a)'])
})

test('the sounds have a volume, and can be heard at once', async () => {
  const peaks: number[] = []
  let ended = 0
  const frequency = { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }
  const node = () => ({ connect: (to: unknown) => to, disconnect: () => void ended++, start: () => {}, stop: () => {}, frequency, type: '' })
  const gain = { setValueAtTime: () => {}, linearRampToValueAtTime: (to: number) => void peaks.push(to), exponentialRampToValueAtTime: () => {} }
  vi.stubGlobal('AudioContext', class {
    currentTime = 0
    destination = {}
    resume = async () => {}
    createOscillator = node
    createDynamicsCompressor = node
    createGain = () => ({ ...node(), gain })
  })
  // From another version.
  localStorage.setItem('tandra.settings', JSON.stringify({ volume: 'loud', sounds: { waiting: 'ding', done: 'coin', failed: 7 } }))
  render(<App />)
  await click('設定')
  const volume = await screen.findByRole<HTMLInputElement>('slider', { name: '喇叭音量' })
  expect(volume.value).toBe('70')
  expect(screen.getByRole<HTMLInputElement>('slider', { name: '耳機音量' }).value).toBe('70')
  await click('試聽「等你處理」')
  const waiting = peaks.splice(0)
  const list = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name })
  // One of another moment does not count.
  expect(['等你處理', '完成', '失敗'].map((name) => list(name).value)).toEqual(['rising', 'coin', 'lowFall'])
  ended = 0
  await userEvent.selectOptions(list('完成'), '門鈴（預設）')
  expect(ended).toBe(1)
  expect(peaks.splice(0)).toHaveLength(2)
  await userEvent.selectOptions(list('失敗'), '霧笛')
  expect(peaks.splice(0)).toHaveLength(2)
  expect(JSON.parse(localStorage.getItem('tandra.settings')!).sounds).toEqual({ waiting: 'rising', done: 'doorbell', failed: 'foghorn' })
  await click('試聽「完成」')
  expect(waiting.length).toBeGreaterThan(peaks.length)
  expect(peaks[0]).toBeCloseTo(0.42)
  fireEvent.change(volume, { target: { value: '0' } })
  expect(JSON.parse(localStorage.getItem('tandra.settings')!).volume).toBe(0)
  peaks.length = 0
  await click('試聽「完成」')
  expect(peaks).toEqual([])
  localStorage.removeItem('tandra.settings')
  vi.unstubAllGlobals()
})

test('headphones have a volume of their own, and the user can say what a device is', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ volume: 80 }))
  let output: unknown = { id: 'dac', name: 'USB DAC', headphones: false }
  answers.audio_output = () => output
  render(<App />)
  await click('設定')
  expect(await screen.findByText('USB DAC')).toBeTruthy()
  const saved = () => JSON.parse(localStorage.getItem('tandra.settings')!)
  const ears = screen.getByRole<HTMLInputElement>('slider', { name: '耳機音量' })
  expect(ears.value).toBe('80')
  fireEvent.change(ears, { target: { value: '25' } })
  expect(saved()).toMatchObject({ volume: 80, headphoneVolume: 25 })
  const kind = screen.getByRole<HTMLSelectElement>('combobox', { name: '輸出裝置' })
  expect([...kind.options].map((o) => o.text)).toEqual(['自動（喇叭）', '喇叭', '耳機'])
  await userEvent.selectOptions(kind, '耳機')
  expect(saved().outputs).toEqual({ dac: 'headphones' })
  expect(ears.closest('.setting')!.textContent).toContain('目前使用')
  // Another device is what it says.
  output = { id: 'tv', name: 'TV', headphones: false }
  await screen.findByText('TV', {}, { timeout: 4000 })
  expect(ears.closest('.setting')!.textContent).not.toContain('目前使用')
  localStorage.removeItem('tandra.settings')
})

test('while it is quiet, news only comes into the list', async () => {
  localStorage.removeItem('tandra.notices')
  await newChat()
  await click('通知')
  await click('請勿打擾')
  await click('30 分鐘')
  const at = JSON.parse(localStorage.getItem('tandra.settings')!).quiet as number
  expect(at - Date.now()).toBeGreaterThan(29 * 60_000)
  expect(screen.getByText(/^請勿打擾到 /)).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(sidebar().getByRole('button', { name: /^通知/ }).title).toMatch(/^請勿打擾到 /)

  const answer = async () => {
    await openProject('one')
    await userEvent.type(await composer(), 'go{Enter}')
    say({ type: 'working' })
    await openProject('two')
    say(IDLE)
  }
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await answer()
  await waitFor(() => expect(sidebar().getByRole('button', { name: /^通知/ }).textContent).toContain('1'))
  await new Promise((r) => setTimeout(r, 30))
  expect(sent('notify')).toEqual([])
  // Each sound asks first where it comes out.
  expect(sent('audio_output')).toEqual([])

  await userEvent.click(sidebar().getByRole('button', { name: /^通知/ }))
  await click(/^請勿打擾到 /)
  await click('結束請勿打擾')
  await userEvent.keyboard('{Escape}')
  await answer()
  await waitFor(() => expect(sent('notify')).toHaveLength(1))
  expect(sent('audio_output')).toHaveLength(1)
  focus.mockRestore()
  localStorage.removeItem('tandra.settings')
})

test('every page and the settings say that it is quiet, and can end it', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ quiet: Date.now() + 3_600_000 }))
  render(<App />)
  const said = () => within(screen.getByRole('main')).queryByText(/^請勿打擾中，到 .+ 為止$/)
  await waitFor(() => expect(said()).toBeTruthy())
  await openProject('one')
  expect(said()).toBeTruthy()
  await click('設定')
  const dialog = within(await screen.findByRole('dialog', { name: '設定' }))
  expect(dialog.getByText(/^請勿打擾中，到 /)).toBeTruthy()
  await userEvent.click(dialog.getByRole('button', { name: '恢復通知' }))
  expect(dialog.queryByText(/^請勿打擾中/)).toBeNull()
  expect(said()).toBeNull()
  expect(JSON.parse(localStorage.getItem('tandra.settings')!).quiet).toBeNull()
  localStorage.removeItem('tandra.settings')
})

test('it can be quiet for a time of the user, and ends by itself', async () => {
  render(<App />)
  await click('通知')
  await click('請勿打擾')
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: '單位' }), '分鐘')
  const own = screen.getByRole('spinbutton', { name: '自訂時間' })
  await userEvent.clear(own)
  await userEvent.type(own, '5{Enter}')
  const saved = JSON.parse(localStorage.getItem('tandra.settings')!)
  expect(Math.round((saved.quiet - Date.now()) / 60_000)).toBe(5)
  // Another start, and the end comes soon.
  localStorage.setItem('tandra.settings', JSON.stringify({ ...saved, quiet: Date.now() + 200 }))
  fireEvent.focus(window)
  await click('請勿打擾')
  expect(screen.getByText(/不播放提示音/)).toBeTruthy()
  await click('直到我關閉')
  expect(screen.getByText('請勿打擾已開啟')).toBeTruthy()
  localStorage.removeItem('tandra.settings')
})
