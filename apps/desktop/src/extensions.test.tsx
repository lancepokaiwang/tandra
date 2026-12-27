import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { argsIn, argsOut, pairsIn } from './extensions'
import { fakeBackend, sidebar } from './test-app'

let backend: ReturnType<typeof fakeBackend>
type Request = { do: string; [key: string]: unknown }
let answers: Record<string, (request: Request) => unknown>

const server = (change: object) => ({ command: null, args: [], env: {}, url: null, headers: {}, ...change })
const DOCS = server({ command: 'npx', args: ['-y', 'docs'], env: { DOCS_TOKEN: '••••' } })
const skill = (change: object) => ({
  place: 'claude', id: 'tidy', name: 'tidy', description: 'Tidies up', on: true, path: 'C:\\me\\.claude\\skills\\tidy',
  link: false, also: [], key: 'tidy', source: null, ...change,
})
const LIST = {
  servers: [
    { tool: 'claude', name: 'docs', on: true, own: false, server: DOCS },
    { tool: 'codex', name: 'docs', on: false, own: false, server: DOCS },
    { tool: 'claude', name: 'tandra', on: true, own: true, server: server({ command: 'tandra-mcp' }) },
  ],
  problems: [] as object[],
  skills: [skill({}), skill({ place: 'shared', id: 'far', name: 'far', key: null, source: { url: 'https://github.com/me/repo', path: 'far', commit: 'c', hash: 'h' } })],
  extras: [{ tool: 'codex', name: '', on: true, skills: ['inner'], servers: [] }],
}
const PLAN = { changes: [{ path: 'C:\\me\\.claude.json', is_new: false, preview: '+ [x]', reformats: false }], digest: 'abc', lost: [] as string[] }
const CANDIDATE = { path: 'far', id: 'far', name: 'far', description: 'Goes far', files: ['SKILL.md', 'run.sh'], text: 'Do it', hash: 'h2', problem: null }

beforeEach(() => {
  backend = fakeBackend()
  answers = { list: () => LIST, plan: () => PLAN }
  backend.answers.extensions = (args) => {
    const { request } = args as unknown as { request: Request }
    return answers[request.do]?.(request) ?? null
  }
})

const asked = (what: string) =>
  backend.sent('extensions').map((args) => (args as unknown as { request: Request }).request).filter((one) => one.do === what)

async function openPage() {
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
  const page = within(await screen.findByRole('region', { name: 'MCP 與 skills' }))
  await page.findAllByRole('listitem')
  return page
}
const press = (inside: { getByRole: typeof screen.getByRole }, name: string | RegExp) => userEvent.click(inside.getByRole('button', { name }))
const dialog = async (name: string) => within(await screen.findByRole('dialog', { name }))

test('a server shows which tools have it, and is switched off only after a look', async () => {
  const page = await openPage()
  expect(page.getAllByRole('img', { name: 'Claude Code：啟用中' })).toHaveLength(2)
  expect(page.getByRole('img', { name: 'Codex：已停用' })).toBeTruthy()
  await press(page, /^docs/)
  const claude = within(page.getByRole('group', { name: 'Claude Code' }))
  await press(claude, '停用')
  const look = await dialog('停用 docs')
  expect(await look.findByText('+ [x]')).toBeTruthy()
  expect(asked('apply')).toEqual([])
  await press(look, '寫入這些設定')
  const change = { kind: 'turn', tool: 'claude', name: 'docs', on: false }
  await waitFor(() => expect(asked('apply')).toEqual([{ do: 'apply', change, digest: 'abc' }]))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '停用 docs' })).toBeNull())
  await waitFor(() => expect(asked('list')).toHaveLength(2))
})

test('a server is copied to a tool without it, with what is lost', async () => {
  answers.plan = () => ({ ...PLAN, lost: ['timeout'] })
  const page = await openPage()
  await press(page, /^docs/)
  await press(within(page.getByRole('group', { name: 'Antigravity' })), '複製到這裡')
  const look = await dialog('把 docs 從 Claude Code 複製到 Antigravity')
  expect(await look.findByText(/不能用.*：timeout/)).toBeTruthy()
  expect(asked('plan')[0]!.change).toEqual({ kind: 'copy', from: 'claude', to: 'antigravity', name: 'docs' })
})

