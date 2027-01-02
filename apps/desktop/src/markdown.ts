import MarkdownIt from 'markdown-it'
import { highlight } from './highlight'

/** HTML inside the file is shown as text, so a file cannot bring its own. */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  highlight: (code, language) => highlight(`x.${language}`, code) ?? '',
})

// Agents link to files like this. The window decides itself what a link does.
const validate = md.validateLink
md.validateLink = (link) => /^file:/i.test(link) || validate(link)

// The window never loads anything from the network. Pictures of the project
// are filled in later, and for others there is only their description.
md.renderer.rules.image = (tokens, i, options, env, self) => {
  const token = tokens[i]!
  const { escapeHtml } = md.utils
  const alt = escapeHtml(self.renderInlineAsText(token.children ?? [], options, env))
  const source = `${token.attrGet('src') ?? ''}`
  if (isExternal(source) && localPath(source) === null) return `<span class="far">${alt || escapeHtml(source)}</span>`
  return `<img alt="${alt}" data-source="${escapeHtml(source)}">`
}

// The page puts a button into the corner. It is outside of the code, so that it
// stays there when long lines are scrolled.
for (const kind of ['fence', 'code_block'] as const) {
  const usual = md.renderer.rules[kind]!
  md.renderer.rules[kind] = (...args) => `<div class="code-block">${usual(...args)}<span class="copy-code"></span></div>\n`
}

md.core.ruler.push('headings and boxes', ({ tokens }) => {
  const used = new Map<string, number>()
  tokens.forEach((token, i) => {
    const text = tokens[i + 1]
    if (token.type === 'heading_open' && text) {
      const id = slug(text.content)
      const count = used.get(id) ?? 0
      used.set(id, count + 1)
      token.attrSet('id', count === 0 ? id : `${id}-${count}`)
    }
    const first = token.children?.[0]
    if (token.type === 'inline' && first && tokens[i - 2]?.type === 'list_item_open') {
      first.content = first.content.replace(/^\[ \] /, '☐ ').replace(/^\[x\] /i, '☑ ')
    }
  })
})

const ENDINGS =
  'png|jpe?g|gif|webp|svg|bmp|ico|avif|md|markdown|txt|log|csv|pdf|docx|xlsx|pptx|mp4|mov|webm|mp3|wav|html?|css|scss|less|[cm]?[jt]sx?|json|jsonc|ya?ml|toml|ini|env|lock|xml|sql|rs|py|go|java|kt|swift|rb|php|c|h|cc|cpp|hpp|cs|vue|svelte|sh|bash|ps1|bat|cmd|dart|lua|r|ipynb|gradle|proto|tf'
const LINE = String.raw`(?::\d+(?:[:-]\d+)?)?`
const ROOT = String.raw`(?:[a-z]:[\\/]|/|\.{1,2}[\\/])`
/** A whole piece of code that names a file. */
const FILE = new RegExp(
  String.raw`^(?:${ROOT}[^<>"|?*\n:]*\.[a-z]\w{0,9}|[^\s<>"|?*:()=;,]+[\\/][^<>"|?*\n:()=;,]*\.[a-z]\w{0,9}|[^\s<>"|?*:()=;,\\/]+\.(?:${ENDINGS}))${LINE}$`,
  'iu',
)
/**
 * In a sentence only what cannot be anything else, and without spaces. Chinese
 * has none before a name, so the first part cannot have such letters.
 */
const NAMED = new RegExp(
  String.raw`(?<![\w@/\\.:-])(?:${ROOT}(?:[\p{L}\p{N}_@.+-]+[\\/])*|[\w@.+-]+[\\/](?:[\p{L}\p{N}_@.+-]+[\\/])*)[\p{L}\p{N}_@.+-]*\.(?:${ENDINGS})(?![\w/\\])${LINE}`,
  'giu',
)

/** `console.log` looks like the name of a log, and is hardly ever one. */
export const namesFile = (text: string) =>
  text.length < 400 && !/^([a-z]{2,}:|console\.log$)/i.test(text) && FILE.test(text)

