import MarkdownIt from 'markdown-it'
import { highlight } from './highlight'

/** HTML inside the file is shown as text, so a file cannot bring its own. */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  highlight: (code, language) => highlight(`x.${language}`, code) ?? '',
})

// The window never loads anything from the network. Pictures of the project
// are filled in later, and for others there is only their description.
md.renderer.rules.image = (tokens, i, options, env, self) => {
  const token = tokens[i]!
  const { escapeHtml } = md.utils
  const alt = escapeHtml(self.renderInlineAsText(token.children ?? [], options, env))
  const source = `${token.attrGet('src') ?? ''}`
  if (isExternal(source)) return `<span class="far">${alt || escapeHtml(source)}</span>`
  return `<img alt="${alt}" data-source="${escapeHtml(source)}">`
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

export const renderMarkdown = (text: string) => md.render(text)

/** The name that GitHub gives to a heading. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-')

export const isExternal = (link: string) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(link)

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
