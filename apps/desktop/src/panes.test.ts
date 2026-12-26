import { expect, test } from 'vitest'
import { close, closeOthers, EMPTY, focus, forget, keep, open, openBehind, type Panes, type Shown, split } from './panes'

const file = (path: string): Shown => ({ type: 'file', path })
/** For example "a *b? | c": two sides, `*` is in front, `?` is not kept yet. */
const draw = (p: Panes) =>
  p.groups
    .map((g, i) =>
      g.tabs
        .map((tab) => {
          const name = tab.item.type === 'file' ? tab.item.path : tab.item.type
          return `${tab.key === g.current ? '*' : ''}${name}${tab.kept ? '' : '?'}`
        })
        .join(' ')
        .concat(i === p.focus && p.groups.length > 1 ? ' <' : ''),
    )
    .join(' | ')
const key = (p: Panes, name: string) =>
  p.groups.flatMap((g) => g.tabs).find((t) => t.item.type === 'file' && t.item.path === name)!.key

test('looking through files uses one tab, and keeping one makes room for more', () => {
  let p = open(EMPTY, file('a'))
  p = open(p, file('b'))
  expect(draw(p)).toBe('*b?')
  p = open(p, file('b'), true)
  p = open(p, file('c'))
  expect(draw(p)).toBe('b *c?')
  // Already open: only comes to the front.
  p = open(p, file('b'))
  expect(draw(p)).toBe('*b c?')
  p = open(p, file('d'))
  expect(draw(p)).toBe('b *d?')
  expect(draw(keep(p, 0, key(p, 'd')))).toBe('b *d')
})

test('closing shows the neighbor', () => {
  let p = EMPTY
  for (const name of ['a', 'b', 'c']) p = open(p, file(name), true)
  p = close(p, 0, key(p, 'c'))
  expect(draw(p)).toBe('a *b')
  p = close(p, 0, key(p, 'a'))
  expect(draw(p)).toBe('*b')
  p = close(p, 0, key(p, 'b'))
  expect(p).toEqual(EMPTY)
})

test('closing the others leaves one', () => {
  let p = EMPTY
  for (const name of ['a', 'b', 'c']) p = open(p, file(name), true)
  expect(draw(closeOthers(p, 0, key(p, 'b')))).toBe('*b')
})

test('a tab opens on the other side, and an empty side goes away', () => {
  let p = open(open(EMPTY, file('a'), true), file('b'), true)
  p = split(p, 0, key(p, 'a'))
  expect(draw(p)).toBe('a *b | *a <')
  // New files open where the user was last.
  p = open(p, file('c'), true)
  expect(draw(p)).toBe('a *b | a *c <')
  p = open(focus(p, 0), file('d'), true)
  expect(draw(p)).toBe('a b *d < | a *c')
  // There are never more than two sides.
  p = split(p, 1, key(p, 'c'))
  expect(draw(p)).toBe('a b d *c < | a *c')
  p = close(close(p, 1, key(p, 'a')), 1, key(p, 'c'))
  expect(draw(p)).toBe('a b d *c')
})

test('closing the whole left side moves the right one over', () => {
  let p = open(EMPTY, file('a'), true)
  p = open(split(p, 0, key(p, 'a')), file('b'), true)
  p = close(p, 0, key(p, 'a'))
  expect(draw(p)).toBe('a *b')
  expect(p.focus).toBe(0)
})

test('something that was deleted closes everywhere', () => {
  let p = open(EMPTY, file('a'), true)
  p = open(split(p, 0, key(p, 'a')), file('b'), true)
  expect(draw(forget(p, file('a')))).toBe('*b')
})

test('a file and its changes are two tabs', () => {
  let p = open(EMPTY, file('a'), true)
  p = open(p, { type: 'change', change: { path: 'a', old_path: null, kind: 'modified' } }, true)
  p = open(p, { type: 'change', change: { path: 'a', old_path: null, kind: 'deleted' } }, true)
  // The second one is the same change with news about it.
  expect(p.groups[0]!.tabs).toHaveLength(2)
  expect(p.groups[0]!.tabs[1]!.item).toMatchObject({ change: { kind: 'deleted' } })
})

test('a tab that opens behind leaves the one in front, and stays', () => {
  let p = openBehind(open(EMPTY, file('a')), file('b'))
  expect(draw(p)).toBe('*a? b')
  // Neither side comes to the front, and the next file does not replace it.
  p = openBehind(focus(split(p, 0, key(p, 'a')), 0), file('c'))
  expect(draw(p)).toBe('*a? b c < | *a')
  expect(draw(open(p, file('d')))).toBe('*d? b c < | *a')
  expect(openBehind(p, file('c'))).toBe(p)
})

test('a tab that opens behind nothing is shown', () => {
  expect(draw(openBehind(EMPTY, file('a')))).toBe('*a')
})
