import { expect, test } from 'vitest'
import type { ChatEvent } from './api'
import { isWorking, reduce, START } from './chats'

const after = (...events: ChatEvent[]) => reduce(START, events)

test('a text grows, and the whole one replaces it', () => {
  const piece = (text: string, append = true): ChatEvent => ({ type: 'text', id: 'a', role: 'agent', text, append })
  const texts = (...events: ChatEvent[]) => after(...events).items.map((item) => item.kind === 'text' && item.text)
  expect(texts(piece('He'), piece('llo'))).toEqual(['Hello'])
  expect(texts(piece('He'), piece('Hello', false))).toEqual(['Hello'])
})

test('the result of a tool keeps its title', () => {
  const tool = { type: 'tool', id: 'a', detail: null, output: null } as const
  const { items } = after(
    { ...tool, title: 'ls', state: 'running' },
    { type: 'output', id: 'a', text: 'x' },
    { ...tool, title: null, output: 'xy', state: 'done' },
  )
  expect(items).toEqual([{ kind: 'tool', id: 'a', title: 'ls', detail: null, output: 'xy', state: 'done' }])
})

test('at the end nothing runs and nothing is asked', () => {
  const state = after(
    { type: 'tool', id: 'a', title: 'ls', detail: null, output: null, state: 'running' },
    { type: 'ask', id: 'q', title: 'tool', detail: '', choices: ['allow'], always: [], questions: [] },
    { type: 'closed', error: 'gone' },
  )
  expect(state).toMatchObject({ asks: [], busy: false, closed: true, error: 'gone' })
  expect(state.items[0]).toMatchObject({ state: 'done' })
})

test('an update without a state leaves it', () => {
  const tool = { type: 'tool', id: 'a', title: 'ls', detail: null, output: null } as const
  expect(after({ ...tool, state: 'done' }, { ...tool, state: null }).items[0]).toMatchObject({ state: 'done' })
})

test('a message that the tool never got comes back', () => {
  const sent = { ...START, busy: true, items: [{ kind: 'text', id: 'sent-1', role: 'user', text: 'hi' } as const] }
  expect(reduce(sent, [{ type: 'unsent' }])).toMatchObject({ items: [], draft: 'hi', busy: false })
  expect(reduce(sent, [{ type: 'closed', error: 'no login' }])).toMatchObject({ items: [], draft: 'hi' })
  const answered: ChatEvent = { type: 'text', id: 'a', role: 'agent', text: 'yes', append: true }
  expect(reduce(sent, [answered, { type: 'closed', error: null }])).toMatchObject({ draft: '' })
})

test('a long conversation is there at once', () => {
  const events = Array.from(
    { length: 40_000 },
    (_, i): ChatEvent => ({ type: 'text', id: `${i}`, role: 'agent', text: 'x', append: false }),
  )
  const start = performance.now()
  expect(after(...events).items).toHaveLength(40_000)
  expect(performance.now() - start).toBeLessThan(1000)
})

const news = { type: 'helper', id: 'h', parent: null, kind: 'task', title: null, tool: null, state: null, note: null, can_stop: false } as const

test('a helper has a conversation of its own, and can outlive the turn', () => {
  const say: ChatEvent = { type: 'text', id: 'a', role: 'agent', text: 'found it', append: false }
  const started = after({ type: 'working' }, { ...news, title: 'serve', state: 'running', can_stop: true })
  const going = reduce(started, [{ type: 'inside', id: 'h', events: [say] }, { type: 'idle', error: null }])
  expect(going).toMatchObject({ busy: false, since: null, items: [] })
  expect(isWorking(going)).toBe(true)
  expect(going.helpers[0]).toMatchObject({ title: 'serve', state: 'running', canStop: true })
  expect(going.helpers[0]!.inside.items).toHaveLength(1)
  const over = reduce(going, [{ ...news, state: 'failed', note: 'exit code 1' }])
  expect(over.helpers).toMatchObject([{ title: 'serve', state: 'failed', note: 'exit code 1', canStop: false }])
  expect(isWorking(over)).toBe(false)
})

test('nothing goes on after the tool has ended', () => {
  const state = after({ ...news, state: 'running' }, { type: 'closed', error: null })
  expect(isWorking(state)).toBe(false)
})

test('the output of a stopped task says so, even when its end was heard first', () => {
  const step: ChatEvent = { type: 'tool', id: 'h', title: 'serve', detail: null, output: 'up', state: 'running' }
  const going = after({ ...news, state: 'running' }, { type: 'inside', id: 'h', events: [step] })
  const over = reduce(going, [{ ...news, state: 'done' }, { ...news, state: 'stopped' }])
  expect(over.helpers[0]!.inside.items).toMatchObject([{ id: 'h', state: 'stopped' }])
})
