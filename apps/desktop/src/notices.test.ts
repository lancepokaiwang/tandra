import { expect, test } from 'vitest'
import type { Local } from './agents'
import { newsOf } from './notices'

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