test('the server of Tandra can only be seen', async () => {
  const page = await openPage()
  await press(page, /^tandra/)
  expect(page.getByText(/請到「共用紀錄」設定/)).toBeTruthy()
  expect(page.queryByRole('button', { name: '刪除' })).toBeNull()
})

test('a new server is planned from the form', async () => {
  const page = await openPage()
  await press(page, '新增伺服器')
  const form = await dialog('新增伺服器')
  const look = form.getByRole<HTMLButtonElement>('button', { name: '查看變更' })
  await userEvent.type(form.getByLabelText(/^名稱/), 'new')
  await userEvent.click(form.getByRole('checkbox', { name: 'Codex' }))
  await userEvent.type(form.getByLabelText('程式'), 'npx')
  await userEvent.type(form.getByLabelText(/^參數/), '-y\na b')
  await userEvent.type(form.getByLabelText(/^環境變數/), 'KEY')
  expect(look.disabled).toBe(true)
  expect(form.getByRole('alert').textContent).toMatch(/NAME=value/)
  await userEvent.type(form.getByLabelText(/^環境變數/), '=a=b')
  await userEvent.click(look)
  expect(await form.findByText(/請只加入你信任的來源/)).toBeTruthy()
  const wanted = server({ command: 'npx', args: ['-y', 'a b'], env: { KEY: 'a=b' } })
  expect(asked('plan')[0]!.change).toEqual({ kind: 'set', tools: ['codex'], name: 'new', new: true, server: wanted })
  // Going back keeps what was written.
  await press(form, '返回')
  expect(form.getByLabelText<HTMLInputElement>(/^名稱/).value).toBe('new')
})

test('a hidden value goes back as it is, and a refusal is explained in the form', async () => {
  answers.plan = () => Promise.reject({ code: 'ext_hidden', detail: 'DOCS_TOKEN' })
  const page = await openPage()
  await press(page, /^docs/)
  await press(within(page.getByRole('group', { name: 'Codex' })), '編輯')
  const form = await dialog('編輯 Codex 的 docs')
  await press(form, '查看變更')
  expect((await form.findByRole('alert')).textContent).toMatch(/重新輸入：DOCS_TOKEN/)
  expect(asked('plan')[0]!.change).toEqual({ kind: 'set', tools: ['codex'], name: 'docs', new: false, server: DOCS })
})

test('a plan that is out of date is shown again', async () => {
  answers.apply = () => Promise.reject({ code: 'ext_changed', detail: '' })
  const page = await openPage()
  await press(page, /^docs/)
  await press(within(page.getByRole('group', { name: 'Claude Code' })), '刪除')
  const look = await dialog('從 Claude Code 刪除 docs')
  await waitFor(() => expect(look.getByRole<HTMLButtonElement>('button', { name: '刪除' }).disabled).toBe(false))
  await press(look, '刪除')
  expect((await look.findByRole('alert')).textContent).toMatch(/請再看一次/)
  expect(asked('plan')).toHaveLength(2)
})

test('a skill has the switch of its tool, or Tandra puts it away', async () => {
  const page = await openPage()
  await userEvent.click(page.getByRole('checkbox', { name: '在 Claude Code 使用 tidy' }))
  await press(await dialog('停用 tidy'), '取消')
  expect(asked('plan')[0]!.change).toEqual({ kind: 'turn_skill', tool: 'claude', skill: 'tidy', on: false })
  await userEvent.click(page.getByRole('checkbox', { name: '在 Codex 與 Antigravity 使用 far' }))
  await waitFor(() => expect(asked('skill_turn')).toEqual([{ do: 'skill_turn', place: 'shared', id: 'far', on: false }]))
})

test('a skill from GitHub is shown before it is installed', async () => {
  answers.skill_fetch = () => ({ url: 'https://github.com/me/repo', found: [CANDIDATE, { ...CANDIDATE, path: 'b', id: 'b', name: 'b', text: 'Other' }] })
  const page = await openPage()
  await press(page, '新增 skill')
  const form = await dialog('新增 skill')
  await userEvent.type(form.getByLabelText(/^GitHub 網址/), 'me/repo')
  await press(form, '下載並檢視')
  await userEvent.click(await form.findByRole('radio', { name: /^far/ }))
  expect(form.getByText('Do it')).toBeTruthy()
  expect(form.getByText(/run\.sh/)).toBeTruthy()
  expect(asked('skill_install')).toEqual([])
  const install = form.getByRole<HTMLButtonElement>('button', { name: '安裝' })
  expect(install.disabled).toBe(true)
  await userEvent.click(form.getByRole('checkbox', { name: 'Claude Code' }))
  await userEvent.click(install)
  await waitFor(() =>
    expect(asked('skill_install')).toEqual([
      { do: 'skill_install', folder: null, path: 'far', id: 'far', hash: 'h2', places: ['claude'], replace: false },
    ]),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '新增 skill' })).toBeNull())
})

