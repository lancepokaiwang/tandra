import { expect, test } from 'vitest'
import type { Item } from './chats'
import { beginOf } from './steps'

const step = (id: string) => ({ kind: 'tool', id, title: id, detail: null, output: null, state: 'done' }) as Item
const said = (id: string) => ({ kind: 'text', id, role: 'agent', text: id }) as Item

test('steps that belong together are not cut apart where the list begins', () => {
  const items = [said('a'), step('b'), step('c'), step('d'), said('e')]
  expect(beginOf(items, [], 3)).toBe(1)
  expect(beginOf(items, [], 1)).toBe(1)
  expect(beginOf(items, [], 4)).toBe(4)
  expect(beginOf(items, [], 0)).toBe(0)
  expect(beginOf([], [], 0)).toBe(0)
})
