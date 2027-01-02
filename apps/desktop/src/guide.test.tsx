import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { GUIDE, topicsFor } from './guide'
import { place } from './components/Tour'
import { texts } from './i18n'
import { button, click, fakeBackend, openProject, PROJECTS, sidebar } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  backend = fakeBackend()
})
const openHelp = async () => userEvent.click(await sidebar().findByRole('button', { name: '使用說明' }))
const heading = (name: string | RegExp, level: number) => screen.findByRole('heading', { name, level })
const tour = () => screen.findByRole('dialog', { name: /導覽/ })

test('both languages have the same topics and parts', () => {
  const shape = (language: 'en' | 'zh-TW') => GUIDE[language].map(({ id, icon, parts }) => ({ id, icon, parts: parts.map((p) => [p.id, p.go]) }))
  expect(shape('zh-TW')).toEqual(shape('en'))
  const ids = GUIDE.en.flatMap((topic) => topic.parts.map((part) => part.id))
  expect(new Set(ids).size).toBe(ids.length)
})

test('the names of buttons in the texts are those of the window', () => {
  const known = (value: unknown): string[] =>
    typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(known) : []
  for (const language of ['en', 'zh-TW'] as const) {
    const names = known(texts[language])
    for (const { parts } of GUIDE[language]) {
      for (const { text } of parts) {
        for (const [, name] of [...text.matchAll(/「([^」]+)」|“([^”]+)”/g)].map((m) => [m[0], m[1] ?? m[2]!])) {
          expect(names, `${language}: ${name}`).toContain(name)
        }
      }
    }
  }
})

test('the search needs every word and looks in all topics', () => {
  expect(topicsFor(GUIDE['zh-TW'], '記事 AI').flatMap((topic) => topic.parts.map((p) => p.id))).toContain('notes')
  expect(topicsFor(GUIDE.en, 'nowhere-to-be-found')).toEqual([])
})

test('the help has topics, can be searched, and leads to what it tells about', async () => {
  render(<App />)
  await openHelp()
  await heading('使用說明', 2)
  await userEvent.click(within(screen.getByRole('navigation', { name: '主題' })).getByRole('button', { name: '排程' }))
  await heading('排程', 3)
  await userEvent.type(screen.getByRole('searchbox', { name: '搜尋說明' }), '配色')
  await userEvent.click((await screen.findAllByRole('button', { name: '前往「設定 › 外觀與配色」' }))[0]!)
  const settings = within(await screen.findByRole('dialog', { name: '設定' }))
  expect(settings.getByRole('button', { name: '外觀與配色' }).getAttribute('aria-current')).toBe('true')
})

test('a link into a project opens the one that was used last', async () => {
  render(<App />)
  await openProject('two')
  await openHelp()
  await userEvent.type(screen.getByRole('searchbox', { name: '搜尋說明' }), '記事')
  await userEvent.click((await screen.findAllByRole('button', { name: '前往「任務」' }))[0]!)
  await waitFor(() => expect(sidebar().getByRole('button', { name: /^two/ }).getAttribute('aria-current')).toBe('page'))
  expect((await button(/^任務/)).getAttribute('aria-selected')).toBe('true')
})

test('without a project, such a link cannot be used and says why', async () => {
  backend.answers.projects = () => []
  render(<App />)
  await openHelp()
  await userEvent.type(screen.getByRole('searchbox', { name: '搜尋說明' }), '記事')
  const link = (await screen.findAllByRole('button', { name: '前往「任務」' }))[0] as HTMLButtonElement
  expect(link.disabled).toBe(true)
  expect(link.title).toMatch(/專案/)
})

test('F1 opens the help, but not from a dialog', async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await click('設定')
  fireEvent.keyDown(document.body, { key: 'F1' })
  expect(screen.queryByRole('heading', { name: '使用說明', level: 2 })).toBeNull()
  await userEvent.click(within(screen.getByRole('dialog', { name: '設定' })).getByRole('button', { name: '關閉' }))
  fireEvent.keyDown(document.body, { key: 'F1' })
  await heading('使用說明', 2)
})

test('Ctrl+K finds a part of the help and shows it', async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await userEvent.keyboard('{Control>}k{/Control}')
  await userEvent.type(await screen.findByRole('combobox', { name: '搜尋' }), '專案記事')
  await userEvent.click(await screen.findByRole('option', { name: /專案記事.*使用說明/ }))
  const part = await heading('專案記事', 4)
  await waitFor(() => expect(document.activeElement).toBe(part.closest('article')))
})

