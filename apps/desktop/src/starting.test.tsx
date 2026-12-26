import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { click, fakeBackend, PROJECTS, sidebar } from './test-app'

let backend: ReturnType<typeof fakeBackend>
const CHANGE = { path: 'C:\\me\\.claude.json', is_new: false, preview: '+ "tandra": {}', reformats: false }
const plan = (connected: boolean) => ({
  changes: connected ? [] : [CHANGE],
  connected: { claude: connected, codex: true, antigravity: false },
  digest: 'abc',
})
beforeEach(() => {
  backend = fakeBackend()
  backend.answers.setup_plan = () => plan(false)
})

test('without a project, the first screen leads through the start', async () => {
  let projects: object[] = []
  backend.answers.projects = () => projects
  backend.answers['plugin:dialog|open'] = () => 'C:\\work\\one'
  backend.answers.add_project = () => (projects = [PROJECTS[0]!])[0]
  render(<App />)
  const first = within(await screen.findByRole('region', { name: '開始使用' }))
  expect(first.getAllByRole('heading', { level: 3 }).map((one) => one.textContent)).toEqual(['連接 AI 帳號', '加入專案', '共用紀錄'])
  expect(first.getByRole('group', { name: 'Codex' })).toBeTruthy()
  await userEvent.click(first.getByRole('button', { name: '加入現有資料夾…' }))
  // The third step is still to do, so the screen stays.
  expect(await first.findByTitle('C:\\work\\one')).toBeTruthy()
  await userEvent.click(first.getByRole('button', { name: '完成' }))
  expect(await screen.findByRole('heading', { name: '總覽' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: '開始使用' })).toBeNull()
})

test('the first steps can be skipped', async () => {
  backend.answers.projects = () => []
  render(<App />)
  await click('略過')
  expect(await screen.findByText(/還沒有專案/)).toBeTruthy()
})

test('the settings show who has the shared records, and write only after a look', async () => {
  let written = false
  backend.answers.setup_plan = () => plan(written)
  backend.answers.setup_apply = () => void (written = true)
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
  const records = within(await screen.findByRole('region', { name: '共用紀錄' }))
  const claude = async () => (await records.findByText('Claude Code')).closest('li')!.textContent
  expect(await claude()).toContain('尚未連接')
  expect(records.getByText('Codex').closest('li')!.textContent).toContain('已連接')
  await userEvent.click(records.getByRole('button', { name: '查看要寫入的設定' }))
  expect(records.getByText(CHANGE.path)).toBeTruthy()
  expect(records.getByText(CHANGE.preview)).toBeTruthy()
  expect(backend.sent('setup_apply')).toEqual([])
  await userEvent.click(records.getByRole('button', { name: '寫入這些設定' }))
  await waitFor(async () => expect(await claude()).toContain('已連接'))
  expect(backend.sent('setup_apply')).toEqual([{ projectId: 2, digest: 'abc', language: 'zh-TW' }])
  expect(records.getByRole('status').textContent).toMatch(/重新啟動/)
})

test('a setup that fails says why', async () => {
  backend.answers.setup_plan = () => Promise.reject({ code: 'setup_missing', detail: '' })
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
  const records = within(await screen.findByRole('region', { name: '共用紀錄' }))
  expect((await records.findByRole('alert')).textContent).toMatch(/找不到 tandra/)
})
