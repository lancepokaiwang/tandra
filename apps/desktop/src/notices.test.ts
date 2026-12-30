import { expect, test } from 'vitest'
import type { Local } from './agents'
import type { Task } from './api'
import { addFinished, collect, newsOf, type Notice, readNotices, settle } from './notices'

const chat = (state: Local['state'], end?: Local['end']): Local => ({ tool: 'codex', id: 'c', chat: 'k', state, end })
const kinds = (before: Local, now: Local) =>
  newsOf({ local: { 1: [before] }, agents: [] }, { local: { 1: [now] }, agents: [] }).map((one) => one.kind)

test.each([
  ['fails while the user is asked', chat('waiting'), chat('idle', 'failed'), ['failed']],
  ['fails while an older question is open', chat('busy'), chat('waiting', 'failed'), ['failed']],
  ['fails while it works', chat('busy'), chat('idle', 'failed'), ['failed']],
  // Its helpers go on, and each look at them comes here again.
  ['has failed, but its helpers work', chat('busy'), chat('busy', 'failed'), ['failed']],
  ['has failed, and its helpers still work', chat('busy', 'failed'), chat('busy', 'failed'), []],
  ['has failed, and its helpers have ended', chat('busy', 'failed'), chat('idle', 'failed'), []],
  ['was stopped with an older question open', chat('busy'), chat('waiting', 'stopped'), []],
  ['has failed before', chat('waiting', 'failed'), chat('idle', 'failed'), []],
  ['was answered with a stop', chat('waiting'), chat('idle', 'stopped'), []],
  ['asks', chat('busy'), chat('waiting'), ['waiting']],
  ['is done', chat('busy'), chat('idle'), ['done']],
])('a chat that %s', (_, before, now, news) => expect(kinds(before, now)).toEqual(news))

const run = (state: Local['state'], end?: Local['end']): Local => ({ ...chat(state, end), run: true })
test.each([
  ['is done', run('busy'), run('idle'), []],
  ['asks', run('busy'), run('waiting'), ['waiting']],
  // It rests, but its task has no result.
  ['is stuck', run('idle'), run('waiting'), ['waiting']],
  // Whether it has a result all the same, only its report tells.
  ['fails', run('busy'), run('idle', 'failed'), []],
  ['is over, and has answered the user since', run('busy'), chat('idle'), ['done']],
])('a chat of a dispatch that %s', (_, before, now, news) => expect(kinds(before, now)).toEqual(news))

const notice = (id: number, more: Partial<Notice> = {}): Notice => ({
  id, at: '2026-12-30T10:00:00Z', read: false, project_id: 1, kind: 'done', tool: 'codex', session: 'c', ...more,
})
const ids = (all: Notice[]) => all.map((one) => one.id)

test('only the latest of each chat stays', () => {
  const all = [notice(3, { session: 'other' }), notice(2), notice(1, { session: null, chat: 'k' })]
  expect(ids(collect(all, [notice(4, { kind: 'failed' })]))).toEqual([4, 3, 1])
  // The conversation was not known before.
  expect(ids(collect(all, [notice(4, { chat: 'k' })]))).toEqual([4, 3])
  // The same names in another project, or of another tool, are other chats.
  expect(ids(collect(all, [notice(4, { project_id: 2 })]))).toEqual([4, 3, 2, 1])
  expect(ids(collect(all, [notice(4, { tool: 'claude' })]))).toEqual([4, 3, 2, 1])
  // Chats that have no name yet are not the same one.
  expect(ids(collect([notice(1, { session: null })], [notice(2, { session: null })]))).toEqual([2, 1])
})

test('news that come together are in the list with the last one first', () => {
  expect(ids(collect([], [notice(1), notice(2, { session: 'b' }), notice(3)]))).toEqual([3, 2])
})

test('what waits is not kept, and nothing older of that chat either', () => {
  expect(collect([notice(1)], [notice(2, { kind: 'waiting' })])).toEqual([])
  expect(collect([], [notice(1, { kind: 'allow', task: 7, tool: undefined, session: null })])).toEqual([])
})

test('each task has one notice, and schedules have one each time', () => {
  const task = { kind: 'look', task: 7, tool: undefined, session: null } as const
  expect(ids(collect([notice(1, task)], [notice(2, task)]))).toEqual([2])
  const missed = { kind: 'schedule', tool: undefined, session: null, title: 'Daily' } as const
  expect(ids(collect([notice(1, missed)], [notice(2, missed)]))).toEqual([2, 1])
})

test('work that was sent back does not count as finished any more', () => {
  const back = notice(4, { kind: 'returned', task: 7, tool: undefined, session: null })
  const line = addFinished(addFinished([], 1, over(7), 1), 1, over(8), 2)
  expect(collect(line, [back]).map((one) => [one.id, one.runs?.map((run) => run.task)])).toEqual([[4, undefined], [2, [8]]])
  expect(ids(collect(addFinished([], 1, over(7), 1), [back]))).toEqual([4])
  // The same task goes well after all.
  expect(ids(addFinished([back], 1, over(7), 5))).toEqual([5])
})

const HOUR = 3_600_000
const NOON = Date.parse('2026-12-30T12:00:00Z')
const over = (task: number, kind: 'work' | 'review' = 'work', at = NOON) => ({ task, kind, title: `Task ${task}`, at: new Date(at).toISOString() })

test('finished dispatches are one line for each project, which is read', () => {
  let all = addFinished([notice(1)], 1, over(7), 2)
  all = addFinished(all, 2, over(9), 3)
  all = addFinished(all, 1, over(8), 4)
  // The review belongs to the same task.
  all = addFinished(all, 1, over(7, 'review'), 5)
  expect(ids(all)).toEqual([5, 3, 1])
  expect(all[0]).toMatchObject({ kind: 'dispatched', project_id: 1, read: true, runs: [over(7, 'review'), over(8)] })
  // What is older than a day goes when something new comes.
  all = addFinished(all, 1, over(10, 'work', NOON + 25 * HOUR), 6)
  expect(all[0]!.runs).toEqual([over(10, 'work', NOON + 25 * HOUR)])
})

test('what a task needed goes away once it does not need it any more', () => {
  const task = (more: Partial<Task>) => ({ id: 7, project_id: 1, status: 'waiting', latest_dispatch: null, ...more }) as Task
  const all = [notice(1, { kind: 'answer', task: 7 }), notice(2), notice(3, { kind: 'returned', task: 7 })]
  expect(settle(all, [task({})])).toBe(all)
  expect(ids(settle(all, [task({ status: 'in_progress' })]))).toEqual([2, 3])
  expect(ids(settle(all, []))).toEqual([2, 3])
})

test('the list of an earlier version is read without what is too much', () => {
  const old = [
    notice(5, { kind: 'waiting', session: 'x' }), notice(4), notice(3, { kind: 'allow', task: 7 }), notice(2), notice(1, { session: 'b' }),
  ]
  localStorage.setItem('tandra.notices', JSON.stringify(old))
  expect(ids(readNotices())).toEqual([4, 1])
  localStorage.setItem('tandra.notices', JSON.stringify([{ ...notice(1), kind: 'dispatched', runs: 'broken' }, { ...notice(3), kind: 'dispatched', runs: [null] }, notice(2)]))
  expect(ids(readNotices())).toEqual([2])
})
