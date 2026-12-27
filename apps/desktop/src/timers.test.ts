import { expect, test } from 'vitest'
import { fromPlan, nextRun, type Schedule } from './schedules'
import { askToSchedule, isOver, spoken, timerIn, timerText } from './timers'

const NOW = new Date(2026, 11, 27, 15, 2, 20)
const PLACE = { project: 1, tool: 'codex', chat: 'c' } as const
const ruleOf = (when: object) => fromPlan({ id: 'p', message: 'look\nat it', when } as never, PLACE, NOW)?.rule

test('a plan of an agent becomes a schedule for its conversation', () => {
  // Never earlier than it was asked for.
  expect(ruleOf({ kind: 'in', minutes: 10 })).toEqual({ kind: 'once', at: '2026-12-27T15:13' })
  expect(ruleOf({ kind: 'at', time: '2026-12-28T09:00' })).toEqual({ kind: 'once', at: '2026-12-28T09:00' })
  expect(ruleOf({ kind: 'every', minutes: 30 })).toEqual({ kind: 'minutes', every: 30 })
  expect(ruleOf({ kind: 'weekly', days: [1], time: '09:00' })).toEqual({ kind: 'weekly', days: [1], time: '09:00' })
  expect(fromPlan({ id: 'p', message: 'look\nat it', when: { kind: 'every', minutes: 5 } }, PLACE, NOW)).toMatchObject({
    ...PLACE, id: 'p', title: 'look', prompt: 'look\nat it', on: true,
  })
  for (const when of [{ kind: 'at', time: '2026-12-27T15:02' }, { kind: 'at', time: 'x' }, { kind: 'moon' }]) {
    expect(ruleOf(when)).toBeUndefined()
  }
})

test('some minutes later', () => {
  expect(nextRun({ kind: 'minutes', every: 30 }, NOW)).toEqual(new Date(2026, 11, 27, 15, 32, 20))
})

test('a scheduled message can be told from others, and never is a command', () => {
  const one = { id: 'ab12', prompt: '/compact', rule: { kind: 'minutes', every: 5 } } as Schedule
  const text = timerText(one)
  expect(text.startsWith('/')).toBe(false)
  expect(text).toContain('stop_scheduled_message')
  expect(timerIn(text)).toEqual({ id: 'ab12', text: '/compact' })
  expect(timerText({ ...one, rule: { kind: 'once', at: '' } })).not.toContain('stop_scheduled_message')
  expect(timerIn('hello')).toBeNull()
  expect(spoken(text)).toBe('/compact')
})

test('what the user has typed after /schedule can be read again', () => {
  const text = askToSchedule('every day at 9')
  // Claude Code has a command with the same name, which plans in the cloud.
  expect(text.startsWith('/')).toBe(false)
  expect(text).toContain('schedule_message')
  expect(spoken(text)).toBe('/schedule every day at 9')
  expect(spoken('hello')).toBe('hello')
})

test('a timer of a tool that comes once is over after its time', () => {
  const over = (cron: string, once = true) => isOver({ id: 'x', message: '', cron, once }, NOW)
  expect(over('1 15 27 12 *')).toBe(true)
  expect(over('30 15 27 12 *')).toBe(false)
  // Next year.
  expect(over('0 9 2 1 *')).toBe(false)
  expect(over('1 15 27 12 *', false)).toBe(false)
  expect(over('*/5 * * * *')).toBe(false)
})
