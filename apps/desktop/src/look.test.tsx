import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { lowered } from './components/Widgets'
import { DEFAULT_WIDGETS } from './settings'
import { click, fakeBackend, sidebar } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('style')
  backend = fakeBackend()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

const root = document.documentElement
const saved = () => JSON.parse(localStorage.getItem('tandra.settings') ?? '{}')
const open = async (project = 'one') => {
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: new RegExp(`^${project}`) }))
}
const tabs = () => [...document.querySelectorAll('.browse .tabs [data-drag]')]
const names = () => tabs().map((tab) => tab.querySelector('.tab-name')!.textContent)
const tab = (name: string) => tabs().find((one) => one.querySelector('.tab-name')!.textContent === name)!
const menu = async (name: string, item: string) => {
  await userEvent.pointer({ keys: '[MouseRight]', target: tab(name) })
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}

test('tabs show icons, and all have names', async () => {
  await open()
  expect(names()).toEqual(['檔案', '變更', '任務', '對話', 'PR'])
  const seen = () => tabs().filter((one) => !one.querySelector('.unseen')).map((one) => one.textContent)
  expect(seen()).toEqual(['檔案'])
  expect(tab('對話').getAttribute('title')).toBe('對話')
  await userEvent.click(within(document.querySelector<HTMLElement>('.browse')!).getByRole('button', { name: /^對話/ }))
  expect(seen()).toEqual(['對話'])
})

test('tabs are moved and hidden, and come back', async () => {
  await open()
  await menu('對話', '左移')
  expect(names()).toEqual(['檔案', '變更', '對話', '任務', 'PR'])
  // The hidden one was in front, so the next one is now.
  await menu('檔案', '隱藏')
  expect(names()).toEqual(['變更', '對話', '任務', 'PR'])
  expect(tab('變更').getAttribute('aria-pressed')).toBe('true')
  await menu('PR', '顯示「檔案」')
  expect(names()).toEqual(['檔案', '變更', '對話', '任務', 'PR'])
  expect(saved().tabs.map(({ id }: { id: string }) => id)).toEqual(['files', 'changes', 'conversations', 'tasks', 'pulls'])
})

test('the last tab cannot be hidden, and a hidden one is shown when it is needed', async () => {
  const hidden = ['files', 'changes', 'tasks', 'pulls'].map((id) => ({ id, hidden: true }))
  localStorage.setItem('tandra.settings', JSON.stringify({ tabs: hidden }))
  backend.answers.open_tasks = () => []
  await open()
  expect(names()).toEqual(['對話'])
  await userEvent.pointer({ keys: '[MouseRight]', target: tab('對話') })
  expect((await screen.findByRole('menuitem', { name: '隱藏' })).hasAttribute('disabled')).toBe(true)
})

test('a tab can be dragged to the side', async () => {
  await open()
  const all = tabs() as HTMLElement[]
  all.forEach((one, i) => {
    one.getBoundingClientRect = () => ({ left: i * 40, width: 40, top: 0, height: 30 }) as DOMRect
  })
  document.elementsFromPoint = (x) => [all[Math.floor(x / 40)]!]
  fireEvent.pointerDown(tab('檔案'), { button: 0, clientX: 10, clientY: 10 })
  fireEvent.pointerMove(window, { clientX: 115, clientY: 10 })
  expect(tab('任務').getAttribute('data-spot')).toBe('after')
  fireEvent.pointerUp(window)
  expect(names()).toEqual(['變更', '任務', '檔案', '對話', 'PR'])
})

test('the look is chosen in the settings', async () => {
  render(<App />)
  expect(root.dataset.density).toBe('normal')
  await click('設定')
  const dialog = within(await screen.findByRole('dialog', { name: '設定' }))
  await userEvent.click(within(dialog.getByRole('group', { name: '版面密度' })).getByRole('radio', { name: '緊湊' }))
  await userEvent.click(within(dialog.getByRole('group', { name: '圓角' })).getByRole('radio', { name: '圓潤' }))
  await userEvent.click(within(dialog.getByRole('group', { name: '介面字級' })).getByRole('radio', { name: '特大' }))
  expect({ ...root.dataset }).toMatchObject({ density: 'compact', corners: 'round', text: 'huge' })
  await userEvent.click(dialog.getByRole('radio', { name: '海洋' }))
  expect(root.dataset.palette).toBe('ocean')
  fireEvent.change(dialog.getByLabelText(/^自選主色/), { target: { value: '#ffff00' } })
  expect(root.dataset.accent).toBe('own')
  expect(root.style.getPropertyValue('--own-dark')).toBe('#ffff00')
  expect(root.style.getPropertyValue('--own-light')).not.toBe('#ffff00')
  await userEvent.click(dialog.getByRole('button', { name: '用配色原本的主色' }))
  expect(root.dataset.accent).toBeUndefined()
})

test('broken values of the look are the same as none', () => {
  localStorage.setItem('tandra.settings', JSON.stringify({ density: 'x', corners: 1, textSize: null, accent: 'red;', palette: 'no', tabs: 'x' }))
  render(<App />)
  expect({ ...root.dataset }).toMatchObject({ density: 'normal', corners: 'normal', text: 'normal', palette: 'indigo' })
  expect(root.dataset.accent).toBeUndefined()
})

test('of several quick changes of the colours the last one counts', async () => {
  const late: (() => void)[] = []
  document.startViewTransition = ((change: () => void) => {
    late.push(change)
    return { ready: Promise.resolve() }
  }) as unknown as typeof document.startViewTransition
  try {
    render(<App />)
    await click('設定')
    await userEvent.click(await screen.findByRole('radio', { name: '玫瑰' }))
    await userEvent.click(screen.getByRole('radio', { name: '石墨' }))
    fireEvent.change(screen.getByLabelText(/^自選主色/), { target: { value: '#123456' } })
    expect(late.length).toBe(2)
    late.forEach((change) => change())
    expect(root.dataset.palette).toBe('graphite')
    expect(root.dataset.accent).toBe('own')
  } finally {
    delete (document as Partial<Document>).startViewTransition
  }
})

test('a line of the overview is low while all in it are empty', () => {
  const heights = (empty: string[], widgets = DEFAULT_WIDGETS) =>
    lowered(widgets, (id) => empty.includes(id)).slice(0, 4).map(({ h }) => h)
  expect(heights(['waiting', 'in_progress', 'todo'])).toEqual([3, 3, 3, 5])
  expect(heights(['waiting', 'todo'])).toEqual([6, 6, 6, 5])
  // The size that the user gave stays.
  const own = DEFAULT_WIDGETS.map((one) => (one.id === 'todo' ? { ...one, h: 8 } : one))
  expect(heights(['waiting', 'in_progress', 'todo'], own)).toEqual([6, 6, 8, 5])
})

test('a project without tasks offers to add one', async () => {
  backend.answers.tasks = () => []
  await open('two')
  await userEvent.click(tab('任務'))
  await waitFor(() => expect(screen.getByText('還沒有任務。AI 會建立，你也可以自己新增。')).toBeTruthy())
  await userEvent.click(within(document.querySelector<HTMLElement>('.nothing')!).getByRole('button', { name: '新增任務' }))
  expect(await screen.findByRole('dialog', { name: '新增任務' })).toBeTruthy()
})
