import { expect, test } from 'vitest'
import { plain, shortTitle } from './words'

test.each([
  ['## Done\n\n**All** [tests](x) pass in `a.ts`.', 'Done All tests pass in a.ts.'],
  ['- one\n- [x] two\n1. three', 'one two three'],
  ['> quoted *words*, but snake_case_name and 2 * 3 * 4', 'quoted words, but snake_case_name and 2 * 3 * 4'],
  ['Look:\n```ts\nconst a = 1\n```\nGood.', 'Look: Good.'],
  ['```\nonly code\n```', ''],
  ['![shot](a.png)', ''],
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
])('%j has the title %j', (text, title) => {
  expect(shortTitle(text)).toBe(title)
})
