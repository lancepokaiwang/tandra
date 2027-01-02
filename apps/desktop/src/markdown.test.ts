import { expect, test } from 'vitest'
import { insideProject, localPath, renderMarkdown, resolveLink, pathInProject } from './markdown'

test('links are resolved from the folder of the file', () => {
  expect(resolveLink('docs/a.md', 'b.md#part')).toBe('docs/b.md')
  expect(resolveLink('docs/a.md', './img/../c%20d.png?raw=1')).toBe('docs/c d.png')
  expect(resolveLink('docs/a.md', '/README.md')).toBe('README.md')
  expect(resolveLink('docs/a.md', '../../secret')).toBe('../secret')
  expect(resolveLink('a.md', '100%.md')).toBe('100%.md')
})

test('links of agents lead into the project', () => {
  const root = 'C:\\work\\my app'
  const path = (link: string) => resolveLink('', insideProject(root, link))
  expect(path('c:/work/my%20app/src/a.ts:12')).toBe('src/a.ts')
  expect(path('/C:/work/my app/src/a.ts#L3')).toBe('src/a.ts')
  expect(path('src/a.ts:12:4')).toBe('src/a.ts')
  expect(insideProject('/home/me', '/home/me/b.md')).toBe('b.md')
  expect(insideProject(root, 'https://example.com:80')).toBe('https://example.com:80')
  expect(insideProject(root, 'C:/other/x.md')).toBe('C:/other/x.md')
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

test('names of files in a conversation become links, and other words do not', () => {
  const links = (text: string) =>
    [...renderMarkdown(text, true).matchAll(/<a href="([^"]*)"/g)].map((found) => found[1])
  expect(links('See `src/main.rs:12` and `package.json`.')).toEqual(['src/main.rs:12', 'package.json'])
  expect(links('The picture is at C:\\work\\out\\shot.png now')).toEqual(['C:/work/out/shot.png'])
  expect(links('請看docs/說明.md，還有 a/b.ts。')).toEqual(['docs/說明.md', 'a/b.ts'])
  expect(links('`C:\\My Files\\a b.pdf`')).toHaveLength(1)
  expect(links('`console.log` and `a = b/c` and e.g. and/or 1.2/3.4 and `npm run x`')).toEqual([])
  expect(links('[here](src/a.ts) and https://example.com/a.md')).toEqual(['src/a.ts', 'https://example.com/a.md'])
  expect(renderMarkdown('`src/main.rs`')).not.toContain('<a')
})

test('a link can name a file outside of the project', () => {
  const href = /href="([^"]*)"/.exec(renderMarkdown('[x](file:///C:/a%20b/c.png)'))![1]!
  expect(localPath(href)).toBe('C:/a b/c.png')
  expect(localPath('C:%5Ca%5Cb.png')).toBe('C:\\a\\b.png')
  expect(localPath('/home/me/a.txt:12')).toBe('/home/me/a.txt')
  for (const link of ['https://example.com/a.png', '//example.com/a', 'src/a.ts', 'mailto:a@b.c']) {
    expect(localPath(link)).toBeNull()
  }
  expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('<a')
})

test('finds the files of the project that an agent names', () => {
  const of = (file: string) => pathInProject('C:\\work\\one', file)
  expect(of('src\\a.ts')).toBe('src/a.ts')
  expect(of('c:/Work/One/src/a.ts')).toBe('src/a.ts')
  expect(of('src/a.ts:12')).toBe('src/a.ts')
  expect(of('src/a.ts:12:3')).toBe('src/a.ts')
  for (const no of ['src/', 'C:\\work\\one', 'file:///C:/work/one/a.ts', 'https://example.com/a.ts', '../a.ts', 'src/*.ts', '/etc/a', 'D:\\a.ts', '']) {
    expect(of(no), no).toBeNull()
  }
})
