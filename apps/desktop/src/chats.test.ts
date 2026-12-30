import { mockIPC } from '@tauri-apps/api/mocks'
import { expect, test } from 'vitest'
import type { ChatEvent } from './api'
import { canPersist, Chats, type ChatState, goesOn, isPersistent, isWorking, needsUser, reduce, START } from './chats'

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
    { type: 'ask', id: 'q', title: 'tool', detail: '', choices: ['allow'], always: [], questions: [], helper: null },
    { type: 'closed', error: 'gone' },
  )
  expect(state).toMatchObject({ asks: [], busy: false, closed: true, error: 'gone' })
  // Nobody knows whether it was finished.
  expect(state.items[0]).toMatchObject({ state: 'stopped' })
})

test('what still ran when the turn was cut off was not finished', () => {
  const step: ChatEvent = { type: 'tool', id: 'a', title: 'ls', detail: null, output: null, state: 'running' }
  const end = (error: string | null): ChatEvent => ({ type: 'idle', error })
  const states = (state: ChatState) => state.items.map((item) => item.kind === 'tool' && item.state)
  expect(states(after({ type: 'working' }, step, end('overloaded')))).toEqual(['stopped'])
  expect(states(reduce({ ...START, busy: true, stopped: true }, [step, end(null)]))).toEqual(['stopped'])
  // Some tools do not report the end of each step.
  expect(states(after({ type: 'working' }, step, end(null)))).toEqual(['done'])
})

const QUESTION: ChatEvent = { type: 'text', id: 't', role: 'agent', text: '要用 A 還是 B？', append: false }
const REST: ChatEvent = { type: 'idle', error: null }

test('a turn that ends with a question in the text needs the user', () => {
  const asked = after({ type: 'working' }, QUESTION, { type: 'tool', id: 'x', title: 'ls', detail: null, output: null, state: 'done' }, REST)
  expect(needsUser(asked)).toBe(true)
  expect(needsUser(after({ type: 'working' }, QUESTION))).toBe(false)
  expect(needsUser(reduce(asked, [{ type: 'working' }]))).toBe(false)
  expect(needsUser(reduce(asked, [{ type: 'closed', error: null }]))).toBe(false)
})

test.each<[string, ChatState]>([
  ['the turn has failed', after({ type: 'working' }, QUESTION, { type: 'idle', error: 'overloaded' })],
  ['the user has stopped it', reduce({ ...START, busy: true, stopped: true }, [QUESTION, REST])],
  ['it was said long ago', after(QUESTION, REST)],
  ['it is a thought', after({ type: 'working' }, { ...QUESTION, role: 'thought' }, REST)],
  ['the user has asked', after({ type: 'working' }, QUESTION, { ...QUESTION, id: 'u', role: 'user' }, REST)],
])('a question does not count if %s', (_, state) => {
  expect(needsUser(state)).toBe(false)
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
  expect(state.helpers[0]).toMatchObject({ state: 'stopped' })
})

test('the output of a stopped task says so, even when its end was heard first', () => {
  const step: ChatEvent = { type: 'tool', id: 'h', title: 'serve', detail: null, output: 'up', state: 'running' }
  const going = after({ ...news, state: 'running' }, { type: 'inside', id: 'h', events: [step] })
  const over = reduce(going, [{ ...news, state: 'done' }, { ...news, state: 'stopped' }])
  expect(over.helpers[0]!.inside.items).toMatchObject([{ id: 'h', state: 'stopped' }])
})

test('the question of a helper stays until it is answered or the helper ends', () => {
  const ask = { type: 'ask', title: 'tool', detail: 'x', choices: ['allow'], always: [], questions: [] } as const
  const idle: ChatEvent = { type: 'idle', error: null }
  const both: ChatEvent[] = [
    { type: 'working' },
    { ...news, state: 'running' },
    { ...ask, choices: ['allow'], always: [], questions: [], id: 'mine', helper: null },
    { ...ask, choices: ['allow'], always: [], questions: [], id: 'its', helper: 'h' },
    idle,
  ]
  const state = after(...both)
  expect(state.asks.map(({ id }) => id)).toEqual(['its'])
  expect(reduce(state, [{ type: 'answered', id: 'its' }]).asks).toEqual([])
  expect(reduce(state, [{ ...news, state: 'done' }]).asks).toEqual([])
  expect(reduce(state, [{ type: 'closed', error: null }]).asks).toEqual([])
})

