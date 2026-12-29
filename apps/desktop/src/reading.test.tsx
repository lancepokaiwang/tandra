import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { Broken } from './components/Broken'
import { button, click, composer, fakeBackend, openProject, READY } from './test-app'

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
const say = (id: string) => ({ type: 'text', id, role: 'agent', text: `word ${id}.` })
const step = (id: string) => ({ type: 'tool', id, title: `run ${id}`, detail: null, output: null, state: 'done' })
const many = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => say(`m${from + i}`))
/** Gives the list a size, which it has not got here, and lets the user go up. */
const goUp = () => {
  const log = screen.getByRole('log')
  Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => 5000 })
  Object.defineProperty(log, 'clientHeight', { configurable: true, get: () => 100 })
  log.scrollTop = 4900
  fireEvent.scroll(log)
  fireEvent.wheel(log, { deltaY: -100 })
  log.scrollTop = 1000
  fireEvent.scroll(log)
}

test('what the user reads stays while new messages come', async () => {
  await newChat()
  backend.say(...many(0, 100))
  expect(await screen.findByText('word m0.')).toBeTruthy()
  goUp()
  backend.say(...many(100, 130))
  await screen.findByText('word m129.')
  expect(screen.getByText('word m0.')).toBeTruthy()
  await click('跳到最新')
  await waitFor(() => expect(screen.queryByText('word m0.')).toBeNull())
  // More can still be asked for while the user reads.
  goUp()
  await click(/顯示更早的內容/)
  expect(await screen.findByText('word m0.')).toBeTruthy()
})

test('steps that are open stay open while others come', async () => {
  await newChat()
  backend.say(step('a'))
  await userEvent.click(await screen.findByText('run a'))
  backend.say(step('b'))
  const group = await button(/2 個步驟/)
  expect(group.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('run a').closest('details')!.open).toBe(true)
  expect(screen.getByText('run b').closest('details')!.open).toBe(false)
  // Also when the first of them are no longer among the last hundred.
  backend.say(...many(0, 99))
  await screen.findByText('word m98.')
  expect((await button(/2 個步驟/)).getAttribute('aria-expanded')).toBe('true')
})

const ask = (id: string) => ({
  type: 'ask', id, helper: null, title: 'command', detail: `rm ${id}`, choices: ['allow', 'deny'], always: [], questions: [],
})
const allow = () => screen.getAllByRole('button', { name: '允許' })[0]!

test('after an answer the keyboard goes to the next question, and then to the message', async () => {
  await newChat()
  backend.say({ type: 'working' }, ask('one'), ask('two'))
  await screen.findAllByRole('button', { name: '允許' })
  allow().focus()
  await userEvent.keyboard('{Enter}')
  backend.say({ type: 'answered', id: 'one' })
  // The question and not its button, so that a second Enter allows nothing.
  await waitFor(() => expect(document.activeElement?.textContent).toContain('rm two'))
  expect(document.activeElement?.tagName).toBe('DIV')
  await userEvent.keyboard('{Enter}')
  expect(backend.sent('chat_answer')).toHaveLength(1)
  allow().focus()
  await userEvent.keyboard('{Enter}')
  backend.say({ type: 'answered', id: 'two' })
  const input = await composer()
  await waitFor(() => expect(document.activeElement).toBe(input))
})

test('a question that goes by itself leaves the keyboard where it is', async () => {
  await newChat()
  backend.say({ type: 'working' }, ask('one'))
  await button('允許')
  const other = screen.getByRole('button', { name: '新對話' })
  other.focus()
  backend.say({ type: 'answered', id: 'one' })
  await waitFor(() => expect(screen.queryByRole('button', { name: '允許' })).toBeNull())
  expect(document.activeElement).toBe(other)
})

test('Enter gives the own answer, but not while a word is being put together', async () => {
  await newChat()
  backend.say({ type: 'working' }, {
    ...ask('q'), title: 'question',
    questions: [{ id: 'x', text: 'Which?', options: [], several: false, secret: false }],
  })
  const own = await screen.findByPlaceholderText('其他答案…')
  await userEvent.type(own, '{Enter}')
  await userEvent.type(own, 'mine')
  fireEvent.keyDown(own, { key: 'Enter', isComposing: true })
  expect(backend.sent('chat_answer')).toEqual([])
  await userEvent.type(own, '{Enter}')
  expect(backend.sent('chat_answer')).toMatchObject([{ answer: { choice: 'allow', answers: { x: ['mine'] } } }])
})

const lane = async () => within(await screen.findByRole('region', { name: '等你處理' }))
const session = { tool: 'claude', id: 'c1', project_id: 1, state: 'waiting', since: Date.now() }

test('the overview says that a chat waits, and leads to it', async () => {
  backend.answers.agents = () => [session, { ...session, id: 'c2', state: 'busy' }]
  backend.answers.project_conversations = () => [
    { tool: 'claude', error: null, conversations: [{ tool: 'claude', id: 'c1', title: 'Which colour', at: 1, origin: 'vscode', resumable: true }] },
  ]
  render(<App />)
  const row = await (await lane()).findByRole('button', { name: /Which colour/ })
  expect((await lane()).queryByText('沒有事情在等你。')).toBeNull()
  expect(screen.getByText('2 個專案，1 件等你處理')).toBeTruthy()
  expect(within(screen.getByRole('navigation')).getByRole('button', { name: /總覽/ }).textContent).toContain('1')
  await userEvent.click(row)
  expect(await screen.findByRole('list', { name: '對話' })).toBeTruthy()
})

test('what fails to be drawn says so in its place, and can be tried again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let fails = true
  const Part = () => {
    if (fails) throw new Error('no such thing')
    return <p>all is well</p>
  }
  render(
    <>
      <Broken>
        <Part />
      </Broken>
      <p>the rest</p>
    </>,
  )
  expect(screen.getByRole('alert').textContent).toContain('no such thing')
  expect(screen.getByText('the rest')).toBeTruthy()
  fails = false
  await click('Try again')
  expect(screen.getByText('all is well')).toBeTruthy()
})

test('a list that fails leaves the chat of the project alone', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // Something that this version does not know.
  backend.answers.project_dir = () => [null]
  await newChat()
  backend.say(say('m1'))
  expect((await screen.findByRole('alert')).textContent).toContain('這個部分無法顯示')
  expect(await screen.findByText('word m1.')).toBeTruthy()
  expect(backend.sent('chat_close')).toEqual([])
})
