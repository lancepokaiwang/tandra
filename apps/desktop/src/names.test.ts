import { expect, test } from 'vitest'
import { marks } from './names'

const project = (id: number, name: string, path: string) => ({ id, name, path, exists: true, auto_dispatch: false })

test('only projects with the same name are marked, with the shortest path that differs', () => {
  const found = marks([
    project(5, 'web', 'C:\\work\\server\\web'),
    project(2, 'web', 'C:\\work\\client\\web'),
    project(3, 'api', 'C:\\work\\api'),
  ])
  expect(found.get(5)).toEqual({ where: 'server/web', number: 2 })
  expect(found.get(2)).toEqual({ where: 'client/web', number: 1 })
  expect(found.has(3)).toBe(false)
})

test('more folders are shown if the ones above have the same name too', () => {
  const found = marks([project(1, 'web', '/a/app/web'), project(2, 'web', '/b/app/web'), project(3, 'Web', '/c/web')])
  expect([1, 2, 3].map((id) => found.get(id)!.where)).toEqual(['a/app/web', 'b/app/web', 'c/web'])
})

test('a path that is the end of another one is shown whole', () => {
  const found = marks([project(1, 'web', '/web'), project(2, 'web', '/client/web')])
  expect(found.get(1)!.where).toBe('web')
  expect(found.get(2)!.where).toBe('client/web')
})
