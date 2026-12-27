/** What is left without the marks of Markdown, in one line. Code blocks and pictures say nothing here. */
export function plain(markdown: string, most = 200): string {
  const text = markdown
    .replace(/^ *(```|~~~)[\s\S]*?(^ *\1.*$|$(?![\s\S]))/gm, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)?/gm, '')
    .replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/gm, '$1$2')
    .replace(/`+([^`]+)`+/g, '$1')
  return cut(text, most)
}

/** In one line, without half a character at the end. */
function cut(text: string, most: number): string {
  const all = [...text.replace(/\s+/g, ' ').trim()]
  return all.length > most ? `${all.slice(0, most - 1).join('')}…` : all.join('')
}

const TITLE = 60

/** What a long first message is about: its first sentence. */
export function shortTitle(text: string): string {
  const whole = cut(text, Infinity)
  if ([...whole].length <= TITLE) return whole
  const line = text.trim().split('\n')[0]!
  // A dot can also be within a word, as in v1.2.
  const sentence = /^(.{4,}?)(?:[。.](?=\s|$)|。|(?<=[!?！？])(?=.))/.exec(line)?.[1] ?? line
  return cut(sentence, TITLE)
}