test('a helper that nobody has announced does not run, and its steps end with the tool', () => {
  const step: ChatEvent = { type: 'tool', id: 's', title: 'x', detail: null, output: null, state: 'running' }
  expect(isWorking(after({ type: 'inside', id: 'h', events: [step] }))).toBe(false)
  const closed = after({ ...news, state: 'running' }, { type: 'inside', id: 'h', events: [step] }, { type: 'closed', error: null })
  expect(closed.helpers[0]!.inside.items).toMatchObject([{ state: 'stopped' }])
})

test('a chat whose tool is ended keeps its text and the reason, and can be opened again', async () => {
  const calls: string[] = []
  let say = (_: ChatEvent[]) => {}
  mockIPC((command, args) => {
    calls.push(command)
    if (command !== 'chat_open') return null
    say = (args as { events: { onmessage: typeof say } }).events.onmessage
    return 1
  })
  const chats = new Chats(1)
  chats.open('c', 'codex', null)
  chats.send('c', 'go')
  await new Promise((resolve) => setTimeout(resolve))
  say([{ type: 'text', id: 'a', role: 'agent', text: 'On it', append: false }])
  await chats.end('c', 'the reason')
  // What the tool still says at its end does not count.
  say([{ type: 'working' }, { type: 'closed', error: 'killed' }])
  chats.send('c', 'more')
  expect(chats.state('c')).toMatchObject({ closed: true, busy: false, error: 'the reason' })
  expect(chats.state('c')!.items).toHaveLength(2)
  await chats.end('c', 'another one')
  expect(chats.state('c')!.error).toBe('the reason')
  chats.reopen('c')
  expect(chats.state('c')).toMatchObject({ closed: false, error: undefined })
  await new Promise((resolve) => setTimeout(resolve))
  expect(calls).toEqual(['chat_open', 'chat_send', 'chat_close', 'chat_open'])
})

test.each([
  ['what the user wrote comes back to the draft', 'user', { items: 0, draft: 'and the tests' }],
  ['the instruction of a run is not offered again', 'run', { items: 1, draft: '' }],
  ['nor is that of a handover, which stays on the screen', 'start', { items: 1, draft: '' }],
] as const)('a tool is ended before it has reacted: %s', async (_, author, expected) => {
  mockIPC((command) => (command === 'chat_open' ? 1 : null))
  const chats = new Chats(1)
  chats.open('c', 'codex', null)
  chats.send('c', 'and the tests', author)
  await chats.end('c', 'the reason')
  const state = chats.state('c')!
  expect(state.items).toHaveLength(expected.items)
  expect(state).toMatchObject({ draft: expected.draft, undelivered: null, closed: true, error: 'the reason' })
})

test('a chat whose tool is ended does not start stopped work when it is connected again', async () => {
  const calls: string[] = []
  let say = (_: ChatEvent[]) => {}
  mockIPC((command, args) => {
    calls.push(command)
    if (command !== 'chat_open') return null
    say = (args as { events: { onmessage: typeof say } }).events.onmessage
    return 1
  })
  const chats = new Chats(1)
  chats.open('c', 'codex', null)
  chats.send('c', 'take over', 'start')
  await new Promise((resolve) => setTimeout(resolve))
  say([{ type: 'unsent' }])
  expect(chats.state('c')!.undelivered).toBe('take over')
  await chats.end('c', 'the reason')
  chats.reopen('c')
  await new Promise((resolve) => setTimeout(resolve))
  chats.deliver('c')
  await new Promise((resolve) => setTimeout(resolve))
  expect(calls.filter((command) => command === 'chat_send')).toHaveLength(1)
})

test('a chat that dispatches work is noted as the one that did', async () => {
  let say = (_: ChatEvent[]) => {}
  const links: unknown[] = []
  mockIPC((command, args) => {
    if (command === 'dispatch_link') links.push(args)
    if (command !== 'chat_open') return null
    say = (args as { events: { onmessage: typeof say } }).events.onmessage
    return 1
  })
  const chats = new Chats(3)
  chats.open('c', 'claude', null)
  say([{ type: 'ready', conversation: 'boss', model: null }, { type: 'dispatched', id: 7 }])
  expect(links).toEqual([{ projectId: 3, id: 7, attempt: 0, conversation: 'boss' }])
})

