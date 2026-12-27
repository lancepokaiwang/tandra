import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { App } from './App'
import { click, composer, fakeBackend, IDLE, openProject, READY } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  localStorage.clear()
  backend = fakeBackend()
})

const COMMANDS = {
  type: 'commands',
  commands: [
    { name: 'pdf', description: 'Work with files', hint: null, skill: true },
    { name: 'compact', description: 'Raw words', hint: '<how>', skill: false },
    { name: 'goal', description: null, hint: null, skill: false },
  ],
}
const effort = (value: string, ...options: string[]) => ({
  type: 'settings',
  settings: [{ id: 'effort', kind: 'effort', value, options: options.map((one) => ({ value: one, name: one })) }],
})
const chat = async (...events: unknown[]) => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  const input = await composer()
  backend.say(READY, ...events)
  return input
}
const menu = () => screen.queryByRole('listbox', { name: '指令' })

test('a slash shows the commands and the skills, and Enter fills one in', async () => {
  const input = await chat(COMMANDS)
  await userEvent.type(input, '/')
  const options = within(menu()!).getAllByRole('option')
  expect(options.map((one) => one.textContent)).toEqual([
    expect.stringMatching(/^\/goal.*直到/), expect.stringMatching(/^\/compact<how>.*壓縮/), expect.stringMatching(/^\/schedule/), expect.stringMatching(/^\/pdf.*Work with files/),
  ])
  expect(menu()!.textContent).toContain('Skills')
  await userEvent.type(input, '{ArrowDown}{ArrowUp}{Enter}')
  expect(input.value).toBe('/goal ')
  expect(menu()).toBeNull()
  expect(backend.sent('chat_send')).toEqual([])
  await userEvent.type(input, 'fix it{Enter}')
  expect(backend.sent('chat_send')).toMatchObject([{ text: '/goal fix it', typed: true }])
})

test('a whole name is sent at once, and so is what is no command', async () => {
  const input = await chat(COMMANDS)
  await userEvent.type(input, '/compact{Enter}')
  backend.say({ type: 'working' }, IDLE)
  await userEvent.type(input, '/usr/bin x{Enter}')
  expect(backend.sent('chat_send').map(({ text }) => text)).toEqual(['/compact', '/usr/bin x'])
})

test('Escape closes the commands', async () => {
  const input = await chat(COMMANDS)
  await userEvent.type(input, '/com{Escape}')
  expect(menu()).toBeNull()
  await userEvent.type(input, '{Enter}')
  expect(backend.sent('chat_send')).toMatchObject([{ text: '/com' }])
})

test('Enter of an input method chooses no command', async () => {
  const input = await chat(COMMANDS)
  await userEvent.type(input, '/')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(input.value).toBe('/')
  expect(menu()).toBeTruthy()
})

test('until the tool has listed its commands, the menu says so', async () => {
  const input = await chat()
  await userEvent.type(input, '/')
  expect(await screen.findByText('正在載入指令…')).toBeTruthy()
  await userEvent.type(input, 'x{Enter}')
  expect(backend.sent('chat_send')).toMatchObject([{ text: '/x' }])
})

const toggle = () => screen.queryByRole('button', { name: /持續模式/ })

test('persistent mode has a button of its own where the model has it', async () => {
  await chat(effort('high', 'low', 'high'))
  expect(toggle()).toBeNull()
  backend.say(effort('high', 'low', 'high', 'persistent'))
  const levels = () => screen.getByLabelText<HTMLSelectElement>('思考強度')
  expect([...levels().options].map(({ value }) => value)).toEqual(['low', 'high'])
  expect(toggle()!.getAttribute('aria-pressed')).toBe('false')
  await userEvent.click(toggle()!)
  expect(toggle()!.getAttribute('aria-pressed')).toBe('true')
  expect(levels().disabled).toBe(true)
  expect(await screen.findByText(/可能消耗較多用量/)).toBeTruthy()
})

test('it can be seen whether the agent works or rests', async () => {
  const input = await chat(effort('persistent', 'low', 'persistent'))
  await userEvent.type(input, 'go{Enter}')
  backend.say({ type: 'working' })
  const bar = within(screen.getByRole('group', { name: '持續模式' }))
  expect(bar.getByText('工作中')).toBeTruthy()
  backend.say({ type: 'resting', until: new Date().setHours(14, 30, 0, 0) })
  expect(bar.getByText(/休息中，預計 .*2:30.* 醒來|休息中，預計 14:30 醒來/)).toBeTruthy()
  await userEvent.click(bar.getByRole('button', { name: '關閉' }))
  expect(backend.sent('chat_set').at(-1)).toMatchObject({ value: 'low' })
  expect(screen.queryByRole('group', { name: '持續模式' })).toBeNull()
})

test('the goal is shown with what can be done about it', async () => {
  await chat()
  const goal = (status: string) => backend.say({ type: 'goal', goal: { objective: '修好測試', status, seconds: 720 } })
  const bar = () => within(screen.getByRole('group', { name: '目標' }))
  const buttons = () => bar().getAllByRole('button').map((one) => one.textContent)
  goal('active')
  expect(bar().getByText('修好測試')).toBeTruthy()
  expect(bar().getByText(/進行中 · 12 分鐘/)).toBeTruthy()
  expect(buttons()).toEqual(['暫停', '清除'])
  goal('paused')
  expect(buttons()).toEqual(['繼續', '清除'])
  await userEvent.click(bar().getByRole('button', { name: '繼續' }))
  expect(backend.sent('chat_goal')).toMatchObject([{ action: 'resume' }])
  goal('complete')
  expect(buttons()).toEqual(['清除'])
  backend.say({ type: 'goal', goal: null })
  expect(screen.queryByRole('group', { name: '目標' })).toBeNull()
})

test('the mark of Antigravity for a goal that is reached is not shown', async () => {
  await chat({ type: 'text', id: 'a', role: 'agent', text: 'done\n<!-- GOAL_COMPLETE -->', append: false })
  expect(await screen.findByText('done')).toBeTruthy()
  expect(screen.queryByText(/GOAL_COMPLETE/)).toBeNull()
})
