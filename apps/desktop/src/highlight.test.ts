import { expect, test } from 'vitest'
import { parseDiff } from './diff'
import { highlight, highlightDiff } from './highlight'

test('text from the file cannot become markup', () => {
  expect(highlight('a.html', '<img src=x onerror=alert(1)>')).not.toContain('<img')
  expect(highlight('a.md', '<script>x</script>')).not.toContain('<script')
})

test('content that would block the window stays plain', () => {
  expect(highlight('a.json', '[1],'.repeat(40_000))).toBeNull()
  expect(highlight('a.js', 'x'.repeat(10_000))).toBeNull()
  expect(highlight('a.unknown', 'let x')).toBeNull()
})

const textOf = (html: string) => Object.assign(document.createElement('div'), { innerHTML: html }).textContent
const DIFF = [
  '@@ -1,4 +1,4 @@ class A {',
  ' /* one',
  '-   two */ let a = "<b>"',
  '+   three',
  '+   four */ let a = 1',
  ' let b = `x',
  '-y`',
  '\\ No newline at end of file',
].join('\n')

test('each line of a change has its own colours, also inside a comment of many lines', () => {
  const lines = parseDiff(DIFF)
  const html = highlightDiff('src/a.ts', lines)
  expect(html).toHaveLength(lines.length)
  // Only the lines of the file are code.
  expect([html[0], html.at(-1)]).toEqual([undefined, undefined])
  lines.forEach((line, i) => html[i] !== undefined && expect(textOf(html[i]!)).toBe(line.text))
  expect(html.slice(1, 6).every((one) => one !== undefined)).toBe(true)
  for (const at of [1, 2, 3]) expect(html[at]).toMatch(/^<span class="hljs-comment">/)
  // The old line ends the comment, and the new one does not.
  expect(html[2]).toContain('hljs-keyword')
  expect(html[3]).not.toContain('hljs-keyword')
  expect(html[2]).not.toContain('<b>')
  for (const one of html) expect(one?.match(/<span/g)?.length).toBe(one?.match(/<\/span>/g)?.length)
})

test('the lines of files from Windows stay single', () => {
  const html = highlightDiff('a.ts', parseDiff('@@ -1,2 +1,2 @@\n-let a\r\n+let b\r\n let c\r\n'))
  expect(html.slice(1).map((one) => textOf(one!))).toEqual(['let a', 'let b', 'let c'])
})

test('changes that are long, or of unknown languages, stay plain', () => {
  const long = `@@ -0,0 +1,9000 @@\n${'+let a = 1234\n'.repeat(9000)}`
  expect(highlightDiff('a.ts', parseDiff(long)).every((one) => one === undefined)).toBe(true)
  expect(highlightDiff('a.unknown', parseDiff(DIFF)).every((one) => one === undefined)).toBe(true)
})
