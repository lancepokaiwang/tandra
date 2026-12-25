import { expect, test } from 'vitest'
import type { ChatEvent } from './api'
import { reduce, START } from './chats'

const after = (...events: ChatEvent[]) => events.reduce(reduce, START)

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
    { type: 'ask', id: 'q', title: 'tool', detail: '', choices: ['allow'], questions: [] },
    { type: 'closed', error: 'gone' },
  )
  expect(state).toMatchObject({ asks: [], busy: false, closed: true, error: 'gone' })
  expect(state.items[0]).toMatchObject({ state: 'done' })
})
