import { mockIPC } from '@tauri-apps/api/mocks'
import { expect, test } from 'vitest'
import type { ChatEvent } from './api'
import { Chats, needsUser } from './chats'
import { timerText } from './timers'
import type { Schedule } from './schedules'

const READY: ChatEvent = { type: 'ready', conversation: 'c', model: null }
const WORKS: ChatEvent = { type: 'working' }
const REST: ChatEvent = { type: 'idle', error: null }
const PLAN = { id: 'p', message: 'look', when: { kind: 'in', minutes: 5 } } as const
const PLANS: ChatEvent = { type: 'schedule', ...PLAN }

const opened = async (may = false, tool: 'codex' | 'claude' = 'codex') => {
  const calls: [string, Record<string, unknown>][] = []
  mockIPC((command, args) => {
    calls.push([command, args as Record<string, unknown>])
    return command === 'chat_open' ? calls.length : null
  })
  const done: unknown[] = []
  const past = { is: false }
  const settled: string[] = []
  const gone = new Set<string>()
  const chats = new Chats(1, {
    chosen: () => ({}),
    choose: () => {},
    mode: () => undefined,
    keepMode: () => {},
    maySchedule: () => may,
    allowSchedules: () => void done.push('allowed'),
    schedule: (...all) => {
      if (!past.is) done.push(all)
      return !past.is
    },
    unschedule: (...all) => void done.push(all),
    timerSent: (id, ok) => void settled.push(`${id} ${ok}`),
    hasTimer: (id) => !gone.has(id),
  })
  chats.open('k', tool, null)
  const say = (...all: ChatEvent[]) => {
    const { events } = calls.findLast(([c]) => c === 'chat_open')![1] as { events: { onmessage: (e: ChatEvent[]) => void } }
    events.onmessage(all)
  }
  const sent = async (command = 'chat_send') => {
    await new Promise((r) => setTimeout(r))
    return calls.filter(([c]) => c === command).map(([, { text, typed }]) => ({ text, typed }))
  }
  const type = (text: string) => {
    chats.write('k', text)
    chats.submit('k')
  }
  say(READY)
  return { chats, done, past, settled, gone, say, sent, type, state: () => chats.state('k')! }
}

test('the user allows it once, and then it happens by itself', async () => {
  const { chats, done, say, type, state } = await opened()
  type('remind me')
  say(WORKS, PLANS, PLANS, REST)
  expect(done).toEqual([])
  expect(state().plans).toEqual([PLAN, PLAN])
  expect(needsUser(state())).toBe(true)
  chats.allowPlans('k')
  expect(done).toEqual(['allowed', ['codex', 'c', PLAN], ['codex', 'c', PLAN]])
  expect(state().plans).toEqual([])
  const other = await opened(true)
  other.type('remind me')
  other.say(WORKS, PLANS)
  expect(other.done).toEqual([['codex', 'c', PLAN]])
  expect(other.state().plans).toEqual([])
})

test('the user can say no', async () => {
  const { chats, done, say, state } = await opened()
  say(WORKS, PLANS)
  chats.refusePlans('k')
  expect(done).toEqual([])
  expect(state().plans).toEqual([])
})

test('who types /schedule has said yes', async () => {
  const { done, say, sent, type, state } = await opened(false, 'claude')
  type('/schedule look in 5 minutes')
  const [first] = await sent()
  expect(first!.text).toMatch(/schedule_message.*: look in 5 minutes$/)
  say(WORKS, PLANS, REST)
  expect(done).toEqual([['claude', 'c', PLAN]])
  // Only for this turn.
  type('go on')
  say(WORKS, PLANS)
  expect(done).toHaveLength(1)
  expect(state().plans).toHaveLength(1)
})

test('a time that has passed is reported', async () => {
  const { past, say, state } = await opened(true)
  past.is = true
  say(WORKS, PLANS)
  expect(state().error).toMatchObject({ code: 'schedule_past' })
})

