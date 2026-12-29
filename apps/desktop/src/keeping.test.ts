import { beforeEach, expect, test, vi } from 'vitest'
import { ChatDrafts } from './chatDrafts'
import { Drafts } from './drafts'

beforeEach(() => localStorage.clear())
const text = (draft: string) => ({ tool: 'codex' as const, draft, files: [], queue: [] })

test('a window does not take away what another one has written in a chat', () => {
  const [one, two] = [new ChatDrafts(1), new ChatDrafts(1)]
  one.put('codex a', text('from one'))
  one.keep()
  two.put('codex b', text('from two'))
  two.keep()
  // It has nothing new, but is closed, too.
  one.keep()
  const all = new ChatDrafts(1)
  expect([all.get('codex a')?.draft, all.get('codex b')?.draft]).toEqual(['from one', 'from two'])
})

test('a text that was sent does not come back from another window', () => {
  const one = new ChatDrafts(1)
  one.put('codex a', text('old'))
  one.keep()
  const two = new ChatDrafts(1)
  one.put('codex a', text(''))
  one.keep()
  two.keep()
  expect(localStorage.getItem('tandra.chats.1')).toBeNull()
})

test('a new chat does not get the number of one in another window', () => {
  const [one, two] = [new ChatDrafts(1), new ChatDrafts(1)]
  one.put('chat 4', text('mine'))
  one.keep()
  expect(two.last()).toBe(4)
})

test('a window does not take away the changed files of another one', () => {
  const [one, two] = [new Drafts(1), new Drafts(1)]
  one.edit('a.txt', 'new a', 'a')
  one.keep()
  two.edit('b.txt', 'new b', 'b')
  two.keep()
  one.keep()
  expect(new Drafts(1).dirty()).toEqual(['a.txt', 'b.txt'])
  one.drop('a.txt')
  one.keep()
  two.keep()
  expect(new Drafts(1).dirty()).toEqual(['b.txt'])
})

test('what did not fit is written down the next time', () => {
  const one = new ChatDrafts(1)
  one.put('codex a', text('mine'))
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('full')
  })
  one.keep()
  full.mockRestore()
  one.keep()
  expect(new ChatDrafts(1).get('codex a')?.draft).toBe('mine')
})
