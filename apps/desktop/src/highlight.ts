import hljs from 'highlight.js/lib/common'

/** Coloring longer files would make the window stop for a moment. */
const LIMIT = 200_000

/** The text as HTML with colored words, or `null` for unknown languages. */
export function highlight(path: string, text: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const language = name.slice(name.lastIndexOf('.') + 1)
  if (text.length > LIMIT || !hljs.getLanguage(language)) return null
  // The library escapes everything that comes from the file.
  return hljs.highlight(text, { language, ignoreIllegals: true }).value
}
