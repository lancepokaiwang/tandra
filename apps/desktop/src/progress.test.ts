import { expect, test } from 'vitest'
import type { DispatchLink } from './api'
import { progressOf } from './progress'
import type { Node } from './tree'

const link = (task_id: number, status: DispatchLink['status'], more: Partial<DispatchLink> = {}): DispatchLink => ({
  dispatch_id: 1, task_id, title: 'Login', kind: 'work', agent: 'codex', conversation: `c${task_id}`, status,
  parent: { agent: 'claude-code', conversation: 'boss' }, ...more,
})
const chat = (id: string, own: DispatchLink | null = null): Node => ({
  type: 'conversation', key: `claude ${id}`, at: 1, children: [], link: own,
  conversation: { tool: 'claude', id, title: null, at: 1 } as never,
})
const boss = chat('boss')

test('its own list comes first', () => {
  expect(progressOf(boss, [link(1, 'todo')], { done: 2, total: 5 })).toEqual({ done: 2, total: 5 })
  expect(progressOf(boss, [link(1, 'todo')], { done: 5, total: 5 })).toEqual({ done: 0, total: 1 })
})

test('dispatched tasks count once each, whether their conversations are in the list or not', () => {
  const links = [link(1, 'done'), link(1, 'done', { kind: 'review' }), link(2, 'in_progress'), link(2, 'in_progress')]
  expect(progressOf(boss, links)).toEqual({ done: 1, total: 2 })
  expect(progressOf(chat('other'), links)).toBeNull()
  expect(progressOf({ type: 'task', key: 'task 2', at: 1, children: [], id: 2, title: 'Login' }, links)).toEqual({ done: 0, total: 1 })
})

test('a conversation that does a task is unfinished until the task is done', () => {
  expect(progressOf(chat('c', link(1, 'waiting')), [])).toEqual({ done: 0, total: 1 })
  expect(progressOf(chat('c', link(1, 'done')), [])).toBeNull()
})

test('what is not known is not marked', () => {
  expect(progressOf(boss, [])).toBeNull()
  expect(progressOf(chat('c', link(1, null)), [])).toBeNull()
})
