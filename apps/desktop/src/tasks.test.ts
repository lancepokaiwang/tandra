import { expect, test } from 'vitest'
import type { Dispatch, Task } from './api'
import { blockers, inOrder, isOver, needOf } from './tasks'

const task = (id: number, more: Partial<Task> = {}): Task => ({
  id,
  project_id: 1,
  title: `t${id}`,
  description: '',
  status: 'todo',
  assignee: null,
  updated_at: '2026-12-26T00:00:00Z',
  latest_handoff: null,
  latest_dispatch: null,
  ...more,
})
const dispatch = (more: Partial<Dispatch>) => ({ kind: 'work', status: 'queued', depends_on: [], ...more }) as Dispatch

test('a dispatch that waits for permission needs the user, whatever the task is called', () => {
  expect(needOf(task(1))).toBeUndefined()
  expect(needOf(task(1, { status: 'waiting' }))).toBe('answer')
  expect(needOf(task(1, { latest_dispatch: dispatch({ status: 'pending' }) }))).toBe('allow')
  expect(needOf(task(1, { latest_dispatch: dispatch({ status: 'failed' }) }))).toBe('look')
})

test('of a finished task only the review still counts', () => {
  const done = (more: Partial<Dispatch>) => needOf(task(1, { status: 'done', latest_dispatch: dispatch(more) }))
  expect(done({ status: 'interrupted' })).toBeUndefined()
  expect(done({ status: 'pending', kind: 'review' })).toBe('allow')
})

test('steps that wait for the same one share a number', () => {
  const parts = [task(4, { after: [2, 3] }), task(3, { after: [1] }), task(2, { after: [1] }), task(1)]
  expect(inOrder(parts).map(({ task, step }) => [task.id, step])).toEqual([[1, 1], [2, 2], [3, 2], [4, 3]])
})

test('a circle does not go on forever', () => {
  expect(inOrder([task(1, { after: [2] }), task(2, { after: [1] })])).toHaveLength(2)
})

test('only unfinished tasks are in the way', () => {
  const all = [task(1, { status: 'done' }), task(2), task(3, { after: [1, 2] })]
  expect(blockers(all[2]!, all).map(({ id }) => id)).toEqual([2])
})

test('a big task is over when its parts are, too', () => {
  const whole = task(1, { status: 'done' })
  expect(isOver(whole, [whole, task(2, { parent_id: 1 })])).toBe(false)
  expect(isOver(whole, [whole, task(2, { parent_id: 1, status: 'done' })])).toBe(true)
})
