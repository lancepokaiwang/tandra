import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { click, composer, DISPATCH, fakeBackend, openProject, READY, TASK } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
})
const ASK = { type: 'ask', id: 'q', title: 'run', detail: 'rm -rf dist', choices: ['allow', 'allow_always', 'deny'], always: [], questions: [], helper: null }
const chat = async (name: string) => {
  render(<App />)
  await openProject('one')
  await click(`與 ${name} 的新對話`)
  await composer()
}
const card = () => within(document.querySelector<HTMLElement>('[data-ask]')!)
const answers = () => backend.sent('chat_answer').map(({ ask, answer }) => ({ ask, answer }))

test('a refusal can tell Claude Code what to do instead', async () => {
  await chat('Claude Code')
  backend.say(READY, { type: 'working' }, ASK)
  const open = card().getByRole('button', { name: '拒絕並說明…' })
  expect(open.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(open)
  const field = card().getByRole<HTMLInputElement>('textbox', { name: '要 AI 改成怎麼做' })
  expect(document.activeElement).toBe(field)
  const send = card().getByRole<HTMLButtonElement>('button', { name: '拒絕並送出' })
  expect(send.disabled).toBe(true)
  // Nothing is sent by accident.
  await userEvent.type(field, '{Enter}')
  expect(answers()).toEqual([])
  await userEvent.type(field, ' keep dist {Enter}')
  expect(answers()).toEqual([{ ask: 'q', answer: { choice: 'deny', answers: {}, reason: 'keep dist' } }])
})

test('a plain refusal is one click, as before', async () => {
  await chat('Claude Code')
  backend.say(READY, { type: 'working' }, ASK)
  await userEvent.click(card().getByRole('button', { name: '拒絕' }))
  expect(answers()).toEqual([{ ask: 'q', answer: { choice: 'deny', answers: {} } }])
})

test('the others have no place for a reason', async () => {
  await chat('Codex')
  backend.say(READY, { type: 'working' }, ASK)
  expect(card().getByRole('button', { name: '拒絕' })).toBeTruthy()
  expect(card().queryByRole('button', { name: '拒絕並說明…' })).toBeNull()
})

test('a slow start says so, with what the tool complains about', async () => {
  await chat('Codex')
  backend.say({ type: 'slow', errors: '' })
  const note = () => screen.queryByText(/還在等 Codex 啟動/)
  expect(note()).toBeTruthy()
  expect(screen.queryByText('最近的錯誤輸出')).toBeNull()
  backend.say({ type: 'slow', errors: 'waiting for sign-in\nsecond' })
  await userEvent.click(screen.getByText('最近的錯誤輸出'))
  expect(screen.getByText(/waiting for sign-in/).tagName).toBe('PRE')
  backend.say({ type: 'started' }, READY)
  expect(note()).toBeNull()
})

test('the warning goes with the tool', async () => {
  await chat('Codex')
  backend.say({ type: 'slow', errors: 'x' }, { type: 'closed', error: 'x' })
  expect(screen.queryByText(/還在等 Codex 啟動/)).toBeNull()
  expect(screen.getByRole('button', { name: '重新連線' })).toBeTruthy()
})

test('a dispatch says in the language of the user that the AI is not installed', async () => {
  const task = { ...TASK, latest_dispatch: { ...DISPATCH, status: 'failed', attempts: 1, reason: 'not_installed' } }
  backend.answers.open_tasks = backend.answers.project_tasks = () => [task]
  render(<App />)
  await openProject('one')
  await click(/^任務/)
  await click(/Login page/)
  await waitFor(() => expect(document.body.textContent).toContain('這台電腦找不到這個 AI 的程式，請先安裝。'))
})