test('an update warns about the own changes', async () => {
  answers.skill_fetch = () => ({ url: 'https://github.com/me/repo', found: [CANDIDATE] })
  answers.skill_compare = () => ({ same: false, changed_here: true, path: 'far' })
  const page = await openPage()
  await press(page, /^far/)
  await press(page, '更新')
  const form = await dialog('更新 far')
  expect(await form.findByText(/你改過這個 skill/)).toBeTruthy()
  await press(form, '更新')
  await waitFor(() => expect(asked('skill_install')[0]).toMatchObject({ places: ['shared'], replace: true }))
})

test('a skill that cannot be downloaded says why', async () => {
  answers.skill_fetch = () => Promise.reject({ code: 'ext_not_github', detail: '' })
  const page = await openPage()
  await press(page, '新增 skill')
  const form = await dialog('新增 skill')
  await userEvent.type(form.getByLabelText(/^GitHub 網址/), 'x{Enter}')
  expect((await form.findByRole('alert')).textContent).toMatch(/只能使用像/)
})

test('a skill is edited and deleted', async () => {
  answers.skill_read = () => ({ text: 'a\r\nb', hash: 'old' })
  const page = await openPage()
  await press(page, /^tidy/)
  await press(page, '編輯')
  const form = await dialog('編輯 tidy')
  const text = await form.findByLabelText<HTMLTextAreaElement>(/^SKILL\.md/)
  await waitFor(() => expect(text.value).toBe('a\nb'))
  expect(form.getByRole<HTMLButtonElement>('button', { name: '儲存' }).disabled).toBe(true)
  await userEvent.type(text, 'c')
  await press(form, '儲存')
  await waitFor(() => expect(asked('skill_write')).toEqual([{ do: 'skill_write', place: 'claude', id: 'tidy', text: 'a\nbc', hash: 'old' }]))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '編輯 tidy' })).toBeNull())
  await press(page, '刪除')
  await press(await dialog('要刪除這個 skill 嗎？'), '刪除')
  await waitFor(() => expect(backend.sent('skill_delete')).toEqual([{ place: 'claude', id: 'tidy' }]))
})

test('settings that cannot be read are named', async () => {
  answers.list = () => ({ ...LIST, problems: [{ tool: 'codex', detail: 'line 3' }] })
  const page = await openPage()
  expect(page.getByRole('alert').textContent).toMatch(/讀不到 Codex 的設定：line 3/)
})

test('lines become pairs', () => {
  expect(pairsIn('A=1\n\n B = x=y \n', '=')).toEqual({ A: '1', B: 'x=y' })
  expect(pairsIn('Authorization: Bearer a:b', ':')).toEqual({ Authorization: 'Bearer a:b' })
  expect(pairsIn('=1', '=')).toBeUndefined()
})

test.each([
  ['not_installed', null, '安裝', true],
  ['signed_out', null, '連接', true],
  ['unknown', null, '連接', false],
  ['signed_in', 'octo', '管理', false],
])('GitHub that is %s', async (state, name, _act, steps) => {
  backend.answers.github_account = () => ({ state, name })
  render(<App />)
  await userEvent.click(await sidebar().findByRole('button', { name: '設定' }))
  const card = within(await screen.findByRole('group', { name: 'GitHub' }))
  await waitFor(() => expect(card.queryAllByRole('listitem')).toHaveLength(steps ? 3 : 0))
  if (name) expect((await card.findByRole('status')).textContent).toContain(name)
})

test('arguments stay as they are', () => {
  for (const args of [['-c', 'a\nb', ''], ['"x"', ' y ', 'C:\\new'], []]) expect(argsIn(argsOut(args))).toEqual(args)
  expect(argsIn('"a b\n-y')).toEqual(['"a b', '-y'])
})