test('the agent can stop what it has planned', async () => {
  const { done, say, state } = await opened()
  say(WORKS, PLANS, { ...PLANS, id: 'q' }, { type: 'unschedule', id: 'p' })
  // Nobody has to be asked about what is not wanted any more.
  expect(state().plans).toMatchObject([{ id: 'q' }])
  say({ type: 'unschedule', id: null })
  expect(state().plans).toEqual([])
  expect(done).toEqual([['c', 'p'], ['c', null]])
})

const TEXT = timerText({ id: 'a', prompt: 'look', rule: { kind: 'minutes', every: 5 } } as Schedule)
const OTHER = timerText({ id: 'b', prompt: 'look', rule: { kind: 'minutes', every: 5 } } as Schedule)

test('a scheduled message goes out, or waits for its turn', async () => {
  const { chats, say, sent, state } = await opened()
  chats.remind('k', TEXT)
  expect(state()).toMatchObject({ busy: true, author: 'timer' })
  say(WORKS)
  // They do not pile up.
  for (const text of [OTHER, OTHER, TEXT, OTHER]) chats.remind('k', text)
  expect(state().queue.map(({ text }) => text)).toEqual([OTHER, TEXT])
  say(REST)
  expect(state().author).toBe('timer')
  expect(await sent()).toEqual([{ text: TEXT, typed: false }, { text: OTHER, typed: false }])
})

test('what the user has stopped does not hold up the next time', async () => {
  const { chats, say, sent, type, state } = await opened()
  type('go')
  say(WORKS)
  chats.remind('k', TEXT)
  type('mine')
  chats.interrupt('k')
  say(REST)
  expect(state().queue).toHaveLength(2)
  chats.remind('k', TEXT)
  say(WORKS, REST)
  expect((await sent()).map(({ text }) => text)).toEqual(['go', TEXT])
  // The words of the user still wait for the user.
  expect(state().queue.map(({ text }) => text)).toEqual(['mine'])
  // This turn was not stopped, so the user hears of its end.
  expect(state()).toMatchObject({ stopped: false, rested: true })
})

test('a tool that has ended is started again', async () => {
  const { chats, say, sent } = await opened()
  say({ type: 'closed', error: 'gone' })
  chats.remind('k', TEXT)
  expect(await sent('chat_open')).toHaveLength(2)
  expect(await sent()).toEqual([{ text: TEXT, typed: false }])
})

test('the timers of the tool itself end with it', async () => {
  const { say, state } = await opened()
  const plan = { cron: '0 9 * * *', message: 'look', once: false }
  say({ type: 'timer', id: 'x', plan }, { type: 'timer', id: 'y', plan }, { type: 'timer', id: 'x', plan: null })
  expect(state().ownTimers).toEqual([{ id: 'y', ...plan }])
  say({ type: 'closed', error: null })
  expect(state().ownTimers).toEqual([])
})

test('one that comes in the turn of another does not wait for the user', async () => {
  const { chats, say, sent, type } = await opened()
  type('go')
  say(WORKS)
  type('mine')
  chats.interrupt('k')
  say(REST)
  chats.remind('k', TEXT)
  say(WORKS)
  chats.remind('k', OTHER)
  say(REST)
  expect((await sent()).map(({ text }) => text)).toEqual(['go', TEXT, OTHER])
  // Nor after a failure, when nobody may be there.
  const other = await opened()
  other.type('go')
  other.say(WORKS)
  other.chats.remind('k', TEXT)
  other.say({ type: 'idle', error: 'no quota' })
  expect((await other.sent()).map(({ text }) => text)).toEqual(['go', TEXT])
})

test('it is known whether a message has arrived', async () => {
  const { chats, say, settled } = await opened()
  chats.remind('k', TEXT)
  expect(settled).toEqual([])
  say(WORKS, { type: 'text', id: 'x', role: 'agent', text: 'ok', append: false }, REST)
  expect(settled).toEqual(['a true'])
  for (const end of [{ type: 'unsent' }, { type: 'closed', error: 'gone' }] as ChatEvent[]) {
    const other = await opened()
    other.chats.remind('k', TEXT)
    other.say(end)
    expect(other.settled).toEqual(['a false'])
  }
  const closed = await opened()
  closed.chats.remind('k', TEXT)
  closed.chats.remind('k', OTHER)
  await closed.chats.close('k')
  expect(closed.settled.toSorted()).toEqual(['a false', 'b false'])
})