const EFFORT = (value: string, ...options: string[]): ChatEvent => ({
  type: 'settings',
  settings: [{ id: 'effort', kind: 'effort', value, options: options.map((one) => ({ value: one, name: one })) }],
})
const CAN = ['low', 'medium', 'high', 'persistent']
const LIST: ChatEvent = { type: 'commands', commands: [{ name: 'compact', description: null, hint: null, skill: false }] }
const IS_READY: ChatEvent = { type: 'ready', conversation: 'c', model: null }

/** An open chat, with what has reached the backend. */
const opened = async (tool: 'codex' | 'claude' = 'codex', effort?: string) => {
  const calls: [string, Record<string, unknown>][] = []
  const chosen: unknown[] = []
  const modes: unknown[] = []
  mockIPC((command, args) => {
    calls.push([command, args as Record<string, unknown>])
    return command === 'chat_open' ? 1 : null
  })
  const chats = new Chats(1, {
    chosen: () => (effort ? { effort } : {}),
    choose: (_, what) => void chosen.push(what),
    mode: () => undefined,
    keepMode: (conversation, mode) => void modes.push([conversation, mode]),
  })
  chats.open('k', tool, null)
  const { events } = calls[0]![1] as { events: { onmessage: (events: ChatEvent[]) => void } }
  const sent = async (command: string) => {
    await new Promise((done) => setTimeout(done))
    return calls.filter(([c]) => c === command).map(([, { id: _, ...args }]) => args)
  }
  const type = (text: string) => {
    chats.write('k', text)
    chats.submit('k')
  }
  return { chats, chosen, modes, sent, type, say: (...all: ChatEvent[]) => events.onmessage(all), state: () => chats.state('k')! }
}

test('only what the user writes can be a command', async () => {
  const { chats, sent, type, say } = await opened()
  say(IS_READY)
  type('one')
  type('/compact')
  say({ type: 'working' }, REST)
  for (const author of ['start', 'run', 'tandra'] as const) chats.send('k', author, author)
  expect(await sent('chat_send')).toEqual([
    { text: 'one', typed: true },
    { text: '/compact', typed: true },
    ...['start', 'run', 'tandra'].map((text) => ({ text, typed: false })),
  ])
})

test('persistent mode is only for this chat', async () => {
  const { chats, chosen, sent, say, state } = await opened('codex', 'persistent')
  expect((await sent('chat_open'))[0]!.wishes).toEqual([{ kind: 'mode', value: 'auto' }])
  say(EFFORT('high', ...CAN))
  chats.persist('k', true)
  expect(isPersistent(state())).toBe(true)
  chats.persist('k', false)
  expect(isPersistent(state())).toBe(false)
  chats.set('k', 'effort', 'persistent')
  expect(await sent('chat_set')).toEqual(['persistent', 'high', 'persistent'].map((value) => ({ setting: 'effort', value })))
  expect(chosen).toEqual([])
  expect(await sent('chat_interrupt')).toEqual([])
})

test.each([[CAN, 'medium'], [['low', 'persistent'], 'low']])('without an earlier effort, %j ends with %s', async (options, value) => {
  const { chats, sent, say } = await opened()
  say(EFFORT('persistent', ...options))
  chats.persist('k', false)
  expect(await sent('chat_set')).toEqual([{ setting: 'effort', value }])
})

test('a model without persistent mode does not offer it', async () => {
  const { chats, sent, say, state } = await opened()
  say(EFFORT('low', 'low'))
  expect(canPersist(state())).toBe(false)
  chats.persist('k', true)
  expect(await sent('chat_set')).toEqual([])
})

test('ending persistent mode stops its turn, but no other one', async () => {
  const { chats, sent, type, say } = await opened()
  say(IS_READY, EFFORT('high', ...CAN))
  type('go')
  say({ type: 'working' })
  chats.persist('k', true)
  chats.persist('k', false)
  expect(await sent('chat_interrupt')).toHaveLength(0)
  say(REST)
  chats.persist('k', true)
  type('go')
  say({ type: 'working' })
  chats.persist('k', false)
  expect(await sent('chat_interrupt')).toHaveLength(1)
})

