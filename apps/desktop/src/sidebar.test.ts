import { expect, test } from 'vitest'
import { arrange, change, dissolve, type Entry, flat, intoNew, move, PLACES, readShown, readTree, step, takeOut } from './sidebar'

const folder = (id: string, ...projects: number[]) => ({ id, name: id.toUpperCase(), open: true, projects })
const TREE: Entry[] = [1, folder('a', 2, 3), 4, folder('b')]

test('each project is there exactly once, whatever was saved', () => {
  expect(readTree('nonsense')).toEqual([])
  const saved = readTree([1, 1, null, 'x', { id: 'a', name: 'A', projects: [2, 1, 'y', 9] }, { id: 'a', name: 'twice', projects: [3] }, { name: 'no id' }])
  expect(arrange(saved, [1, 2, 3, 4])).toEqual([1, { id: 'a', name: 'A', open: true, projects: [2] }, 3, 4])
  expect(flat(TREE)).toEqual([1, 2, 3, 4])
})

test.each<[string, string, Parameters<typeof move>[2], Entry[]]>([
  ['down', 'project 1', { key: 'project 4', where: 'after' }, [folder('a', 2, 3), 4, 1, folder('b')]],
  ['into a folder', 'project 1', { key: 'folder b', where: 'into' }, [folder('a', 2, 3), 4, folder('b', 1)]],
  ['between those of a folder', 'project 1', { key: 'project 3', where: 'before' }, [folder('a', 2, 1, 3), 4, folder('b')]],
  ['out of a folder', 'project 2', { key: 'project 1', where: 'before' }, [2, 1, folder('a', 3), 4, folder('b')]],
  ['a folder', 'folder b', { key: 'project 1', where: 'before' }, [folder('b'), 1, folder('a', 2, 3), 4]],
  ['a folder over a project in another one', 'folder b', { key: 'project 3', where: 'before' }, [1, folder('b'), folder('a', 2, 3), 4]],
  ['a folder never into another one', 'folder b', { key: 'folder a', where: 'into' }, TREE],
  ['onto itself', 'project 1', { key: 'project 1', where: 'after' }, TREE],
  ['to one that is gone', 'project 1', { key: 'project 8', where: 'after' }, TREE],
])('moves %s', (_, key, spot, result) => {
  expect(move(TREE, key, spot)).toEqual(result)
})

test('a step stays among the neighbours, and ends at the edge', () => {
  expect(step(TREE, 'project 4', -1)).toEqual([1, 4, folder('a', 2, 3), folder('b')])
  expect(step(TREE, 'project 2', 1)).toEqual([1, folder('a', 3, 2), 4, folder('b')])
  expect(step(TREE, 'project 3', 1)).toBeNull()
  expect(step(TREE, 'project 1', -1)).toBeNull()
})

test('folders are made, changed and dissolved without losing a project', () => {
  const made = intoNew(TREE, 'New', 2)
  expect(made).toMatchObject([1, { projects: [3] }, { name: 'New', open: true, projects: [2] }, 4, { id: 'b' }])
  expect(intoNew(TREE, 'New').at(-1)).toMatchObject({ name: 'New', projects: [] })
  expect(change(TREE, 'a', { name: 'Work', open: false })[1]).toEqual({ id: 'a', name: 'Work', open: false, projects: [2, 3] })
  expect(dissolve(TREE, 'a')).toEqual([1, 2, 3, 4, folder('b')])
  expect(takeOut(TREE, 3)).toEqual([1, folder('a', 2), 3, 4, folder('b')])
})

test('each place is there once, also one of a later version', () => {
  const ids = (saved: unknown) => readShown(PLACES, saved).map(({ id }) => id)
  expect(ids(undefined)).toEqual(['overview', 'report', 'schedules', 'chats', 'notices', 'search'])
  expect(ids([{ id: 'search' }, { id: 'gone' }, { id: 'search' }])).toEqual(['search', 'overview', 'report', 'schedules', 'chats', 'notices'])
  expect(readShown(PLACES, [{ id: 'report', hidden: true }])[0]).toEqual({ id: 'report', hidden: true })
})
