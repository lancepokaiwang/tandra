import { expect, test } from 'vitest'
import { findCommands, slashAt } from './slash'

test('a command is only looked for in the first word', () => {
  expect(slashAt('/go', 3)).toBe('go')
  expect(slashAt('/', 1)).toBe('')
  expect(slashAt('/goal fix', 9)).toBeNull()
  expect(slashAt('a /go', 5)).toBeNull()
  expect(slashAt('/goal', 0)).toBeNull()
})

const of = (name: string, skill = false) => ({ name, description: null, hint: null, skill })
const ALL = [
  of('superpowers:requesting-code-review', true), of('pdf:pdf', true), of('usage'), of('code-review'), of('review'),
  of('plan'), of('compact'), of('persistent'), of('goal'),
]
const names = (query: string) => findCommands(ALL, query).map(({ name }) => name)

test('what all tools have comes first, and skills come last', () => {
  expect(names('')).toEqual([
    'goal', 'persistent', 'compact', 'plan', 'review', 'code-review', 'usage', 'superpowers:requesting-code-review', 'pdf:pdf',
  ])
})

test('a command is found by its beginning first', () => {
  expect(names('rev')).toEqual(['review', 'code-review', 'superpowers:requesting-code-review'])
  expect(names('PDF')).toEqual(['pdf:pdf'])
  expect(names('usr/bin')).toEqual([])
})
