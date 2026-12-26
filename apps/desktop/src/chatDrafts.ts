import type { Subscription } from './api'

/** What the user has written in a chat but the tool has not got. */
export type ChatDraft = { tool: Subscription; draft: string; files: string[]; queue: string[] }

const SAVE_MS = 300
const keyFor = (project: number) => `tandra.chats.${project}`

const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')

/**
 * The unsent texts of the chats of one project, which stay on this computer when
 * a tab or Tandra is closed. They are named by the tool and the conversation, or
 * by the key of the tab as long as there is no conversation.
 */
export class ChatDrafts {
  private all = new Map<string, ChatDraft>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private projectId: number) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(keyFor(projectId)) ?? '{}')
      for (const [name, one] of Object.entries((saved ?? {}) as Record<string, ChatDraft>)) {
        if (typeof one?.draft === 'string' && isTexts(one.files) && isTexts(one.queue)) this.all.set(name, one)
      }
    } catch {
      // Broken ones are the same as none.
    }
  }

  get = (name: string) => this.all.get(name)

  /** One without any text is forgotten. */
  put(name: string, one: ChatDraft) {
    if (one.draft || one.files.length > 0 || one.queue.length > 0) this.all.set(name, one)
    else if (!this.all.delete(name)) return
    this.later()
  }

  drop(name: string) {
    if (this.all.delete(name)) this.later()
  }

  /** Gives a new chat what was left in a closed one that never became a conversation. */
  pass(tool: Subscription, to: string, open: string[]) {
    const found = [...this.all].findLast(([name, one]) => /^chat \d+$/.test(name) && one.tool === tool && !open.includes(name))
    if (!found) return
    this.all.delete(found[0])
    this.put(to, found[1])
  }

  /** The highest number of a chat without a conversation. */
  last = () => Math.max(0, ...[...this.all.keys()].map((name) => Number(/^chat (\d+)$/.exec(name)?.[1] ?? 0)))

  private later() {
    clearTimeout(this.timer)
    this.timer = setTimeout(this.keep, SAVE_MS)
  }

  /** The project is gone, so nothing is written down any more. */
  stop = () => clearTimeout(this.timer)

  keep = () => {
    clearTimeout(this.timer)
    try {
      if (this.all.size === 0) localStorage.removeItem(keyFor(this.projectId))
      else localStorage.setItem(keyFor(this.projectId), JSON.stringify(Object.fromEntries(this.all)))
    } catch {
      // The storage is full.
    }
  }
}

export const forgetChatDrafts = (projectId: number) => localStorage.removeItem(keyFor(projectId))
