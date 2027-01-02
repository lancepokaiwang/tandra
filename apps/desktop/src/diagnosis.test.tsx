import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { click, fakeBackend, sidebar } from './test-app'

let backend: ReturnType<typeof fakeBackend>
const tool = (name: string, change: object = {}) => ({
  tool: name,
  installed: true,
  path: `~\\bin\\${name}.exe`,
  version: `${name} 1.2`,
  server: 'ours',
  server_path: '<Tandra data>\\bin\\tandra-mcp.exe',
  ...change,
})
const FOUND = {
  parts: [
    { name: 'programs', state: 'bad', detail: 'access denied' },
    { name: 'tandra.db', state: 'good', detail: null },
    { name: 'tokens.db', state: 'none', detail: null },
  ],
  tools: [
    tool('claude', { server: 'other', server_path: '~\\.cargo\\bin\\tandra-mcp.exe' }),
    tool('codex'),
    tool('antigravity', { installed: false, path: null, version: null, server: 'none', server_path: null }),
  ],
  moved: ['CODEX_HOME'],
  report: 'Tandra 0.2.0\n',
}
beforeEach(() => {
  backend = fakeBackend()
  backend.answers.setup_plan = () => ({ changes: [], connected: { claude: true, codex: true, antigravity: true }, digest: '' })
  backend.answers.diagnose_toolchain = () => FOUND
})

const openSettings = async () => {
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
  return screen.findByRole('dialog', { name: '設定' })
}

test('the tools are only examined when the user asks', async () => {
  await openSettings()
  await screen.findByRole('button', { name: '檢查工具與同步狀態' })
  expect(backend.sent('diagnose_toolchain')).toHaveLength(0)
  await click('檢查工具與同步狀態')
  const found = within(await screen.findByRole('region', { name: '檢查結果' }))
  const row = (name: RegExp) => found.getByText(name).closest('li')!.textContent
  expect(row(/^內建程式/)).toContain('access denied')
  expect(row(/^tandra\.db/)).toContain('正常')
  expect(row(/^tokens\.db/)).toContain('還沒有')
  expect(row(/^Claude Code/)).toContain('~\\.cargo\\bin\\tandra-mcp.exe')
  expect(row(/^Claude Code/)).toContain('另一個版本')
  expect(row(/^Codex/)).toContain('codex 1.2')
  expect(row(/^Antigravity/)).toContain('找不到')
  expect(found.getByText(/CODEX_HOME/)).toBeTruthy()
  await click('重新檢查')
  await waitFor(() => expect(backend.sent('diagnose_toolchain')).toHaveLength(2))
})

test('the examination is also in English', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en'])
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Check tools and programs' }))
  expect((await screen.findByRole('region', { name: 'Results of the check' })).textContent).not.toMatch(/[\u3000-\uffef]/)
})

test('the report can be copied', async () => {
  let copied = ''
  backend.answers['plugin:clipboard-manager|write_text'] = ({ text }) => void (copied = String(text))
  await openSettings()
  await click('檢查工具與同步狀態')
  await click('複製去除個資的報告')
  await waitFor(() => expect(copied).toBe(FOUND.report))
  expect(await screen.findByText('已複製。')).toBeTruthy()
})

test('an examination that fails says why', async () => {
  backend.answers.diagnose_toolchain = () => Promise.reject({ code: 'io', detail: 'no folder' })
  await openSettings()
  await click('檢查工具與同步狀態')
  expect(await screen.findByText(/no folder/)).toBeTruthy()
})

test('a database that does not open leads to the examination', async () => {
  backend.answers.projects = () => Promise.reject({ code: 'store', detail: 'malformed' })
  render(<App />)
  await click('檢查原因…')
  await screen.findByRole('dialog', { name: '設定' })
  expect(await screen.findByRole('button', { name: '檢查工具與同步狀態' })).toBeTruthy()
})
