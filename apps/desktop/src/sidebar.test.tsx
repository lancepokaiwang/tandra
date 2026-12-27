import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { click, DISPATCH, fakeBackend, PROJECTS, sidebar, TASK, wait } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  backend.answers.projects = () => [...PROJECTS, { ...PROJECTS[0], id: 3, name: 'three', path: 'C:\\work\\three' }]
})

const start = async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^one/ })
}
const row = (name: string) => sidebar().getByRole('button', { name: new RegExp(`^${name}`) })
const menu = async (name: string, item: string) => {
  await userEvent.pointer({ keys: '[MouseRight]', target: row(name) })
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}
/** The projects and folders from the top down. */
const order = () => [...document.querySelectorAll('.projects [data-drag]')].map((one) => one.querySelector('.name')!.textContent)
const places = () => [...document.querySelectorAll('[data-drag^="place"] .name')].map((one) => one.textContent)
const saved = () => JSON.parse(localStorage.getItem('tandra.settings') ?? '{}')

test('projects go up and down with the menu, and stay there', async () => {
  await start()
  expect(order()).toEqual(['one', 'two', 'three'])
  await menu('three', '上移')
  expect(order()).toEqual(['one', 'three', 'two'])
  await userEvent.pointer({ keys: '[MouseRight]', target: row('one') })
  expect((await screen.findByRole('menuitem', { name: '上移' })).hasAttribute('disabled')).toBe(true)
  expect(saved().projectTree).toEqual([1, 3, 2])
})

test('a list that cannot be read does not lose the order', async () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ projectTree: [3, { id: 'f', name: 'Work', open: true, projects: [2] }, 1] }))
  const { projects } = backend.answers
  backend.answers.projects = () => {
    throw new Error('no')
  }
  render(<App />)
  await wait(20)
  await userEvent.click(sidebar().getByRole('button', { name: '新增專案' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '新增資料夾…' }))
  await userEvent.type(await screen.findByRole('textbox', { name: /^資料夾名稱/ }), 'Play{Enter}')
  backend.answers.projects = projects!
  fireEvent.focus(window)
  await sidebar().findByRole('button', { name: /^three/ })
  expect(order()).toEqual(['three', 'Work', 'two', 'one', 'Play'])
})

test('a folder holds projects, shows their state while it is closed, and can be dissolved', async () => {
  backend.answers.open_tasks = () => [{ ...TASK, latest_dispatch: DISPATCH }]
  await start()
  await menu('one', '放進新資料夾…')
  const field = await screen.findByRole('textbox', { name: /^資料夾名稱/ })
  await userEvent.type(field, 'Work{Enter}')
  await waitFor(() => expect(order()).toEqual(['Work', 'one', 'two', 'three']))
  await menu('two', '移到「Work」')
  expect(order()).toEqual(['Work', 'one', 'two', 'three'])
  const folder = row('Work')
  expect(folder.textContent).not.toContain('等你回覆')
  await userEvent.click(folder)
  expect(folder.getAttribute('aria-expanded')).toBe('false')
  expect(order()).toEqual(['Work', 'three'])
  expect(folder.textContent).toContain('等你回覆')
  await userEvent.click(folder)
  await menu('one', '移出資料夾')
  expect(order()).toEqual(['Work', 'two', 'one', 'three'])
  await menu('Work', '重新命名…')
  const name = await screen.findByRole('textbox', { name: /^資料夾名稱/ })
  await userEvent.clear(name)
  await userEvent.type(name, 'Play{Enter}')
  await menu('Play', '解散資料夾')
  expect(order()).toEqual(['two', 'one', 'three'])
})

test('places are moved and hidden, and come back', async () => {
  await start()
  expect(places()).toEqual(['總覽', '統計與帳單', '排程', '聊天', '通知', '搜尋'])
  await menu('搜尋', '上移')
  await menu('排程', '從導覽列隱藏')
  expect(places()).toEqual(['總覽', '統計與帳單', '聊天', '搜尋', '通知'])
  await menu('總覽', '顯示「排程」')
  expect(places()).toEqual(['總覽', '統計與帳單', '排程', '聊天', '搜尋', '通知'])
  await userEvent.click(row('設定'))
  await userEvent.click(await screen.findByRole('checkbox', { name: '通知' }))
  expect(places()).not.toContain('通知')
})

