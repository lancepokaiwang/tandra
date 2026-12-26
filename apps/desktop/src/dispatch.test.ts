import { mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, expect, test, vi } from 'vitest'
import type { Answer, Ask, ChatEvent, Claimed } from './api'
import { Chats, type ChatState, type Helper, START } from './chats'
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

test('a chat that is gone was closed', () => {
  expect(progressOf(undefined)).toEqual(failed('closed'))
})

afterEach(() => void vi.useRealTimers())

test('an old chat that does not react holds up the next attempt only for a while', async () => {
  vi.useFakeTimers()
  const claim = (attempts: number) =>
    ({ id: 40, project_id: 1, task_id: 7, kind: 'work', to: 'codex', status: 'running', attempts }) as Claimed
  const claims = [claim(1)]
  mockIPC((command) => {
    if (command === 'dispatch_claim') return claims.shift() ?? null
    if (command === 'dispatch_report') return claim(1)
    return 1
  })
  let runs: Claimed[] = []
  const runner = new Runner((now) => (runs = now), async () => {})
  runner.projects = [{ id: 1, name: 'one', path: 'one', exists: true, auto_dispatch: true }]
  const end = runner.start()
  await vi.advanceTimersByTimeAsync(0)
  const chats = new Chats(1)
  runner.begin(runs[0]!, () => {
    chats.open('chat 1', 'codex', null)
    chats.send('chat 1', 'go', 'start')
    return { chats, key: 'chat 1' }
  })
  claims.push(claim(2))
  await vi.advanceTimersByTimeAsync(5000)
  expect(chats.state('chat 1')!.stopped).toBe(true)
  expect(runs.map((run) => run.attempts)).not.toContain(2)
  await vi.advanceTimersByTimeAsync(5000)
  expect(runs.map((run) => run.attempts)).toEqual([2])
  end()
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
