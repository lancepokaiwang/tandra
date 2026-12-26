import { expect, test } from 'vitest'
import { asksInText } from './question'

test.each([
  ['要用 A 還是 B？', true],
  ['Done.\n\nShould I push it?', true],
  ['要刪掉嗎？請告訴我。', true],
  ['1. 用 A？\n2. 用 B？', true],
  ['Shall I apply this?\n\n```diff\n+ a\n```\n', true],
  ['看過 https://a.b/c 了嗎？', true],
  ['看過https://a.b/c這樣可以嗎？', true],
  ['Is it https://a.b/c?', true],
  ['為什麼會壞？因為少了檢查。\n\n已經修好。', false],
  ['見 https://a.b/?q=1', false],
  ['用 `a ? b : c` 改寫了。', false],
  ['結果：\n\n```ts\na ? b : c\n```', false],
  ['結果：\n\n```ts\na ? b : c', false],
  ['', false],
])('%j asks: %s', (text, asks) => expect(asksInText(text)).toBe(asks))
