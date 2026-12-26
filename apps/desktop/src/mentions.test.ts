import { expect, test } from 'vitest'
import { compose, split } from './attachments'
import { complete, mentionAt, search, withFolders } from './mentions'

test('an @ after a space starts a mention, and one in a word does not', () => {
  expect(mentionAt('look at @src/ma', 15)).toEqual({ start: 8, query: 'src/ma' })
  expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
  expect(mentionAt('me@example.com', 14)).toBeNull()
  expect(mentionAt('@a.ts done', 10)).toBeNull()
  // Only what is before the cursor counts.
  expect(mentionAt('@abc', 2)).toEqual({ start: 0, query: 'a' })
})

test('the path takes the place of what was typed', () => {
  expect(complete('see @ma please', 4, 7, 'src/main.rs')).toEqual({ text: 'see @src/main.rs please', cursor: 17 })
  expect(complete('@my', 0, 3, 'my file.txt').text).toBe('@"my file.txt" ')
})

test('names count more than folders, and letters may be left out', () => {
  const paths = withFolders(['src/main.rs', 'main/other.ts', 'docs/domain.md', 'src/App.tsx'])
  expect(paths).toContain('src/')
  expect(search(paths, 'main')).toEqual(['main/', 'src/main.rs', 'docs/domain.md', 'main/other.ts'])
  expect(search(paths, 'sapp')).toEqual(['src/App.tsx'])
  expect(search(paths, 'zzz')).toEqual([])
  expect(search(paths, '', 2)).toHaveLength(2)
})

test('attached files are found again in the message', () => {
  const files = ['C:\\a b\\c.png', '/tmp/d.txt']
  expect(split(compose('look', files))).toEqual({ text: 'look', files })
  expect(split(compose('', files))).toEqual({ text: '', files })
  expect(split('Attached files: none')).toEqual({ text: 'Attached files: none', files: [] })
  expect(compose('just text', [])).toBe('just text')
})
