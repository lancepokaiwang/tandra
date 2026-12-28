import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { pictureOf } from './components/IconDesigner'
import { click, fakeBackend, PROJECTS, sidebar } from './test-app'

const SVGS = ['a', 'b', 'c', 'd'].map((id) => `<svg xmlns="http://www.w3.org/2000/svg" id="${id}"></svg>`)
const URL = 'data:image/svg+xml;base64,AA=='

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  backend.answers.project_icon = ({ projectId }) => (projectId === 1 ? { url: 'data:image/png;base64,AA==', own: false } : null)
  backend.answers.design_icons = () => SVGS
  backend.answers.keep_drawing = () => ({ url: URL, own: true })
})
const row = (name: string) => sidebar().getByRole('button', { name: new RegExp(`^${name}`) })
const start = async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^one/ })
  await waitFor(() => expect(row('one').querySelector('img')).toBeTruthy())
}
const openMenu = (name: string) => userEvent.pointer({ keys: '[MouseRight]', target: row(name) })
const choices = () => within(screen.getByRole('group', { name: '可以挑選的圖示' })).queryAllByRole('button')

test('an AI designs an icon for a project that has none', async () => {
  await start()
  await openMenu('one')
  await screen.findByRole('menuitem', { name: '選擇圖示…' })
  expect(screen.queryByRole('menuitem', { name: '用 AI 設計圖示…' })).toBeNull()
  await userEvent.keyboard('{Escape}')
  await openMenu('two')
  await userEvent.click(await screen.findByRole('menuitem', { name: '用 AI 設計圖示…' }))
  // Nothing is used before the user says so.
  expect(backend.sent('design_icons')).toEqual([])
  await userEvent.selectOptions(await screen.findByLabelText('由誰設計'), 'Codex')
  await userEvent.type(screen.getByLabelText('風格（可不填）'), ' flat ')
  await click('開始設計')
  await waitFor(() => expect(choices()).toHaveLength(4))
  expect(backend.sent('design_icons')).toEqual([{ program: 'codex', projectId: 2, name: 'two', purpose: '', style: 'flat' }])
  const use = () => screen.getByRole<HTMLButtonElement>('button', { name: '使用這個' })
  expect(use().disabled).toBe(true)
  await click('圖示 3')
  // What was picked is gone with the others.
  await click('重畫')
  await waitFor(() => expect(choices()).toHaveLength(4))
  expect(use().disabled).toBe(true)
  await click('圖示 2')
  await userEvent.click(use())
  expect(backend.sent('keep_drawing')).toEqual([{ projectId: 2, svg: SVGS[1] }])
  await waitFor(() => expect(row('two').querySelector('img')?.getAttribute('src')).toBe(URL))
  expect(screen.queryByRole('group', { name: '可以挑選的圖示' })).toBeNull()
})

test('an AI that draws nothing says why, and can be asked again', async () => {
  backend.answers.design_icons = () => Promise.reject({ code: 'design', detail: 'Not logged in' })
  await start()
  await openMenu('two')
  await userEvent.click(await screen.findByRole('menuitem', { name: '用 AI 設計圖示…' }))
  await click('開始設計')
  expect((await screen.findByRole('alert')).textContent).toBe('AI 沒有畫出圖示：Not logged in')
  backend.answers.design_icons = () => SVGS
  await click('開始設計')
  await waitFor(() => expect(choices()).toHaveLength(4))
  expect(screen.queryByRole('alert')).toBeNull()
})

const create = async () => {
  const made = { ...PROJECTS[0]!, id: 9, name: '🍵 shop', path: 'C:\\work\\shop' }
  backend.answers.create_project = () => {
    backend.answers.projects = () => [...PROJECTS, made]
    return made
  }
  await start()
  await click('新增專案')
  await userEvent.click(await screen.findByRole('menuitem', { name: '建立全新專案…' }))
  const letter = () => document.querySelector('.living-icon .avatar')!
  expect(letter().textContent).toBe('')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '用 AI 設計圖示…' }).disabled).toBe(true)
  await userEvent.type(screen.getByLabelText('名稱'), '🍵 shop')
  expect(letter().textContent).toBe('🍵')
  await userEvent.type(screen.getByLabelText(/想做什麼/), 'Sell tea')
  await userEvent.selectOptions(screen.getByLabelText(/一起規劃的 AI/), '')
  await click('用 AI 設計圖示…')
  await click('開始設計')
  await click('圖示 1')
  await click('使用這個')
  await waitFor(() => expect(letter().querySelector('img')?.getAttribute('src')).toBe(pictureOf(SVGS[0]!)))
  expect(backend.sent('design_icons')).toEqual([{ program: 'claude', projectId: null, name: '🍵 shop', purpose: 'Sell tea', style: '' }])
  expect(backend.sent('create_project')).toEqual([])
}

test('a new project gets the icon that was designed for it', async () => {
  await create()
  await click('建立')
  await waitFor(() => expect(row('🍵 shop').getAttribute('aria-current')).toBe('page'))
  expect(backend.sent('keep_drawing')).toEqual([{ projectId: 9, svg: SVGS[0] }])
})

test('a new project is there also if its icon cannot be kept', async () => {
  await create()
  backend.answers.keep_drawing = () => Promise.reject({ code: 'io', detail: 'disk full' })
  await click('建立')
  await waitFor(() => expect(row('🍵 shop').getAttribute('aria-current')).toBe('page'))
  expect(screen.getAllByRole('alert').map((one) => one.textContent).join()).toContain('disk full')
})