test('an agent that rests hears the user at once', async () => {
  const { sent, type, say, state } = await opened()
  say(IS_READY, LIST)
  type('go')
  say({ type: 'working' })
  type('early')
  expect(state().queue).toHaveLength(1)
  say({ type: 'resting', until: 5 })
  expect(goesOn(state())).toBe(true)
  type('hello')
  expect(await sent('chat_steer')).toEqual([{ text: 'early' }, { text: 'hello' }])
  expect(state().queue).toEqual([])
  expect(state().items.at(-1)).toMatchObject({ role: 'user', text: 'hello' })
  say({ type: 'awake' })
  type('later')
  expect(state().queue).toHaveLength(1)
})

test('a command ends the rest first', async () => {
  const { sent, type, say } = await opened()
  say(IS_READY, LIST)
  type('go')
  say({ type: 'working' }, { type: 'resting', until: null })
  type('/compact')
  expect(await sent('chat_interrupt')).toHaveLength(1)
  expect(await sent('chat_send')).toHaveLength(1)
  say(REST)
  expect((await sent('chat_send')).at(-1)).toEqual({ text: '/compact', typed: true })
  expect(await sent('chat_steer')).toEqual([])
})

test('a message that cannot be steered comes back', async () => {
  const { type, say, state } = await opened()
  say(IS_READY, { type: 'working' }, { type: 'resting', until: null })
  mockIPC(() => {
    throw { code: 'chat', detail: 'gone' }
  })
  type('hello')
  await new Promise((done) => setTimeout(done))
  expect(state()).toMatchObject({ draft: 'hello', items: [], error: { detail: 'gone' } })
})

test.each<ChatEvent>([REST, { type: 'closed', error: null }, { type: 'unsent' }])('after %j nothing rests', (event) => {
  expect(after({ type: 'working' }, { type: 'resting', until: 1 }, event).resting).toBeNull()
})

test('the goal of Codex is controlled without a message', async () => {
  const { sent, type, say, state } = await opened()
  say(IS_READY, { type: 'working' })
  for (const what of ['pause', 'resume', 'clear']) type(`/goal ${what}`)
  expect(await sent('chat_goal')).toEqual(['pause', 'resume', 'clear'].map((action) => ({ action })))
  expect(state()).toMatchObject({ items: [], queue: [], draft: '' })
  const claude = await opened('claude')
  claude.type('/goal clear')
  expect(await claude.sent('chat_send')).toEqual([{ text: '/goal clear', typed: true }])
})

test('a goal that Codex cannot take stays in the draft', async () => {
  const { sent, type, say, state } = await opened()
  say(IS_READY, EFFORT('low', 'low'))
  type('/goal')
  expect(state()).toMatchObject({ draft: '/goal', error: { code: 'goal_missing' } })
  type('/persistent fix it')
  expect(state()).toMatchObject({ draft: '/persistent fix it', error: { code: 'no_persistent' } })
  expect(await sent('chat_send')).toEqual([])
})

test('between the turns of a goal the agent still works', () => {
  const goal = (status: 'active' | 'complete'): ChatEvent => ({ type: 'goal', goal: { objective: 'x', status, seconds: 1 } })
  const between = after({ type: 'working' }, goal('active'), REST)
  expect(isWorking(between)).toBe(true)
  expect(isWorking(reduce(between, [goal('complete')]))).toBe(false)
  // One from before that nobody works on.
  expect(isWorking(after(goal('active')))).toBe(false)
  expect(isWorking(after({ type: 'working' }, goal('active'), { type: 'idle', error: 'no quota' }))).toBe(false)
})

test('the queue goes on with a goal that was stopped', async () => {
  const { chats, sent, type, say, state } = await opened()
  const goal = (status: 'active' | 'paused'): ChatEvent => ({ type: 'goal', goal: { objective: 'x', status, seconds: 1 } })
  say(IS_READY)
  type('go')
  say({ type: 'working' }, goal('active'))
  chats.interrupt('k')
  say(goal('paused'), REST)
  expect(state().stopped).toBe(true)
  type('/goal resume')
  say(goal('active'), { type: 'working' })
  type('later')
  say(REST)
  expect((await sent('chat_send')).map(({ text }) => text)).toEqual(['go', 'later'])
})

test('a goal that goes on after an error counts as work', async () => {
  const { chats, type, say, state } = await opened()
  say(IS_READY)
  type('go')
  say({ type: 'working' }, { type: 'idle', error: 'no quota' })
  chats.goal('k', 'resume')
  expect(state()).toMatchObject({ stopped: false, failure: undefined, error: undefined })
})

