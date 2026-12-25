import { expect, test } from 'vitest'
import { parseDiff } from './diff'

test('gives every line its kind and numbers', () => {
  const diff = `diff --git a/a.txt b/a.txt
index 1..2 100644
--- a/a.txt
+++ b/a.txt
@@ -4,3 +4,4 @@ title
 same
-old
+new
+more
 end
\\ No newline at end of file
`
  expect(parseDiff(diff).slice(4)).toEqual([
    { kind: 'hunk', text: '@@ -4,3 +4,4 @@ title' },
    { kind: 'context', text: 'same', oldNo: 4, newNo: 4 },
    { kind: 'del', text: 'old', oldNo: 5 },
    { kind: 'add', text: 'new', newNo: 5 },
    { kind: 'add', text: 'more', newNo: 6 },
    { kind: 'context', text: 'end', oldNo: 6, newNo: 7 },
    { kind: 'meta', text: '\\ No newline at end of file' },
  ])
  expect(parseDiff(diff).slice(0, 4).every((l) => l.kind === 'meta')).toBe(true)
})

test('content that looks like a file header stays content', () => {
  const diff = '--- a/q.sql\n+++ b/q.sql\n@@ -1 +1 @@\n--- old comment\n+++ odd\n'
  expect(parseDiff(diff).slice(3)).toEqual([
    { kind: 'del', text: '-- old comment', oldNo: 1 },
    { kind: 'add', text: '++ odd', newNo: 1 },
  ])
})

test('several hunks restart the numbers', () => {
  const diff = '@@ -1,1 +1,1 @@\n-a\n+b\n@@ -9,2 +9,1 @@\n x\n-y\n'
  expect(parseDiff(diff).at(-1)).toEqual({ kind: 'del', text: 'y', oldNo: 10 })
})

test('an empty diff has no lines', () => {
  expect(parseDiff('')).toEqual([])
})
