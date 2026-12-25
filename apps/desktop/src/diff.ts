export type DiffLine = {
  kind: 'add' | 'del' | 'context' | 'hunk' | 'meta'
  /** Without the leading `+`, `-` or space. */
  text: string
  oldNo?: number
  newNo?: number
}

/**
 * Reads a unified diff. The sizes in each hunk header tell which lines are
 * content, because content may itself start with `---` or `+++`.
 */
export function parseDiff(diff: string): DiffLine[] {
  const lines = diff.split('\n')
  if (lines.at(-1) === '') lines.pop()
  let [oldNo, newNo, oldLeft, newLeft] = [0, 0, 0, 0]
  return lines.map((line): DiffLine => {
    if (oldLeft > 0 || newLeft > 0) {
      const text = line.slice(1)
      if (line.startsWith('+')) {
        newLeft--
        return { kind: 'add', text, newNo: newNo++ }
      }
      if (line.startsWith('-')) {
        oldLeft--
        return { kind: 'del', text, oldNo: oldNo++ }
      }
      if (!line.startsWith('\\')) {
        oldLeft--
        newLeft--
        return { kind: 'context', text, oldNo: oldNo++, newNo: newNo++ }
      }
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk) return { kind: 'meta', text: line }
    oldNo = Number(hunk[1])
    oldLeft = Number(hunk[2] ?? 1)
    newNo = Number(hunk[3])
    newLeft = Number(hunk[4] ?? 1)
    return { kind: 'hunk', text: line }
  })
}
