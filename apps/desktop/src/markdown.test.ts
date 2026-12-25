import { expect, test } from 'vitest'
import { renderMarkdown, resolveLink } from './markdown'

test('links are resolved from the folder of the file', () => {
  expect(resolveLink('docs/a.md', 'b.md#part')).toBe('docs/b.md')
  expect(resolveLink('docs/a.md', './img/../c%20d.png?raw=1')).toBe('docs/c d.png')
  expect(resolveLink('docs/a.md', '/README.md')).toBe('README.md')
  expect(resolveLink('docs/a.md', '../../secret')).toBe('../secret')
  expect(resolveLink('a.md', '100%.md')).toBe('100%.md')
})

test('a file cannot bring HTML, scripts or requests of its own', () => {
  const html = renderMarkdown(
    '<img src=x onerror=a()>\n\n[a](javascript:b) ![x" onerror="c](data:text/html,d)\n\n![](https://e.com/f.png)\n\n```js\n"</code><script>"\n```',
  )
  const page = new DOMParser().parseFromString(html, 'text/html')
  expect(page.querySelectorAll('script, img, [onerror], a')).toHaveLength(0)
})

test('headings can be linked to', () => {
  const page = new DOMParser().parseFromString(renderMarkdown('# A b!\n# A b\n# 安裝 指南'), 'text/html')
  expect([...page.querySelectorAll('h1')].map((h) => h.id)).toEqual(['a-b', 'a-b-1', '安裝-指南'])
})
