import { expect, test } from 'vitest'
import { highlight } from './highlight'

test('text from the file cannot become markup', () => {
  expect(highlight('a.html', '<img src=x onerror=alert(1)>')).not.toContain('<img')
  expect(highlight('a.md', '<script>x</script>')).not.toContain('<script')
})

test('content that would block the window stays plain', () => {
  expect(highlight('a.json', '[1],'.repeat(40_000))).toBeNull()
  expect(highlight('a.js', 'x'.repeat(10_000))).toBeNull()
  expect(highlight('a.unknown', 'let x')).toBeNull()
})
