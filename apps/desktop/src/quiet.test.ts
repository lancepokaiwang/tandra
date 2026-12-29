import { expect, test } from 'vitest'
import { isQuiet, LONGEST, quietFor, readQuiet } from './quiet'

const NOW = 1_800_000_000_000
const MINUTE = 60_000

test('it is quiet until the end, and not longer', () => {
  const quiet = quietFor(30, NOW)
  expect(quiet).toBe(NOW + 30 * MINUTE)
  expect(isQuiet(quiet, NOW + 30 * MINUTE - 1)).toBe(true)
  expect(isQuiet(quiet, NOW + 30 * MINUTE)).toBe(false)
  expect(isQuiet('always', NOW * 2)).toBe(true)
  expect(isQuiet(null, NOW)).toBe(false)
})

test('a time of the user stays within the limits', () => {
  expect(quietFor(0, NOW)).toBe(NOW + MINUTE)
  expect(quietFor(10 * LONGEST, NOW)).toBe(NOW + LONGEST * MINUTE)
})

test.each([
  ['always', 'always'],
  [NOW + MINUTE, NOW + MINUTE],
  [NOW, null],
  [NOW - 1, null],
  // Such a time was never chosen: it would silence Tandra for years.
  [NOW + (LONGEST + 1) * MINUTE, null],
  [Number.NaN, null],
  ['soon', null],
  [undefined, null],
])('reads %j as %j', (saved, quiet) => expect(readQuiet(saved, NOW)).toBe(quiet))
