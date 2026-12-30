import { mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, expect, test, vi } from 'vitest'
import type { Answer, Ask, ChatEvent, Claimed, Progress } from './api'
import { Chats, type ChatState, type Helper, needsUser, START } from './chats'
import { progressOf, Runner } from './dispatch'

const ask: Ask = { id: 'q', helper: null, title: 'command', detail: 'rm x', choices: ['allow', 'deny'], always: [], questions: [] }
const helper = (state: Helper['state']): Helper => ({
  id: 'h', parent: null, kind: 'agent', title: null, tool: null, state, note: null, canStop: true, inside: START,
})
const failed = (reason: string) => ({ state: 'failed', reason })

test.each<[string, Partial<ChatState>, object]>([
  ['a chat that has ended', { closed: true }, failed('closed')],
  ['a chat that ended with an error', { closed: true, failure: 'exit code 1' }, failed('exit code 1')],
  ['an error of the backend', { failure: { code: 'store', detail: 'disk full' } }, failed('disk full')],
  ['any other error', { failure: new Error('no network') }, failed('no network')],
  ['a failure with a question left', { failure: 'no', asks: [ask] }, failed('no')],
  ['a problem beside a turn', { error: 'no', busy: true }, { state: 'working' }],
  ['a problem while nothing happens', { error: 'no' }, { state: 'rested' }],
  ['a turn that the user has stopped', { stopped: true, busy: true, asks: [ask] }, failed('stopped')],
  ['a question', { busy: true, asks: [ask] }, { state: 'asking' }],
  ['a turn', { busy: true }, { state: 'working' }],
  ['a helper that goes on after the turn', { helpers: [helper('running')] }, { state: 'working' }],
  ['a helper that is done', { helpers: [helper('done')] }, { state: 'rested' }],
  ['the end of a turn', {}, { state: 'rested' }],
])('%s is reported as what it is', (_, state, expected) => {
  expect(progressOf({ ...START, ...state })).toEqual(expected)
})

test('a chat that is gone was stopped by the user', () => {
  expect(progressOf(undefined)).toEqual(failed('stopped'))
})

afterEach(() => void vi.useRealTimers())

const claim = (more: Partial<Claimed> = {}) =>
  ({ id: 40, project_id: 1, task_id: 7, kind: 'work', to: 'codex', status: 'running', attempts: 1, ...more }) as Claimed

/** A runner with a stand-in for the view of a project, which starts each run in a chat of its own. */
const setUp = async (answers: Record<string, (args: Record<string, unknown>) => unknown> = {}) => {
  vi.useFakeTimers()
  const calls: string[] = []
  const reports: string[] = []
  const claims: Claimed[] = [claim()]
  const channels: ((events: ChatEvent[]) => void)[] = []
  mockIPC((command, input) => {
    const args = input as Record<string, unknown>
    if (command.startsWith('chat_')) calls.push(command)
    if (command === 'chat_open') channels.push((args.events as { onmessage: (events: ChatEvent[]) => void }).onmessage)
    const progress = args?.progress as Progress
    if (command === 'dispatch_report') {
      reports.push(`${args.attempt} ${progress.state === 'failed' ? progress.reason : progress.state}`)
    }
    const answer = answers[command]
    if (answer) return answer(args)
    if (command === 'dispatch_claim') return claims.shift() ?? null
    if (command === 'dispatch_report') return claim({ status: progress.state === 'failed' ? 'failed' : 'running' })
    return channels.length
  })
  const errors: unknown[] = []
  const over: unknown[] = []
  const chats = new Chats(1)
  let started = 0
  const runner: Runner = new Runner({
    onRuns: (runs) => {
      for (const run of runs) {
        runner.begin(run, () => {
          const key = `chat ${++started}`
          chats.open(key, 'codex', null)
          chats.send(key, 'go', 'start')
          return { chats, key }
        })
      }
    },
    reload: async () => {},
    onError: (error) => errors.push(error),
    onOver: (run, { status, accepted }) => over.push([run.id, status, accepted]),
  })
  runner.projects = [{ id: 1, name: 'one', path: 'one', exists: true, auto_dispatch: true }]
  const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  runner.start()
  await wait()
  return { answers, calls, reports, claims, errors, over, chats, runner, wait, round: () => wait(5000), say: (...events: ChatEvent[]) => channels.at(-1)!(events) }
}
/** An answer that comes when it is told to. */
const later = () => {
  let settle = { resolve: () => {}, reject: (_: unknown) => {} }
  const answer = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
  return { answer: () => answer, ...settle, resolve: () => settle.resolve(), reject: (error: unknown) => settle.reject(error) }
}
const HELPER: ChatEvent = { type: 'helper', id: 'h', parent: null, kind: 'agent', title: null, tool: null, state: 'running', note: null, can_stop: false }
const IDLE: ChatEvent = { type: 'idle', error: null }

