/** Code and addresses can have question marks that ask nothing. */
const SILENT = [/```[^]*?(?:```|$)/g, /`[^`\n]*`/g]
/** Up to a space or a Chinese character, which can follow at once. */
const ADDRESS = /https?:\/\/[^\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+/g

/** Whether the last paragraph of a message asks something. That is a guess. */
export function asksInText(markdown: string): boolean {
  const text = SILENT.reduce((rest, part) => rest.replace(part, ''), markdown)
    // One at the very end belongs to the sentence.
    .replace(ADDRESS, (address) => (/\?[)"'*_]*$/.test(address) ? '?' : ''))
  const last = text.split(/\n\s*\n/).findLast((paragraph) => paragraph.trim() !== '')
  return last !== undefined && /[?？]/.test(last)
}
