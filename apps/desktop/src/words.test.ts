import { expect, test } from 'vitest'
import { lastPart, plain, shortTitle } from './words'

test.each([
  ['## Done\n\n**All** [tests](x) pass in `a.ts`.', 'Done All tests pass in a.ts.'],
  ['- one\n- [x] two\n1. three', 'one two three'],
  ['> quoted *words*, but snake_case_name and 2 * 3 * 4', 'quoted words, but snake_case_name and 2 * 3 * 4'],
  ['Look:\n```ts\nconst a = 1\n```\nGood.', 'Look: Good.'],
  ['```\nonly code\n```', ''],
  ['![shot](a.png)', ''],
  ['~~old~~ new\n\n---\n\n| a | b |\n|---|:-:|\n| 1 | 2 |', 'old new a b 1 2'],
  ['Steps:\n- ```sh\n  npm ci\n  ```\n- done', 'Steps: done'],
  ['Changed `__init__.py`, __init__.py and `src/**/*.ts`', 'Changed __init__.py, __init__.py and src/**/*.ts'],
  ['See [the page](https://a.b/A_(b)).', 'See the page.'],
  ['```a``` is a word\nand more', 'a is a word and more'],
])('%j is read as %j', (markdown, text) => {
  expect(plain(markdown)).toBe(text)
})

test('a long text is cut, but no character is', () => {
  expect(plain('a'.repeat(300))).toBe(`${'a'.repeat(199)}…`)
  expect(plain('😀'.repeat(300), 3)).toBe('😀😀…')
})

const LONG = '然後把所有相關的測試都補上，並且確認在三個平台上都可以正常運作，最後再把文件更新到最新的狀態，還有記得留意舊版的設定檔'
test.each([
  ['Fix it. Now', 'Fix it. Now'],
  [`請幫我看一下登入頁。${LONG}`, '請幫我看一下登入頁'],
  [`Why does v1.2 fail? ${LONG}`, 'Why does v1.2 fail?'],
  [`Look at the login page\n${LONG}`, 'Look at the login page'],
  ['x'.repeat(90), `${'x'.repeat(59)}…`],
  ['  \n ', ''],
  [`\`\`\`\nTypeError: x is not a function\n\`\`\`\n${LONG}`, 'TypeError: x is not a function'],
  [`See https://a.b/c?d=1 for it. ${LONG}`, 'See https://a.b/c?d=1 for it'],
  [`It fails when I use e.g. Safari. ${LONG}`, 'It fails when I use e.g. Safari'],
])('%j has the title %j', (text, title) => {
  expect(shortTitle(text)).toBe(title)
})

test('the end of a long text is what counts for a question', () => {
  expect(lastPart(`${'Much. '.repeat(100)}\n\nDelete **them**, too?\n`)).toBe('Delete them, too?')
  expect(lastPart(`${'a'.repeat(300)}?`)).toBe(`…${'a'.repeat(198)}?`)
})

test('strange texts take no time', () => {
  const start = performance.now()
  for (const piece of ['[', '![', '[a](', '**a ', '`']) plain(piece.repeat(40_000))
  expect(performance.now() - start).toBeLessThan(500)
})