test.each<[string, (app: Awaited<ReturnType<typeof setUp>>) => void]>([
  ['is busy', () => {}],
  ['has only a helper at work', ({ say }) => say(HELPER, IDLE)],
  ['has nothing to do', ({ say }) => say(IDLE)],
  ['has failed and was opened again', ({ chats, say }) => {
    say({ type: 'closed', error: 'exit code 1' })
    chats.reopen('chat 1')
  }],
])('a new attempt starts when the tool of the old chat has ended, which %s', async (_, prepare) => {
  const close = later()
  const app = await setUp()
  prepare(app)
  await app.wait()
  app.answers.chat_close = close.answer
  const opened = app.calls.filter((c) => c === 'chat_open').length
  app.claims.push(claim({ attempts: 2 }), claim({ id: 50, to: 'claude-code' }))
  await app.round()
  await app.round()
  // Only the run of the other agent has started in the meantime.
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(opened + 1)
  expect(app.chats.state('chat 1')).toMatchObject({ closed: true, busy: false })
  close.resolve()
  await app.wait()
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(opened + 2)
  await app.round()
  expect(new Set(app.reports.filter((said) => said.startsWith('2')))).toEqual(new Set(['2 working']))
})

test.each([
  ['whose folder is missing', 1, 0],
  ['that is not in the list', 9, 1],
])('for a run in a project %s the list is loaded again at most once', async (_, project_id, loads) => {
  vi.useFakeTimers()
  const claims = [claim({ project_id })]
  const failures: unknown[] = []
  mockIPC((command, args) => {
    if (command === 'dispatch_claim') return claims.shift() ?? null
    failures.push((args as { progress: Progress }).progress)
    // The report does not arrive, so the run stays for the next rounds.
    throw new Error('offline')
  })
  const reload = vi.fn(async () => {})
  const runner = new Runner({ onRuns: () => {}, reload, onError: () => {}, onOver: () => {} })
  runner.projects = [{ id: 1, name: 'one', path: 'one', exists: false, auto_dispatch: true }]
  const stop = runner.start()
  for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(5000)
  stop()
  expect(reload).toHaveBeenCalledTimes(loads)
  expect(failures.at(-1)).toEqual(failed('no_folder'))
})

test('a new attempt also waits for a chat whose tab was closed', async () => {
  const close = later()
  const app = await setUp({ chat_close: close.answer })
  app.chats.close('chat 1')
  await app.wait()
  app.claims.push(claim({ attempts: 2 }))
  await app.round()
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(1)
  close.resolve()
  await app.wait()
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(2)
})

test('a new attempt fails if the old tool cannot be ended, and the one after that tries again', async () => {
  const app = await setUp({
    chat_close: () => {
      throw { code: 'chat', detail: 'access denied' }
    },
  })
  app.claims.push(claim({ attempts: 2 }))
  await app.round()
  await app.round()
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(1)
  expect(app.reports.filter((said) => said.startsWith('2'))).toEqual(['2 access denied'])
  delete app.answers.chat_close
  app.claims.push(claim({ attempts: 3 }))
  await app.round()
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(2)
})

test('a new attempt that waits for the old tool can be stopped', async () => {
  const app = await setUp({ chat_close: later().answer })
  app.claims.push(claim({ attempts: 2 }))
  await app.round()
  await app.runner.stop(40)
  await app.round()
  expect(app.reports.at(-1)).toBe('2 stopped')
  expect(app.calls.filter((c) => c === 'chat_open')).toHaveLength(1)
})