test('one that was cancelled does not go out of the queue', async () => {
  const { chats, gone, say, sent, type } = await opened()
  type('go')
  say(WORKS)
  chats.remind('k', TEXT)
  gone.add('a')
  say(REST)
  expect(await sent()).toHaveLength(1)
  expect(chats.state('k')!.queue).toEqual([])
})

test('/schedule needs no permission in a rest either, and only for its turn', async () => {
  const { done, say, type, state } = await opened()
  type('go')
  say(WORKS, { type: 'resting', until: null })
  type('/schedule look')
  say(PLANS, REST)
  expect(done).toHaveLength(1)
  // The agent can begin one by itself.
  say(WORKS, PLANS)
  expect(done).toHaveLength(1)
  expect(state().plans).toHaveLength(1)
})

test('a permission counts for all chats that wait for it', async () => {
  const { chats, done, say, state } = await opened()
  say(WORKS, PLANS)
  chats.grantPlans()
  expect(done).toEqual([['codex', 'c', PLAN]])
  expect(state().plans).toEqual([])
})

test('an offer still waits for the user after a timer', async () => {
  const { chats, state } = await opened()
  const offer = { to: 'claude' as const, tasks: [] }
  chats.offer('k', offer)
  chats.remind('k', TEXT)
  expect(state().offer).toEqual(offer)
  chats.send('k', 'mine')
  expect(state().offer).toBeNull()
})

test('a tool that is started again does not send late what was due before', async () => {
  const { chats, say, settled, state, type } = await opened()
  type('go')
  say(WORKS)
  chats.remind('k', TEXT)
  type('mine')
  chats.reopen('k')
  expect(state().queue.map(({ text }) => text)).toEqual(['mine'])
  expect(settled).toEqual(['a false'])
})

test('a scheduled message does not answer the question of the agent', async () => {
  const { chats, say, type, state } = await opened()
  const says = (id: string, text: string): ChatEvent => ({ type: 'text', id, role: 'agent', text, append: false })
  type('go')
  say(WORKS, says('a', 'Shall I delete the old files?'), REST)
  expect(needsUser(state())).toBe(true)
  for (const n of [1, 2]) {
    chats.remind('k', timerText({ id: 't', prompt: 'look again', rule: { kind: 'minutes', every: 5 } } as Schedule))
    say(WORKS, says(`b${n}`, 'Tests still run.'), REST)
    expect(needsUser(state())).toBe(true)
  }
  // The message for the user has the question, and not the last words.
  expect(JSON.parse(chats.now())[0]).toMatchObject({ state: 'waiting', said: 'Shall I delete the old files?' })
  type('yes')
  say(WORKS, says('c', 'Done.'), REST)
  expect(needsUser(state())).toBe(false)
})

test('an answer in the middle of a scheduled turn counts, and a message that never arrives changes nothing', async () => {
  const { chats, say, type, state, sent } = await opened()
  const ask: ChatEvent = { type: 'text', id: 'a', role: 'agent', text: 'Shall I delete it?', append: false }
  const remind = () => chats.remind('k', timerText({ id: 't', prompt: 'look again', rule: { kind: 'minutes', every: 5 } } as Schedule))
  type('go')
  say(WORKS, ask, REST)
  remind()
  say({ type: 'unsent' })
  expect(needsUser(state())).toBe(true)
  remind()
  say(WORKS, { type: 'resting', until: null })
  type('yes')
  expect(await sent('chat_steer')).toHaveLength(1)
  say({ type: 'text', id: 'b', role: 'agent', text: 'Deleted.', append: false }, REST)
  expect(needsUser(state())).toBe(false)

  type('go on')
  say(WORKS, { ...ask, id: 'c' }, REST)
  mockIPC(() => {
    throw new Error('gone')
  })
  remind()
  await new Promise((r) => setTimeout(r))
  expect(needsUser(state())).toBe(true)
})
