import { expect, test } from 'vitest'
import type { ChatEvent } from './api'
import { reduce, START } from './chats'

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
