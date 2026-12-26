import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { button, click, composer, fakeBackend, openProject, PROJECTS, READY } from './test-app'

let backend: ReturnType<typeof fakeBackend>
beforeEach(() => {
  backend = fakeBackend()
})

const newChat = async () => {
  render(<App />)
  await openProject('one')
  await click('與 Codex 的新對話')
  await composer()
  backend.say(READY)
}
const schedule = (more = {}) => ({
  id: 'a',
  title: 'Nightly',
  prompt: 'check it',
  project: 1,
  tool: 'claude',
  rule: { kind: 'hourly', every: 6 },
  on: true,
  next: new Date(Date.now() + 3_600_000).toISOString(),
  last: null,
  missed: null,
  ...more,
})
const plan = (one: object) => localStorage.setItem('tandra.schedules', JSON.stringify([one]))
const planned = () => JSON.parse(localStorage.getItem('tandra.schedules')!)[0]

test('a schedule that is off stays off when it is edited', async () => {
  plan(schedule({ on: false, next: null }))
  render(<App />)
  await click('排程')
  await click('編輯「Nightly」')
  const title = await screen.findByLabelText('標題')
  await userEvent.clear(title)
  await userEvent.type(title, 'Weekly{Enter}')
  await waitFor(() => expect(planned().title).toBe('Weekly'))
  expect(planned()).toMatchObject({ on: false, next: null })
})

test('a new title does not move the next time of a schedule', async () => {
  const old = schedule()
  plan(old)
  render(<App />)
  await click('排程')
  await click('編輯「Nightly」')
  await userEvent.type(await screen.findByLabelText('標題'), ' 2{Enter}')
  await waitFor(() => expect(planned().title).toBe('Nightly 2'))
  expect(planned().next).toBe(old.next)
})

test('a schedule that is due starts behind the tab that is in front', async () => {
  const timers = vi.spyOn(globalThis, 'setInterval')
  render(<App />)
  await openProject('one')
  await click('notes.txt')
  await screen.findByRole('tab', { name: 'notes.txt' })
  plan(schedule({ next: new Date(Date.now() - 1000).toISOString() }))
  const look = timers.mock.calls.find(([, ms]) => ms === 15_000)![0] as () => void
  act(look)
  await waitFor(() => expect(backend.sent('chat_send').map(({ text }) => text)).toEqual(['check it']))
  expect(screen.getByRole('tab', { name: 'notes.txt' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getAllByRole('tab')).toHaveLength(2)
})

test('a schedule whose folder is missing has not run, and says so once', async () => {
  backend.answers.projects = () => [{ ...PROJECTS[0], exists: false }, PROJECTS[1]]
  const next = new Date(Date.now() - 1000).toISOString()
  plan(schedule({ rule: { kind: 'once', at: next }, next }))
  render(<App />)
  expect((await screen.findByRole('alert')).textContent).toContain('Nightly')
  expect(planned()).toMatchObject({ on: true, last: null, next })
})

test('the field for the message is as high as its text', async () => {
  await newChat()
  const field = await composer()
  Object.defineProperty(field, 'scrollHeight', { get: () => 20 * Math.ceil(field.value.length / 10) })
  await userEvent.type(field, 'one long line without a break')
  expect(field.style.height).toBe('60px')
  await userEvent.clear(field)
  await userEvent.type(field, 'short')
  expect(field.style.height).toBe('20px')
})

const ask = (several: boolean) => ({
  type: 'ask',
  id: 'q',
  helper: null,
  title: 'question',
  detail: '',
  choices: ['allow', 'deny'],
  always: [],
  questions: [
    { id: 'x', text: 'Which?', options: [{ label: 'A', description: null }], several, secret: false },
  ],
})
const answered = () => backend.sent('chat_answer').map(({ answer }) => (answer as { answers: object }).answers)

test('a question with one answer takes the option or the own words, not both', async () => {
  await newChat()
  backend.say({ type: 'working' }, ask(false))
  await click('A')
  const own = await screen.findByPlaceholderText('其他答案…')
  await userEvent.type(own, 'mine')
  expect((await button('A')).getAttribute('aria-pressed')).toBe('false')
  await click('A')
  expect((own as HTMLInputElement).value).toBe('')
  await userEvent.type(own, 'mine')
  await click('回答')
  expect(answered()).toEqual([{ x: ['mine'] }])
})

test('a question with several answers takes both', async () => {
  await newChat()
  backend.say({ type: 'working' }, ask(true))
  await click('A')
  await userEvent.type(await screen.findByPlaceholderText('其他答案…'), 'mine')
  await click('回答')
  expect(answered()).toEqual([{ x: ['A', 'mine'] }])
})

test('an answer that did not arrive can be given again', async () => {
  await newChat()
  backend.answers.chat_answer = () => {
    throw 'gone'
  }
  backend.say({ type: 'working' }, ask(false))
  await click('A')
  await click('回答')
  await waitFor(async () => expect(((await button('回答')) as HTMLButtonElement).disabled).toBe(false))
  await click('回答')
  expect(answered()).toHaveLength(2)
})