test('the message of a chat that is stopped while it opens is never sent', async () => {
  const open = later()
  const app = await setUp({ chat_open: open.answer })
  const stopped = app.runner.stop(40)
  await app.wait()
  open.resolve()
  await stopped
  expect(app.calls).toEqual(['chat_open', 'chat_close'])
  expect(app.reports).toEqual(['1 working', '1 stopped'])
})

test('a chat that is busy although it was stopped is ended, and can be tried again', async () => {
  const report = later()
  const app = await setUp()
  // The stop comes while an earlier report is under way.
  app.answers.dispatch_report = report.answer
  app.say(IDLE)
  app.chats.interrupt('chat 1')
  app.say({ type: 'working' })
  expect(app.chats.state('chat 1')).toMatchObject({ busy: true, stopped: true })
  const stopped = app.runner.stop(40)
  await app.wait()
  expect(app.calls.filter((c) => c === 'chat_close')).toHaveLength(1)
  delete app.answers.dispatch_report
  report.reject(new Error('database is locked'))
  await stopped
  expect(app.reports.at(-1)).toBe('1 stopped')
  app.claims.push(claim({ attempts: 2 }))
  await app.round()
  expect(app.calls.filter((c) => c === 'chat_close')).toHaveLength(1)
  expect(app.calls.at(-2)).toBe('chat_open')
  expect(app.reports.at(-1)).toBe('2 working')
})

test('a stop that cannot be reported says so, is reported later, and leaves a reopened chat alone', async () => {
  const app = await setUp()
  app.answers.dispatch_report = () => {
    throw new Error('database is locked')
  }
  await expect(app.runner.stop(40)).rejects.toThrow('database is locked')
  app.chats.reopen('chat 1')
  await app.round()
  delete app.answers.dispatch_report
  await app.round()
  await app.round()
  expect(app.reports).toEqual(['1 working', '1 stopped', '1 stopped', '1 stopped'])
  expect(app.calls.filter((c) => c === 'chat_close')).toHaveLength(1)
  expect(app.chats.state('chat 1')!.closed).toBe(false)
})

test('claims that fail are shown after the third time in a row, once', async () => {
  const app = await setUp()
  const fail = () => {
    throw new Error('database is locked')
  }
  app.answers.dispatch_claim = fail
  await app.round()
  await app.round()
  expect(app.errors).toEqual([])
  await app.round()
  await app.round()
  expect(app.errors).toHaveLength(1)
  delete app.answers.dispatch_claim
  await app.round()
  app.answers.dispatch_claim = fail
  await app.round()
  await app.round()
  expect(app.errors).toHaveLength(1)
  await app.round()
  expect(app.errors).toHaveLength(2)
})

test('a chat that is gone is forgotten, and one that is still there is not', async () => {
  const app = await setUp()
  app.say({ type: 'idle', error: 'limit reached' })
  await app.round()
  expect(app.runner['places'].size).toBe(1)
  app.chats.keepOnly([])
  await app.round()
  expect(app.runner['places'].size).toBe(0)
})

