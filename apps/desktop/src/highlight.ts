import hljs from 'highlight.js/lib/common'
import type { DiffLine } from './diff'

/** Coloring longer files, or very long lines, would block the window. */
const LIMIT = 100_000
const LINE_LIMIT = 5000

/** The text as HTML with colored words, or `null` for unknown languages. */
export function highlight(path: string, text: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const language = name.slice(name.lastIndexOf('.') + 1)
  if (text.length > LIMIT || !hljs.getLanguage(language)) return null
  if (text.split('\n').some((line) => line.length > LINE_LIMIT)) return null
  // The library escapes everything that comes from the file.
  return hljs.highlight(text, { language, ignoreIllegals: true }).value
}

/** Cuts at the ends of the lines. What goes over more than one is closed, and begins again in the next. */
function splitLines(html: string): string[] {
  const open: string[] = []
  const lines = ['']
  for (const part of html.split(/(<[^>]*>|\n)/)) {
    if (part === '\n') {
      lines[lines.length - 1] += '</span>'.repeat(open.length)
      lines.push(open.join(''))
      continue
    }
    if (part === '</span>') open.pop()
    else if (part.startsWith('<')) open.push(part)
    lines[lines.length - 1] += part
  }
  return lines
}

/**
 * The colored code of each line, or nothing where there is none. The old and
 * the new lines are read on their own, because each of them is a text that
 * makes sense.
 */
export function highlightDiff(path: string, lines: DiffLine[]): (string | undefined)[] {
  const html: (string | undefined)[] = lines.map(() => undefined)
  if (lines.reduce((sum, line) => sum + line.text.length + 1, 0) > LIMIT) return html
  let old: number[] = []
  let now: number[] = []
  const color = () => {
    // A line that is in both gets the colors of the new text.
    for (const part of [old, now]) {
      const colored = part.length > 0 && highlight(path, part.map((at) => lines[at]!.text.replaceAll('\r', '')).join('\n'))
      if (colored) splitLines(colored).forEach((line, i) => (html[part[i]!] = line))
    }
    old = []
    now = []
  }
  lines.forEach(({ kind }, at) => {
    if (kind === 'hunk') color()
    if (kind === 'del' || kind === 'context') old.push(at)
    if (kind === 'add' || kind === 'context') now.push(at)
  })
  color()
  return html
}