/** The rest of the code takes it for a link again, and decodes it. */
const linkTo = (path: string) =>
  path.replace(/[%#?]/g, encodeURIComponent).replaceAll('\\', '/').replace(/(:\d+)-\d+$/, '$1')

/** Turns the names of files into links, in the conversations of agents. */
md.core.ruler.push('files', (state) => {
  if (!state.env.files) return
  const { Token } = state
  const link = (path: string, inner: InstanceType<typeof Token>) => {
    const open = new Token('link_open', 'a', 1)
    open.attrs = [['href', linkTo(path)], ['class', 'file']]
    return [open, inner, new Token('link_close', 'a', -1)]
  }
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    let depth = 0
    block.children = block.children.flatMap((token) => {
      if (token.type === 'link_open') depth++
      if (token.type === 'link_close') depth--
      if (depth > 0) return [token]
      if (token.type === 'code_inline') return namesFile(token.content) ? link(token.content, token) : [token]
      if (token.type !== 'text') return [token]
      const parts = []
      let at = 0
      const text = (content: string) => {
        const part = new Token('text', '', 0)
        part.content = content
        return part
      }
      for (const found of token.content.matchAll(NAMED)) {
        parts.push(text(token.content.slice(at, found.index)), ...link(found[0], text(found[0])))
        at = found.index + found[0].length
      }
      return at === 0 ? [token] : [...parts, text(token.content.slice(at))]
    })
  }
})

/** With `files`, names of files become links. */
export const renderMarkdown = (text: string, files = false) => md.render(text, { files })

/** The name that GitHub gives to a heading. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-')

export const isExternal = (link: string) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(link)

/** The full path that a link or a picture names, or `null` if it is no path of this computer. */
export function localPath(link: string): string | null {
  let path = link
  try {
    path = decodeURIComponent(link)
  } catch {
    // A lone % is part of the name.
  }
  path = path.replace(/^file:\/\/\/?(?=[a-z]:|\/)/i, '').replace(/^\/(?=[a-z]:[\\/])/i, '')
  if (!/^([a-z]:[\\/]|\/(?!\/))/i.test(path)) return null
  return path.replace(/(:\d+){1,2}$/, '')
}

/** Where a link in `file` leads inside the project, without a leading slash. */
export function resolveLink(file: string, link: string): string {
  let path = link.replace(/[?#].*$/s, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    // A lone % is part of the name.
  }
  const parts = path.startsWith('/') ? [] : file.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    // One that leaves the project keeps its dots, and the backend refuses it.
    if (part === '..' && parts.length > 0 && parts.at(-1) !== '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  return parts.join('/')
}

/**
 * Agents name files by their full path, and add the line. Gives the path
 * inside the project, or the link as it was.
 */
export function insideProject(root: string, link: string): string {
  let path = link
  try {
    path = decodeURIComponent(link)
  } catch {
    // A lone % is part of the name.
  }
  const plain = (text: string) => text.replace(/^file:\/\/\/?(?=[a-z]:|\/)/i, '').replaceAll('\\', '/')
  path = plain(path).replace(/^\/(?=[a-z]:\/)/i, '')
  const folder = `${plain(root).replace(/\/$/, '')}/`
  const inside = path.toLowerCase().startsWith(folder.toLowerCase())
  if (!inside && isExternal(path)) return link
  const short = (inside ? path.slice(folder.length) : path).replace(/(:\d+){1,2}$/, '')
  // The rest treats it as a link again.
  return short.split('/').map(encodeURIComponent).join('/').replaceAll('%23', '#')
}

/** The path of a file from the folder of the project, or nothing if it is elsewhere, a folder, or names many files. */
export function pathInProject(root: string, file: string): string | null {
  const plain = (text: string) => text.trim().replaceAll('\\', '/')
  let path = plain(file).replace(/(:\d+){1,2}$/, '')
  const folder = `${plain(root).replace(/\/$/, '')}/`
  if (path.toLowerCase().startsWith(folder.toLowerCase())) path = path.slice(folder.length)
  else if (/^([a-z]:|[a-z]+:\/\/|\/|~)/i.test(path)) return null
  if (path.endsWith('/')) return null
  const parts = path.split('/').filter((part) => part !== '' && part !== '.')
  return parts.length === 0 || parts.includes('..') || path.includes('*') ? null : parts.join('/')
}