/** A chat in the middle of its first turn, in which these commands fail. */
const working = async (...broken: string[]) => {
  let say = (_: ChatEvent[]) => {}
  mockIPC((command, args) => {
    if (broken.includes(command)) throw { code: 'store', detail: `${command} failed` }
    if (command === 'chat_open') {
      const { events } = args as { events: { onmessage: (events: ChatEvent[]) => void } }
      say = (said) => events.onmessage(said)
    }
    return 1
  })
  const chats = new Chats(1)
  chats.open('c', 'codex', null)
  chats.send('c', 'go', 'start')
  await settled()
  return { chats, say: (...events: ChatEvent[]) => say(events), progress: () => progressOf(chats.state('c')) }
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

test('problems beside the turn are shown, but do not fail the run', async () => {
  const { chats, say, progress } = await working('chat_set', 'chat_prepare', 'chat_answer')
  const beside = [
    () => say({ type: 'problem', error: 'not allowed' }),
    () => chats.set('c', 'model', 'big'),
    () => chats.prepare('c'),
    () => chats.answer('c', 'q', {} as Answer),
    () => chats.report('c', 'nobody takes over'),
  ]
  for (const state of ['working', 'rested']) {
    for (const cause of beside) {
      chats.report('c', undefined)
      cause()
      await settled()
      expect(chats.state('c')!.error).toBeDefined()
      expect(progress()).toEqual({ state })
    }
    say({ type: 'idle', error: null })
  }
})

test('a turn that ends with an error fails, until the next message', async () => {
  const { chats, say, progress } = await working()
  say({ type: 'idle', error: 'limit reached' })
  expect(progress()).toEqual(failed('limit reached'))
  expect(chats.state('c')!.error).toBe('limit reached')
  chats.send('c', 'again')
  expect(progress()).toEqual({ state: 'working' })
  say({ type: 'closed', error: 'exit code 1' })
  expect(progress()).toEqual(failed('exit code 1'))
})

test.each(['chat_send', 'chat_open'])('a rejected %s fails with its text', async (command) => {
  const { progress } = await working(command)
  expect(progress()).toEqual(failed(`${command} failed`))
})

const READY: ChatEvent = { type: 'ready', conversation: 'worker', model: null }

test('the conversation of a run is noted once it is known', async () => {
  const links: unknown[] = []
  const app = await setUp({ dispatch_link: (link) => void links.push(link) })
  app.say({ type: 'ready', conversation: null, model: null })
  expect(links).toEqual([])
  app.say(READY)
  app.say({ type: 'working' })
  await app.round()
  expect(links).toEqual([{ projectId: 1, id: 40, attempt: 1, conversation: 'worker' }])
})

test('a conversation that could not be noted is tried again, and does not disturb the run', async () => {
  let tries = 0
  const app = await setUp({
    dispatch_link: () => {
      if (++tries === 1) throw new Error('database is locked')
      return null
    },
  })
  app.say(READY)
  await app.round()
  await app.round()
  expect(tries).toBe(2)
  expect(new Set(app.reports)).toEqual(new Set(['1 working']))
  expect(app.errors).toEqual([])
})

test('a run that rests without a result needs the user, until it goes on', async () => {
  const app = await setUp()
  const needs = () => needsUser(app.chats.state('chat 1')!)
  app.answers.dispatch_report = (args) =>
    claim({ status: (args.progress as Progress).state === 'rested' ? 'waiting' : 'running' })
  app.say(IDLE)
  await app.wait()
  expect(needs()).toBe(true)
  app.chats.send('chat 1', 'go on')
  expect(needs()).toBe(false)
})

test('a run that rests with its result needs nobody', async () => {
  const app = await setUp()
  app.answers.dispatch_report = () => claim({ status: 'finished' })
  app.say(IDLE)
  await app.wait()
  expect(needsUser(app.chats.state('chat 1')!)).toBe(false)
})

test('an answer that comes when the run goes on again says nothing', async () => {
  const report = later()
  const app = await setUp()
  app.answers.dispatch_report = () => report.answer().then(() => claim({ status: 'waiting' }))
  app.say(IDLE)
  app.say({ type: 'working' })
  report.resolve()
  await app.wait()
  expect(needsUser(app.chats.state('chat 1')!)).toBe(false)
})

test.each<[string, Partial<Claimed> | null, unknown[]]>([
  ['with a result', { status: 'finished', accepted: null }, [[40, 'finished', null]]],
  ['with work that goes back', { status: 'finished', accepted: false }, [[40, 'finished', false]]],
  ['without a result', { status: 'waiting' }, []],
  ['with a failure', { status: 'failed' }, [[40, 'failed', undefined]]],
  ['and belongs to somebody else', null, []],
])('a run that rests %s is told as over only once, if it is', async (_, answer, expected) => {
  const app = await setUp()
  app.answers.dispatch_report = ({ progress }) =>
    (progress as Progress).state === 'rested' ? answer && claim(answer) : claim()
  app.say(IDLE)
  await app.round()
  await app.round()
  expect(app.over).toEqual(expected)
})