test('a project can be dragged, and is not opened by that', async () => {
  await start()
  const items = [...document.querySelectorAll<HTMLElement>('.projects [data-drag]')]
  items.forEach((item, i) => {
    item.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, height: 40, left: 0, right: 200, width: 200 }) as DOMRect
  })
  document.elementsFromPoint = (_, y) => [items[Math.floor(y / 40)]!].filter(Boolean)
  const drag = (key?: string) => {
    fireEvent.pointerDown(row('one'), { button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { clientX: 10, clientY: 60 })
    fireEvent.pointerMove(window, { clientX: 10, clientY: 115 })
    if (key) fireEvent.keyDown(window, { key })
    fireEvent.pointerUp(window, { clientX: 10, clientY: 115 })
    fireEvent.click(row('one'))
  }
  drag('Escape')
  expect(order()).toEqual(['one', 'two', 'three'])
  drag()
  expect(order()).toEqual(['two', 'three', 'one'])
  expect(row('one').hasAttribute('aria-current')).toBe(false)
  await wait(10)
  fireEvent.click(row('one'))
  expect(row('one').getAttribute('aria-current')).toBe('page')
})

test('a project has its own picture, which can be chosen and given back', async () => {
  const found = { url: 'data:image/png;base64,AA==', own: false }
  backend.answers.project_icon = ({ projectId }) => (projectId === 1 ? found : null)
  backend.answers.set_project_icon = ({ path }) => (path ? { url: 'data:image/png;base64,BB==', own: true } : found)
  backend.answers['plugin:dialog|open'] = () => 'D:\\pictures\\x.png'
  await start()
  const picture = (name: string) => row(name).querySelector('img')?.getAttribute('src')
  await waitFor(() => expect(picture('one')).toBe(found.url))
  expect(picture('two')).toBeUndefined()
  await menu('one', '選擇圖示…')
  await waitFor(() => expect(picture('one')).toBe('data:image/png;base64,BB=='))
  expect(backend.sent('set_project_icon')).toEqual([{ projectId: 1, path: 'D:\\pictures\\x.png' }])
  await menu('one', '還原圖示')
  await waitFor(() => expect(picture('one')).toBe(found.url))
  // One that cannot be drawn is as good as none.
  fireEvent.error(row('one').querySelector('img')!)
  expect(picture('one')).toBeUndefined()
  expect(row('one').querySelector('.avatar')!.textContent).toBe('O')
})

test('rings show what is left of each subscription, and can be turned off', async () => {
  backend.answers.subscription_usage = ({ program }) => {
    if (program === 'codex') throw new Error('no')
    if (program === 'antigravity') return [{ window: 'extra', name: null, used: 99, resets_at: null }]
    return [{ window: 'five_hours', name: null, used: 40, resets_at: null }, { window: 'week', name: null, used: 82.4, resets_at: null }]
  }
  await start()
  const ring = await sidebar().findByRole('button', { name: /^Claude Code/ })
  expect(ring.getAttribute('aria-label')).toBe('Claude Code\n5 小時 · 剩餘 60%\n每週 · 剩餘 18%')
  expect(ring.className).toContain('high')
  expect(sidebar().queryByRole('button', { name: /^(Codex|Antigravity)/ })).toBeNull()
  await userEvent.click(row('設定'))
  await userEvent.click(await screen.findByRole('checkbox', { name: '用量餘額' }))
  expect(sidebar().queryByRole('button', { name: /^Claude Code/ })).toBeNull()
})

test('the search shows what waits and the last conversations before a letter is written', async () => {
  const chat = (id: string, title: string, at: number) => ({ tool: 'claude', id, title, at, origin: 'terminal', resumable: true })
  backend.answers.project_conversations = ({ projectId }) => {
    if (projectId === 3) throw new Error('no')
    const all = projectId === 1 ? [chat('a', 'Fix it', 1000)] : [chat('b', 'Plan it', 3000), chat('c', 'Old one', 10)]
    return [{ tool: 'claude', conversations: all, error: null }]
  }
  backend.answers.agents = () => [{ tool: 'claude', id: 'b', project_id: 2, state: 'waiting', since: 1 }]
  backend.answers.open_tasks = () => [{ ...TASK, latest_dispatch: DISPATCH }]
  await start()
  await click('搜尋')
  const list = within(await screen.findByRole('listbox', { name: '搜尋' }))
  await list.findByText('Fix it')
  const text = () => [...document.querySelectorAll('.quick-open li')].map((one) => one.textContent)
  expect(text().slice(0, 7)).toEqual(['等你處理', 'Plan ittwo', '#7 Login pageone', '最近的對話', 'Fix itone', 'Old onetwo', '前往'])
  await userEvent.type(screen.getByRole('combobox', { name: '搜尋' }), 'plan it')
  expect(text()).toEqual(['Plan it對話 · two'])
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(row('two').getAttribute('aria-current')).toBe('page'))
})
