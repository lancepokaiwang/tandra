import { expect, test } from 'vitest'
import { COLORS, layOut, type Row } from './graph'

/** `a: b c` is a commit with two parents. */
const rows = (...lines: string[]) =>
  layOut(
    lines.map((line) => {
      const [hash, parents = ''] = line.split(':')
      return { hash: hash!, parents: parents.split(' ').filter(Boolean) }
    }),
  )
const ends = (lines: Row['top']) => lines.map(({ from, to }) => `${from}-${to}`).join(' ')
const shape = (row: Row) => [row.column, ends(row.top), ends(row.bottom), ends(row.through)]

test('one branch is one line, which begins and ends at a commit', () => {
  const all = rows('c:b', 'b:a', 'a')
  expect(all.map(shape)).toEqual([
    [0, '', '0-0', ''],
    [0, '0-0', '0-0', ''],
    [0, '0-0', '', ''],
  ])
  expect(new Set(all.map(({ color }) => color)).size).toBe(1)
  expect(all.map(({ width }) => width)).toEqual([1, 1, 1])
})

test('a merged branch leaves the line and comes back to it', () => {
  const all = rows('m:b s', 's:a', 'b:a', 'a')
  expect(all.map(shape)).toEqual([
    [0, '', '0-0 0-1', ''],
    [1, '1-1', '1-1', '0-0'],
    [0, '0-0', '0-0', '1-1'],
    [0, '0-0 1-0', '', ''],
  ])
  expect(all[1]!.color).not.toBe(all[0]!.color)
  // The line of a merge has the colour of the branch that it goes to.
  expect(all[0]!.bottom[1]!.color).toBe(all[1]!.color)
  expect(all[3]!.top[1]!.color).toBe(all[1]!.color)
  expect(all.map(({ width }) => width)).toEqual([2, 2, 2, 2])
})

test('a merge of a commit that has a line already does not begin another', () => {
  const all = rows('x:a', 'm:b a', 'b:a', 'a')
  expect(shape(all[1]!)).toEqual([1, '', '1-1 1-0', '0-0'])
  expect(all[1]!.width).toBe(2)
})

test('three branches merge at once', () => {
  expect(shape(rows('m:a b c', 'c', 'b', 'a')[0]!)).toEqual([0, '', '0-0 0-1 0-2', ''])
})

test('a place that is free again is used by the next branch', () => {
  const all = rows('a:', 'x:y', 'z:y', 'y')
  expect(all.map(({ column }) => column)).toEqual([0, 0, 1, 0])
  expect(shape(all[0]!)).toEqual([0, '', '', ''])
})

test('lines side by side have different colours as long as there are enough', () => {
  // The main line stays, while other branches come and go beside it.
  const lines = Array.from({ length: 12 }, (_, i) => [`m${i}:m${i + 1} s${i}`, `s${i}:m${i + 1}`]).flat()
  for (const { color, through } of rows(...lines)) {
    const beside = through.map((line) => line.color)
    expect(new Set([color, ...beside]).size).toBe(beside.length + 1)
    expect(color).toBeLessThan(COLORS)
  }
})

test('with more lines than colours, a new line is not like those beside it', () => {
  const tips = Array.from({ length: 8 }, (_, i) => `t${i}:p${i}`)
  // The third place is free again, and the colour whose turn it is stands right of it.
  const last = rows(...tips, 'p2', 'new:q').at(-1)!
  expect(last.column).toBe(2)
  const beside = last.through.filter(({ from }) => from === 1 || from === 3)
  expect(beside).toHaveLength(2)
  expect(beside.map(({ color }) => color)).not.toContain(last.color)
})

test('a commit whose parents are not loaded keeps its line open', () => {
  expect(shape(rows('b:a').at(-1)!)).toEqual([0, '', '0-0', ''])
})

test('many branches share the last place', () => {
  const tips = Array.from({ length: 12 }, (_, i) => `t${i}:a`)
  const all = rows(...tips, 'a')
  expect(Math.max(...all.map(({ width }) => width))).toBe(8)
  for (const { column, top, bottom, through } of all) {
    for (const at of [column, ...[...top, ...bottom, ...through].flatMap(({ from, to }) => [from, to])]) expect(at).toBeLessThan(8)
  }
  // Lines on top of each other are drawn once.
  expect(all[11]!.through).toHaveLength(8)
  expect(all[12]!.top).toHaveLength(8)
})
