import { mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, expect, test, vi } from 'vitest'
import type { Ask, Claimed } from './api'
import { Chats, type ChatState, type Helper, START } from './chats'
import { progressOf, Runner } from './dispatch'

const ask: Ask = { id: 'q', helper: null, title: 'command', detail: 'rm x', choices: ['allow', 'deny'], always: [], questions: [] }
const helper = (state: Helper['state']): Helper => ({
  id: 'h', parent: null, kind: 'agent', title: null, tool: null, state, note: null, canStop: true, inside: START,
})
const failed = (reason: string) => ({ state: 'failed', reason })

test.each<[string, Partial<ChatState>, object]>([
  ['a chat that has ended', { closed: true }, failed('closed')],
  ['a chat that ended with an error', { closed: true, error: 'exit code 1' }, failed('exit code 1')],
  ['an error of the backend', { error: { code: 'store', detail: 'disk full' } }, failed('disk full')],
  ['any other error', { error: new Error('no network') }, failed('no network')],
  ['an error in a turn that goes on', { error: 'no', busy: true, asks: [ask] }, failed('no')],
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
  const runner = new Runner((now) => (runs = now))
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