test('a model without persistent mode stops its turn', async () => {
  const { chats, sent, type, say, state } = await opened()
  say(IS_READY, EFFORT('persistent', ...CAN))
  type('go')
  say({ type: 'working' })
  chats.set('k', 'model', 'n')
  say(EFFORT('persistent', ...CAN))
  expect(await sent('chat_interrupt')).toHaveLength(0)
  say(EFFORT('low', 'low'))
  expect(await sent('chat_interrupt')).toHaveLength(1)
  expect(state().stopped).toBe(true)
})

test('a plan that was typed is the mode of the conversation', async () => {
  const claude = await opened('claude')
  claude.say(IS_READY)
  claude.type('/plan x')
  expect(claude.modes).toEqual([['c', 'plan']])
  const codex = await opened()
  codex.say(IS_READY)
  codex.type('/plan x')
  expect(codex.modes).toEqual([])
})

test('it tells what it has said once the turn is over, and what it asks', async () => {
  const { chats, say } = await opened()
  const said = () => JSON.parse(chats.now())[0].said
  const text = (text: string): ChatEvent => ({ type: 'text', id: 't', role: 'agent', text, append: false })
  say(IS_READY, { type: 'working' }, text('**All'))
  const before = chats.now()
  say(text('**All** good'))
  // Else the whole window would be drawn anew with each piece.
  expect(chats.now()).toBe(before)
  expect(said()).toBeUndefined()
  say(REST)
  expect(said()).toBe('All good')
  const ask: ChatEvent & { type: 'ask' } = { type: 'ask', id: 'q', title: 'command', detail: 'cargo test', choices: ['allow'], always: [], questions: [], helper: null }
  say({ type: 'working' }, ask)
  expect(said()).toBe('cargo test')
  // Not a mark of Markdown is taken from what the user allows.
  const strict = await opened()
  strict.say(IS_READY, { ...ask, detail: 'rm -rf src/**/*.snap  dist/**' })
  expect(JSON.parse(strict.chats.now())[0].said).toBe('rm -rf src/**/*.snap dist/**')
  const long = await opened()
  long.say(IS_READY, { type: 'working' }, text(`${'做好了。'.repeat(100)}\n\n舊帳號也要刪掉嗎？`), REST)
  expect(JSON.parse(long.chats.now())[0].said).toBe('舊帳號也要刪掉嗎？')
  const other = await opened()
  other.say(IS_READY, { ...ask, title: 'question', detail: '', questions: [{ id: 'a', text: 'A or B?', options: [], several: false, secret: false }] })
  expect(JSON.parse(other.chats.now())[0].said).toBe('A or B?')
})

const isRun = (chats: Chats) => (JSON.parse(chats.now()) as { run?: true }[])[0]!.run

test('a chat belongs to its dispatch until that is over and somebody writes again', async () => {
  const { chats, type, say } = await opened()
  expect(isRun(chats)).toBeUndefined()
  chats.send('k', 'work', 'run')
  say(REST)
  // An answer of the user is part of the work.
  type('go on')
  expect(isRun(chats)).toBe(true)
  say(REST)
  chats.leaveRun('k', true)
  expect(isRun(chats)).toBe(true)
  type('and now?')
  expect(isRun(chats)).toBeUndefined()
})

test('what the user has asked before the end of a dispatch is known is not part of it', async () => {
  const { chats, type, say } = await opened()
  chats.send('k', 'work', 'run')
  say(REST)
  type('and now?')
  // Without a result it was, and its end is told elsewhere.
  chats.leaveRun('k', false)
  expect(isRun(chats)).toBe(true)
  chats.send('k', 'work', 'run')
  say(REST)
  type('and now?')
  chats.leaveRun('k', true)
  expect(isRun(chats)).toBeUndefined()
})

test('a question at the end of a dispatch counts only if it has no result, or the dispatch is over', async () => {
  const { chats, type, say, state } = await opened()
  chats.send('k', 'work', 'run')
  say(QUESTION, REST)
  expect(needsUser(state())).toBe(false)
  chats.setStuck('k', true)
  expect(needsUser(state())).toBe(true)
  type('go on')
  say({ ...QUESTION, id: 'u' }, REST)
  expect(needsUser(state())).toBe(false)
  chats.leaveRun('k', true)
  type('and now?')
  say({ ...QUESTION, id: 'v' }, REST)
  expect(needsUser(state())).toBe(true)
})