test('the tour goes through the window and comes back', async () => {
  render(<App />)
  await openHelp()
  await click('開始導覽')
  const dialog = within(await tour())
  const seen = [dialog.getByRole('heading').textContent]
  for (let next = dialog.queryByRole('button', { name: '下一步' }); next; next = dialog.queryByRole('button', { name: '下一步' })) {
    await userEvent.click(next)
    seen.push(dialog.getByRole('heading').textContent)
  }
  expect(seen).toHaveLength(6)
  await userEvent.click(dialog.getByRole('button', { name: '上一步' }))
  expect(dialog.getByRole('heading').textContent).toBe(seen[4])
  await userEvent.click(dialog.getByRole('button', { name: '下一步' }))
  await userEvent.click(dialog.getByRole('button', { name: '完成' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await heading('使用說明', 2)
})

test('without a project, the tour leaves out what needs one', async () => {
  backend.answers.projects = () => []
  render(<App />)
  await openHelp()
  await click('開始導覽')
  expect((await tour()).textContent).toContain('1/3')
  await userEvent.click(within(await tour()).getByRole('button', { name: '略過' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('the card of the tour is next to its place, and always in the window', () => {
  const card = { width: 340, height: 220 }
  const small = { width: 820, height: 560 }
  expect(place({ left: 8, top: 520, width: 48, height: 38 }, card, small)).toEqual({ left: 68, top: 328 })
  expect(place({ left: 300, top: 40, width: 510, height: 100 }, card, small)).toEqual({ left: 300, top: 152 })
  // No side has room for it.
  expect(place({ left: 350, top: 47, width: 460, height: 464 }, card, small)).toEqual({ left: 12, top: 47 })
  expect(place(undefined, card, small)).toEqual({ left: 240, top: 170 })
  expect(place(undefined, card, { width: 300, height: 150 })).toEqual({ left: 12, top: 12 })
})

test('the first button of the tour goes on', async () => {
  render(<App />)
  await openHelp()
  await click('開始導覽')
  expect(document.activeElement?.textContent).toBe('下一步')
})

test('the help opens where the user left it, and not at an old choice', async () => {
  render(<App />)
  await sidebar().findByRole('button', { name: /^two/ })
  await userEvent.keyboard('{Control>}k{/Control}')
  await userEvent.type(await screen.findByRole('combobox', { name: '搜尋' }), '專案記事')
  await userEvent.click(await screen.findByRole('option', { name: /專案記事.*使用說明/ }))
  await heading('專案記事', 4)
  await userEvent.type(await screen.findByRole('searchbox', { name: '搜尋說明' }), '配色')
  await userEvent.click(await sidebar().findByRole('button', { name: /^總覽/ }))
  await openHelp()
  expect(((await screen.findByRole('searchbox', { name: '搜尋說明' })) as HTMLInputElement).value).toBe('配色')
  expect(document.activeElement?.tagName).not.toBe('ARTICLE')
})

test('F1 closes the notices, and leaves an open menu alone', async () => {
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: /^通知/ }))
  await screen.findByRole('dialog', { name: '通知' })
  fireEvent.keyDown(document.body, { key: 'F1' })
  await heading('使用說明', 2)
  expect(screen.queryByRole('dialog', { name: '通知' })).toBeNull()
  await userEvent.click(await sidebar().findByRole('button', { name: /^總覽/ }))
  await userEvent.click(await sidebar().findByRole('button', { name: '新增專案' }))
  fireEvent.keyDown(await screen.findByRole('menu'), { key: 'F1' })
  expect(screen.queryByRole('heading', { name: '使用說明', level: 2 })).toBeNull()
})

test('the tour does not count as a look at what is new', async () => {
  const agent = (state: string) => () => [{ tool: 'claude', id: 'a', project_id: 1, state, since: null }]
  backend.answers.agents = agent('busy')
  render(<App />)
  await waitFor(() => expect(sidebar().getByRole('button', { name: /^one/ }).textContent).toContain('執行中'))
  await openHelp()
  backend.answers.agents = agent('idle')
  fireEvent.focus(window)
  await waitFor(() => expect(sidebar().getByRole('button', { name: /^one/ }).textContent).toContain('已停下'))
  await click('開始導覽')
  await userEvent.click(within(await tour()).getByRole('button', { name: '下一步' }))
  await userEvent.click(within(await tour()).getByRole('button', { name: '略過' }))
  expect(sidebar().getByRole('button', { name: /^one/ }).textContent).toContain('已停下')
})

test('the tour is offered once, after the first steps', async () => {
  let projects: object[] = []
  backend.answers.projects = () => projects
  backend.answers['plugin:dialog|open'] = () => 'C:\\work\\one'
  backend.answers.add_project = () => (projects = [PROJECTS[0]!])[0]
  const page = render(<App />)
  await click('加入現有資料夾…')
  await screen.findByTitle('C:\\work\\one')
  await click('完成')
  const asked = within(await screen.findByRole('dialog', { name: '要看看 Tandra 怎麼用嗎？' }))
  await userEvent.click(asked.getByRole('button', { name: '不用了' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  page.unmount()
  projects = []
  render(<App />)
  await click('加入現有資料夾…')
  await screen.findByTitle('C:\\work\\one')
  await click('完成')
  await heading('總覽', 2)
  expect(screen.queryByRole('dialog')).toBeNull()
})
