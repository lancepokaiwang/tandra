import { expect, test } from 'vitest'
import { due, nextRun, replan, type Schedule } from './schedules'

const at = (text: string) => new Date(text)
const daily = { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' } as const
const schedule = (more: Partial<Schedule> = {}): Schedule => ({
  id: 'a',
  title: 'a',
  prompt: 'a',
  project: 1,
  tool: 'claude',
  rule: { ...daily, days: [...daily.days] },
  on: true,
  next: at('2026-12-26T09:00').toISOString(),
  last: null,
  missed: null,
  ...more,
})

test('the next time is later today or on the next day that counts', () => {
  const rule = { ...daily, days: [...daily.days] }
  expect(nextRun(rule, at('2026-12-26T08:00'))).toEqual(at('2026-12-26T09:00'))
  expect(nextRun(rule, at('2026-12-26T09:00'))).toEqual(at('2026-12-27T09:00'))
  // The 26th is a Saturday, and Monday is the 28th.
  expect(nextRun({ ...rule, days: [1] }, at('2026-12-26T08:00'))).toEqual(at('2026-12-28T09:00'))
  // The same day next week.
  expect(nextRun({ ...rule, days: [6] }, at('2026-12-26T10:00'))).toEqual(at('2027-01-02T09:00'))
  expect(nextRun({ ...rule, days: [] }, at('2026-12-26T10:00'))).toBeNull()
  expect(nextRun({ kind: 'once', at: '2026-12-26T08:00' }, at('2026-12-26T09:00'))).toBeNull()
})

test('one that is due runs once and is planned again', () => {
  const { all, run } = due([schedule()], at('2026-12-26T09:00:10'))
  expect(run).toHaveLength(1)
  expect(all[0]!.next).toBe(at('2026-12-27T09:00').toISOString())
  expect(due(all, at('2026-12-26T09:00:20'))).toEqual({ all, run: [], blocked: [] })
})

test('one that was missed is skipped, and says so', () => {
  const { all, run } = due([schedule()], at('2026-12-26T12:00'))
  expect(run).toEqual([])
  expect(all[0]).toMatchObject({ missed: schedule().next, last: null, on: true })
})

test('one that was for a single time is off afterwards', () => {
  const { all, run } = due([schedule({ rule: { kind: 'once', at: '2026-12-26T09:00' } })], at('2026-12-26T09:00:10'))
  expect(run).toHaveLength(1)
  expect(all[0]).toMatchObject({ on: false, next: null })
})


test('one that cannot start now is tried again, and is skipped after a while', () => {
  const once = schedule({ rule: { kind: 'once', at: '2026-12-26T09:00' } })
  const soon = due([once], at('2026-12-26T09:00:10'), () => false)
  expect(soon).toEqual({ all: [once], run: [], blocked: [once] })
  const later = due([once], at('2026-12-26T09:20'), () => false)
  expect(later).toMatchObject({ run: [], blocked: [], all: [{ last: null, missed: once.next }] })
})

test('only another rule or turning it on plans one again', () => {
  const now = at('2026-12-26T08:30')
  const old = schedule({ rule: { kind: 'hourly', every: 6 }, last: '2026-12-26T01:00:00.000Z' })
  expect(replan(old, { ...old, title: 'b', next: null, last: null }, now)).toEqual({ ...old, title: 'b' })
  const other = replan(old, { ...old, rule: { kind: 'hourly', every: 2 } }, now)
  expect(other.next).toBe(at('2026-12-26T10:30').toISOString())
  expect(replan({ ...old, on: false, next: null }, old, now).next).toBe(at('2026-12-26T14:30').toISOString())
  expect(replan(old, { ...old, on: false }, now).next).toBeNull()
})
