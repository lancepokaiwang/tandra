import type { Subscription } from './api'
import { readAll, writeChanged } from './keeping'

/** What the user has written in a chat but the tool has not got. */
export type ChatDraft = { tool: Subscription; draft: string; files: string[]; queue: string[] }

const SAVE_MS = 300
const numberKey = (project: number) => `tandra.chat-number.${project}`
const keyFor = (project: number) => `tandra.chats.${project}`

const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')

/**
 * The unsent texts of the chats of one project, which stay on this computer when
 * a tab or Tandra is closed. They are named by the tool and the conversation, or
 * by the key of the tab as long as there is no conversation.
 */
export class ChatDrafts {
  private all = new Map<string, ChatDraft>()
  /** Those that are not written down as they are now. */
  private changed = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private projectId: number) {
    for (const [name, one] of Object.entries(readAll(keyFor(projectId)) as Record<string, ChatDraft>)) {
      if (typeof one?.draft === 'string' && isTexts(one.files) && isTexts(one.queue)) this.all.set(name, one)
    }
  }

  get = (name: string) => this.all.get(name)

  /** One without any text is forgotten. */
  put(name: string, one: ChatDraft) {
    if (one.draft || one.files.length > 0 || one.queue.length > 0) this.all.set(name, one)
    else if (!this.all.delete(name)) return
    this.later(name)
  }

  drop(name: string) {
    if (this.all.delete(name)) this.later(name)
  }

  /** Gives a new chat what was left in a closed one that never became a conversation. */
  pass(tool: Subscription, to: string, open: string[]) {
    const found = [...this.all].findLast(([name, one]) => /^chat \d+$/.test(name) && one.tool === tool && !open.includes(name))
    if (!found) return
    this.drop(found[0])
    this.put(to, found[1])
  }

  /** The highest number of a chat without a conversation, also of one in another window. */
  last = () => Math.max(0, ...[...this.all.keys(), ...Object.keys(readAll(keyFor(this.projectId)))].map((name) => Number(/^chat (\d+)$/.exec(name)?.[1] ?? 0)))

  /** A number for a new chat after `last`, which no other window takes for its own. */
  next(last: number): number {
    const next = Math.max(last, this.last(), Number(localStorage.getItem(numberKey(this.projectId))) || 0) + 1
    try {
      localStorage.setItem(numberKey(this.projectId), String(next))
    } catch {
      // The storage is full. It is still new in this window.
    }
    return next
  }

  private later(name: string) {
    this.changed.add(name)
    clearTimeout(this.timer)
    this.timer = setTimeout(this.keep, SAVE_MS)
  }

  /** The project is gone, so nothing is written down any more. */
  stop = () => clearTimeout(this.timer)

  keep = () => {
    clearTimeout(this.timer)
    // If there is no room, it is tried again the next time.
    if (writeChanged(keyFor(this.projectId), this.changed, this.get)) this.changed.clear()
  }
}

export const forgetChatDrafts = (projectId: number) => {
  localStorage.removeItem(keyFor(projectId))
  localStorage.removeItem(numberKey(projectId))
}
