import { expect, test } from 'vitest'
import type { DispatchLink, Subscription } from './api'
import { progressOf } from './progress'
import type { Node } from './tree'

const link = (task_id: number, status: DispatchLink['status'], kind: DispatchLink['kind'] = 'work'): DispatchLink => ({
  dispatch_id: 1, task_id, title: 'Login', kind, agent: 'codex', conversation: 'c', parent: null, status,
})
const chat = (own: DispatchLink | null, ...children: Node[]): Node => ({
  type: 'conversation', key: 'k', at: 1, children, link: own,
  conversation: { tool: 'codex' as Subscription, id: 'c', title: null, at: 1, origin: 'cli', resumable: true } as never,
})
const job = (id: number, status: DispatchLink['status'], kind?: DispatchLink['kind']) => chat(link(id, status, kind))

test('its own list comes first', () => {
  expect(progressOf(chat(null, job(1, 'todo')), { done: 2, total: 5 })).toEqual({ done: 2, total: 5 })
  expect(progressOf(chat(null, job(1, 'todo')), { done: 5, total: 5 })).toEqual({ done: 0, total: 1 })
})

test('dispatched tasks count once each, also with several attempts and a review', () => {
  const node = chat(null, job(1, 'done'), job(1, 'done', 'review'), job(2, 'in_progress'), job(2, 'in_progress'))
  expect(progressOf(node)).toEqual({ done: 1, total: 2 })
})

test('a conversation that does a task is unfinished until the task is done', () => {
  expect(progressOf(job(1, 'waiting'))).toEqual({ done: 0, total: 1 })
  expect(progressOf(job(1, 'done'))).toBeNull()
})

test('what is not known is not marked', () => {
  expect(progressOf(chat(null))).toBeNull()
  expect(progressOf(job(1, null))).toBeNull()
  expect(progressOf(chat(null, job(1, 'done'), job(2, null)))).toBeNull()
})
