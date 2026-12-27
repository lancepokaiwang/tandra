import { createContext, useContext } from 'react'

/** What the user has written on a line of a change. */
export type Comment = {
  id: number
  path: string
  line: number
  /** The line is one that was removed, and `line` counts in the old file. */
  old: boolean
  /** What stands there, so that it can be found after the next change. */
  code: string
  text: string
}

const keyFor = (project: number) => `tandra.comments.${project}`

const isComment = (one: Partial<Comment> | null): one is Comment =>
  typeof one?.id === 'number' &&
  typeof one.line === 'number' &&
  typeof one.old === 'boolean' &&
  [one.path, one.code, one.text].every((part) => typeof part === 'string')

/** The comments on the changes of one project, until an AI gets them. */
export class Comments {
  private list: Comment[] = []
  private listeners = new Set<() => void>()

  constructor(private projectId: number) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(keyFor(projectId)) ?? '[]')
      if (Array.isArray(saved)) this.list = saved.filter(isComment)
    } catch {
      // Broken ones are the same as none.
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  all = () => this.list

  add(one: Omit<Comment, 'id'>) {
    this.keep([...this.list, { ...one, id: Math.max(0, ...this.list.map(({ id }) => id)) + 1 }])
  }

  remove(id: number) {
    this.keep(this.list.filter((one) => one.id !== id))
  }

  clear() {
    this.keep([])
  }

  private keep(list: Comment[]) {
    this.list = list
    try {
      if (list.length === 0) forgetComments(this.projectId)
      else localStorage.setItem(keyFor(this.projectId), JSON.stringify(list))
    } catch {
      // Then they are gone after a restart.
    }
    for (const listener of [...this.listeners]) listener()
  }
}

export const forgetComments = (projectId: number) => localStorage.removeItem(keyFor(projectId))

/** For an agent, in the order of the files. */
export function describeComments(all: Comment[], head: string): string {
  const sorted = all.toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
  const one = ({ path, line, old, code, text }: Comment) =>
    `- ${path}:${line}${old ? ' (-)' : ''}\n${code.trim() ? `  > ${code.trim()}\n` : ''}  ${text.replaceAll('\n', '\n  ')}`
  return [head, ...sorted.map(one)].join('\n')
}

/** Who gets them: a chat that is open, or a new one with a tool. */
export type Reader = { key: string; label: string; tool: 'claude' | 'codex' | 'antigravity' }
export const CommentsContext = createContext<{
  comments: Comments
  readers: () => Reader[]
  /** Puts them into the draft. */
  onSend: (to: string | Reader['tool']) => void
} | null>(null)
export const useComments = () => useContext(CommentsContext)
