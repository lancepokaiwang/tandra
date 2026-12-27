/** What Claude does with its chats in the cloud, in its own way. */
export type CloudJob = { act: 'choose' } | { act: 'take_back'; id: string } | { act: 'send'; text: string }

/** The most characters that can be sent. */
export const CLOUD_TEXT = 8000

export const CLOUD_CHATS = 'https://claude.ai/code'
export const CLOUD_SCHEDULES = 'https://claude.ai/code/routines'
export const CODEX_CLOUD = 'https://chatgpt.com'

const ID = /^(?:session|cse)_[\w-]+$/

/** The id in a link to a chat in the cloud, or the id alone. */
export function cloudId(text: string): string | undefined {
  const id = text.trim().replace(/^(?:https?:\/\/)?claude\.ai\/code\//, '').replace(/[/?#]\S*$/, '')
  return ID.test(id) ? id : undefined
}

export const cloudLink = (id: string) => `${CLOUD_CHATS}/${id}`

/** What the user would read: without colours, and with the target of links. */
const plain = (output: string) =>
  output
    .replace(/\x1b\[\d*C/g, ' ')
    .replace(/\x1b\[[0-?]*[ -/]*m/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '\n')
    .replace(/\x1b\]|\x1b\\|\x07/g, ' ')

/** Reads the output of the terminal, and answers with the new chat as soon as it is there. */
export function sessionFinder(text: string, cols = 80): (bytes: Uint8Array) => string | undefined {
  const decoder = new TextDecoder()
  const mentioned = text.match(/(?:session|cse)_[\w-]+/g) ?? []
  let rest = ''
  let found: string | undefined
  return (bytes) => {
    rest += decoder.decode(bytes, { stream: true })
    const shown = plain(rest)
    // The character after it shows that it is complete.
    for (const match of shown.matchAll(/(?:claude\.ai\/code\/|--teleport\s+)((?:session|cse)_[\w-]+)(?=[^\w-])/g)) {
      const id = match[1]!
      // The title can show the words of the user, and only a part of them.
      if (mentioned.some((one) => one.startsWith(id))) continue
      const end = match.index + match[0].length
      const start = Math.max(shown.lastIndexOf('\n', end - 1), shown.lastIndexOf('\r', end - 1)) + 1
      // A full line can have cut it.
      if (/[\r\n]/.test(shown[end]!) && end - start + 4 >= cols) continue
      if (!found || id.startsWith(found)) found = id
    }
    rest = rest.slice(-2000)
    return found
  }
}

/** A piece of work that was sent from here. */
export type Sent = {
  id: number
  text: string
  repo: string
  at: string
  /** Unknown until the terminal has shown it. */
  session?: string
  /** The program ended with an error before that. */
  failed?: boolean
}

const keyFor = (project: number) => `tandra.cloud.${project}`

const isSent = (one: Partial<Sent> | null): one is Sent =>
  typeof one?.id === 'number' &&
  [one.text, one.repo, one.at].every((part) => typeof part === 'string') &&
  !Number.isNaN(Date.parse(one.at!)) &&
  (one.session === undefined || (typeof one.session === 'string' && ID.test(one.session)))

/** What was sent from one project, the newest first. */
export class SentToCloud {
  private list: Sent[] = []
  private listeners = new Set<() => void>()

  constructor(private projectId: number) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(keyFor(projectId)) ?? '[]')
      if (Array.isArray(saved)) this.list = saved.filter(isSent)
    } catch {
      // Broken ones are the same as none.
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  all = () => this.list

  add(text: string, repo: string): number {
    // Never the number of one that was removed while its terminal goes on.
    const id = Math.max(Date.now(), ...this.list.map((one) => one.id + 1))
    this.keep([{ id, text, repo, at: new Date().toISOString() }, ...this.list])
    return id
  }

  found(id: number, session: string) {
    this.keep(this.list.map((one) => (one.id === id ? { ...one, session, failed: undefined } : one)))
  }

  failed(id: number) {
    this.keep(this.list.map((one) => (one.id === id && !one.session ? { ...one, failed: true } : one)))
  }

  remove(id: number) {
    this.keep(this.list.filter((one) => one.id !== id))
  }

  private keep(list: Sent[]) {
    this.list = list
    try {
      if (list.length === 0) forgetSent(this.projectId)
      else localStorage.setItem(keyFor(this.projectId), JSON.stringify(list))
    } catch {
      // Then they are gone after a restart.
    }
    for (const listener of [...this.listeners]) listener()
  }
}

export const forgetSent = (projectId: number) => localStorage.removeItem(keyFor(projectId))
