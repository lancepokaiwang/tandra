import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, fakeBackend, PROJECTS, sidebar, wait } from './test-app'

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

/** Makes a project in the first steps. Without a tool, nothing is planned. */
const make = async (plan: boolean) => {
  const made = { id: 3, name: 'shop', path: 'C:\\work\\shop', exists: true, auto_dispatch: false }
  let projects: object[] = []
  backend.answers.projects = () => projects
  backend.answers['plugin:dialog|open'] = () => 'C:\\work'
  backend.answers.create_project = () => (projects = [made])[0]
  render(<App />)
  await click('建立全新專案…')
  const dialog = within(await screen.findByRole('dialog', { name: '建立全新專案' }))
  await userEvent.type(dialog.getByLabelText('名稱'), 'shop')
  await userEvent.click(within(dialog.getByRole('group')).getByRole('button'))
  await dialog.findByText('會建立資料夾 C:\\work\\shop')
  await userEvent.type(dialog.getByLabelText(/想做什麼/), 'Sell tea')
  if (!plan) await userEvent.selectOptions(dialog.getByLabelText(/一起規劃的 AI/), '')
  await userEvent.click(dialog.getByRole('button', { name: '建立' }))
  await waitFor(() => expect(backend.sent('create_project')).toHaveLength(1))
}

test('a new project does not end the first steps', async () => {
  await make(false)
  const first = within(await screen.findByRole('region', { name: '開始使用' }))
  expect(await first.findByTitle('C:\\work\\shop')).toBeTruthy()
  expect(screen.queryByText(/還差一步/)).toBeNull()
})

test('a project that an agent plans at once still offers the shared records', async () => {
  await make(true)
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(1))
  expect(await screen.findByText(/還差一步/)).toBeTruthy()
  await click('設定共用紀錄')
  const settings = within(await screen.findByRole('dialog', { name: '設定' }))
  // Nothing was connected, so it is still to do.
  await userEvent.click(settings.getByRole('button', { name: '關閉' }))
  await wait(50)
  expect(screen.getByText(/還差一步/)).toBeTruthy()
  await click('設定共用紀錄')
  backend.answers.setup_plan = () => plan(true)
  await userEvent.click(within(await screen.findByRole('dialog', { name: '設定' })).getByRole('button', { name: '關閉' }))
  await waitFor(() => expect(screen.queryByText(/還差一步/)).toBeNull())
})

test('the offer is gone once the records are connected in the first steps', async () => {
  await make(true)
  expect(await screen.findByText(/還差一步/)).toBeTruthy()
  await userEvent.click(sidebar().getByRole('button', { name: /^總覽/ }))
  expect(await screen.findByRole('region', { name: '開始使用' })).toBeTruthy()
  backend.answers.setup_plan = () => plan(true)
  await userEvent.click(sidebar().getByRole('button', { name: /^shop/ }))
  await wait(50)
  expect(screen.queryByText(/還差一步/)).toBeNull()
  // Then nothing more is asked.
  const asked = () => backend.sent('setup_plan').filter(({ projectId }) => projectId === null).length
  const before = asked()
  await userEvent.click(sidebar().getByRole('button', { name: '排程' }))
  await userEvent.click(sidebar().getByRole('button', { name: /^shop/ }))
  await wait(50)
  expect(asked()).toBe(before)
})

test('the offer does not come back once it is put away', async () => {
  await make(true)
  expect(await screen.findByText(/還差一步/)).toBeTruthy()
  await userEvent.click(await button('關閉訊息'))
  await userEvent.click(sidebar().getByRole('button', { name: /^總覽/ }))
  await userEvent.click(sidebar().getByRole('button', { name: /^shop/ }))
  await wait(50)
  expect(screen.queryByText(/還差一步/)).toBeNull()
})

test('nothing is offered if all have the shared records', async () => {
  // The new project has no text for the agents yet, and a rule is missing that only makes it easier.
  backend.answers.setup_plan = ({ projectId }) =>
    projectId === null ? { ...plan(true), connected: { claude: true, codex: true, antigravity: true }, changes: [{ ...CHANGE, path: 'C:\\me\\settings.json' }] } : { ...plan(true), changes: [{ ...CHANGE, path: 'C:\\work\\shop\\AGENTS.md' }] }
  await make(true)
  await waitFor(() => expect(backend.sent('chat_open')).toHaveLength(1))
  await wait(50)
  expect(screen.queryByText(/還差一步/)).toBeNull()
})

test('the empty page after the first steps can add a project and go back', async () => {
  backend.answers.projects = () => []
  render(<App />)
  await click('略過')
  const page = within(screen.getByRole('main'))
  await userEvent.click(page.getByRole('button', { name: '加入現有資料夾…' }))
  expect(backend.calls.some(([command]) => command === 'plugin:dialog|open')).toBe(true)
  expect(page.getByRole('button', { name: '建立全新專案…' })).toBeTruthy()
  await userEvent.click(page.getByRole('button', { name: '回到「開始使用」' }))
  expect(await screen.findByRole('region', { name: '開始使用' })).toBeTruthy()
})

/** Says itself what can be seen. */
function fakeView() {
  let tell: (shown: Record<string, boolean>) => void = () => {}
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      targets: Element[] = []
      constructor(callback: (entries: object[]) => void) {
        tell = (shown) =>
          callback(
            this.targets
              .filter((target) => target.id.replace('settings-', '') in shown)
              .map((target) => ({ target, isIntersecting: shown[target.id.replace('settings-', '')] })),
          )
      }
      observe(target: Element) {
        this.targets.push(target)
      }
      disconnect() {}
    },
  )
  return (shown: Record<string, boolean>) => act(() => tell(shown))
}

test('the settings ask the tools only when their part is looked at', async () => {
  const look = fakeView()
  try {
    render(<App />)
    await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
    await screen.findByRole('dialog', { name: '設定' })
    look({ general: true, looks: true, accounts: false, extensions: false, records: false, notices: false })
    const asked = (command: string) => backend.sent(command).length
    const before = asked('account')
    await wait(300)
    expect([asked('account') - before, asked('github_account'), asked('extensions'), asked('setup_plan'), asked('audio_output')]).toEqual([0, 0, 0, 0, 0])
    // What the page only glides past stays as it is.
    look({ accounts: true })
    look({ accounts: false, extensions: true })
    await waitFor(() => expect(asked('extensions')).toBe(1))
    expect(asked('account')).toBe(before)
    look({ extensions: false, records: true })
    await waitFor(() => expect(asked('setup_plan')).toBe(1))
    // What was read stays.
    look({ records: false, extensions: true })
    await wait(300)
    expect(asked('extensions')).toBe(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('the settings look for the loudspeaker only beside the notifications', async () => {
  const look = fakeView()
  try {
    render(<App />)
    await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
    await screen.findByRole('dialog', { name: '設定' })
    look({ general: true, notices: false })
    await wait(50)
    expect(backend.sent('audio_output')).toHaveLength(0)
    look({ general: false, notices: true })
    await waitFor(() => expect(backend.sent('audio_output')).toHaveLength(1))
    look({ notices: false })
    await wait(2300)
    expect(backend.sent('audio_output')).toHaveLength(1)
  } finally {
    vi.unstubAllGlobals()
  }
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
  expect(records.getByText(/重新啟動/).getAttribute('role')).toBe('status')
})

test('a setup that fails says why', async () => {
  backend.answers.setup_plan = () => Promise.reject({ code: 'setup_missing', detail: '' })
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
  const records = within(await screen.findByRole('region', { name: '共用紀錄' }))
  expect((await records.findByRole('alert')).textContent).toMatch(/找不到 tandra/)
})
