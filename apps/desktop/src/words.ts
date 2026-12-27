/** What a message of the system has room for. */
const MOST = 200
/** More is never shown, and long texts of brackets would take seconds. */
const ENOUGH = 4000

const FENCE = /^[ \t]*(?:(?:[-*+]|\d+\.)[ \t]+)?(`{3,}|~{3,})[^`\n]*(?:\n(?:[^]*?^[ \t]*\1[`~]*[ \t]*$|[^]*)|$(?![^]))/gm
/** One pair of brackets can be within an address. */
const TARGET = String.raw`\((?:[^()\n]|\([^()\n]*\))*\)`
const PICTURE = new RegExp(String.raw`!\[[^\]\n]*\]${TARGET}`, 'g')
const LINK = new RegExp(String.raw`\[([^\]\n]+)\]${TARGET}`, 'g')

/** Without the marks of Markdown. Code blocks and pictures say nothing here. */
function strip(markdown: string): string {
  // What is in code stays as it is.
  const codes: string[] = []
  return markdown
    .replace(FENCE, ' ')
    .replace(/(`+)([^`\n]+)\1/g, (_, _marks, code: string) => `\uE000${codes.push(code) - 1}\uE001`)
    .replace(PICTURE, ' ')
    .replace(LINK, '$1')
    // Lines across, also those in a table.
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, ' ')
    .replace(/^[ \t]*\|.*\|[ \t]*$/gm, (row) => row.replaceAll('|', ' '))
    .replace(/^[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?)?/gm, '')
    .replace(/(?<![\w/])(\*\*|~~)(?=\S)(.+?)(?<=\S)\1(?!\/)/g, '$2')
    // Names such as __init__.py have them, too.
    .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?![\w(]|\.\w)/g, '$1')
    .replace(/(^|[^\w*/])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*/])/gm, '$1$2')
    .replace(/\uE000(\d+)\uE001/g, (_, i: string) => codes[Number(i)] ?? '')
}

const inLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** In one line, without half a character at the end. */
export function cut(text: string, most = MOST): string {
  const all = [...inLine(text)]
  return all.length > most ? `${all.slice(0, most - 1).join('')}…` : all.join('')
}

export const plain = (markdown: string, most = MOST) => cut(strip(markdown.slice(0, ENOUGH)), most)

/** The last paragraph, where a question to the user is. Of a long one, the end. */
export function lastPart(markdown: string): string {
  const parts = markdown.slice(-ENOUGH).split(/\n\s*\n/).map((part) => inLine(strip(part)))
  const all = [...(parts.findLast(Boolean) ?? '')]
  return all.length > MOST ? `…${all.slice(1 - MOST).join('')}` : all.join('')
}

const TITLE = 60

/** What a long first message is about: its first sentence. */
export function shortTitle(text: string): string {
  const whole = inLine(text)
  if ([...whole].length <= TITLE) return whole
  const line = text.split('\n').find((one) => one.trim() && !/^\s*(```|~~~)/.test(one))?.trim() ?? whole
  // A dot or a question mark can also be within a word, an address or "e.g.".
  const sentence = /^(.{4,}?)(?:。|(?<!\b[a-z]\.[a-z])\.(?=\s|$)|(?<=[！？])|(?<=[!?])(?=\s|$))/.exec(line)?.[1] ?? line
  return cut(sentence, TITLE)
}
