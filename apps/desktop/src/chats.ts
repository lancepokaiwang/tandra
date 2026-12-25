import {
  type Answer,
  type Ask,
  type Chat,
  type ChatEvent,
  type ChatText,
  type ChatTool,
  openChat,
  type Setting,
  type Subscription,
} from './api'

export type Item = ({ kind: 'text' } & ChatText) | ({ kind: 'tool' } & ChatTool)

export type ChatState = {
  items: Item[]
  asks: Ask[]
  /** The agent works, or waits for an answer. */
  busy: boolean
  ready: boolean
  /** The tool has ended. */
  closed: boolean
  error: unknown
  conversation: string | null
  settings: Setting[]
}

export const START: ChatState = {
  items: [],
  asks: [],
  busy: false,
  ready: false,
  closed: false,
  error: undefined,
  conversation: null,
  settings: [],
}

/** Puts it in the place of the item with the same id, or at the end. */
function put(items: Item[], id: string, next: (old: Item | undefined) => Item): Item[] {
  const at = items.findLastIndex((item) => item.id === id)
  return at < 0 ? [...items, next(undefined)] : items.with(at, next(items[at]))
}

export function reduce(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case 'ready':
      return {
        ...state,
        ready: true,
        conversation: event.conversation ?? state.conversation,
      }
    case 'text': {
      const { id, role, append } = event
      const items = put(state.items, id, (old) => {
        const before = append && old?.kind === 'text' ? old.text : ''
        return { kind: 'text', id, role, text: before + event.text }
      })
      return { ...state, items }
    }
    case 'tool': {
      const items = put(state.items, event.id, (item) => {
        const old = item?.kind === 'tool' ? item : undefined
        return {
          kind: 'tool',
          id: event.id,
          title: event.title ?? old?.title ?? '',
          detail: event.detail ?? old?.detail ?? null,
          output: event.output ?? old?.output ?? null,
          state: event.state,
        }
      })
      return { ...state, items }
    }
    case 'output': {
      const old = state.items.find((item) => item.id === event.id)
      if (old?.kind !== 'tool') return state
      // A program can print without end, and only the last part matters then.
      const output = ((old.output ?? '') + event.text).slice(-20_000)
      return { ...state, items: put(state.items, event.id, () => ({ ...old, output })) }
    }
    case 'settings':
      return { ...state, settings: event.settings }
    case 'problem':
      return { ...state, error: event.error }
    case 'ask':
      return { ...state, asks: [...state.asks, event] }
    case 'answered':
      return { ...state, asks: state.asks.filter((ask) => ask.id !== event.id) }
    case 'idle':
      return { ...state, ...quiet(state), error: event.error ?? undefined }
    case 'closed':
      return { ...state, ...quiet(state), closed: true, error: event.error ?? undefined }
  }
}

/** Nothing runs and nothing is asked any more. */
const quiet = ({ items }: ChatState) => ({
  busy: false,
  asks: [],
  items: items.map((item) =>
    item.kind === 'tool' && item.state === 'running' ? { ...item, state: 'done' as const } : item,
  ),
})

type Entry = { tool: Subscription; state: ChatState; chat: Chat }

/**
 * The chats of one project. They live outside of the views, because the same
 * one can be seen on both sides, and goes on while another tab is in front.
 */
export class Chats {
  private all = new Map<string, Entry>()
  private listeners = new Set<() => void>()
  private sent = 0

  constructor(private projectId: number) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  state = (key: string) => this.all.get(key)?.state

  /** Does nothing if it is open already. */
  open(key: string, tool: Subscription, resume: string | null) {
    if (this.all.has(key)) return
    const chat = openChat(this.projectId, tool, resume, (events) => {
      if (this.all.get(key)?.chat === chat) this.change(key, (state) => events.reduce(reduce, state))
    })
    this.all.set(key, { tool, chat, state: { ...START, conversation: resume } })
    this.tell()
    chat.opened.catch((error) => this.fail(key, chat, error, true))
  }

  /** Starts the tool again, with the conversation as it was. */
  reopen(key: string) {
    const entry = this.all.get(key)
    if (!entry) return
    this.close(key)
    this.open(key, entry.tool, entry.state.conversation)
  }

  send(key: string, text: string) {
    const entry = this.all.get(key)
    if (!entry) return
    const id = `sent-${++this.sent}`
    this.change(key, (state) => ({
      ...state,
      busy: true,
      error: undefined,
      items: [...state.items, { kind: 'text', id, role: 'user', text }],
    }))
    entry.chat.send(text).catch((error) => this.fail(key, entry.chat, error))
  }

  prepare(key: string) {
    const entry = this.all.get(key)
    if (entry?.state.settings.length !== 0 || entry.state.closed) return
    entry.chat.prepare().catch((error) => this.fail(key, entry.chat, error))
  }

  /** The tool says afterwards what it has really become. */
  set(key: string, id: string, value: string) {
    const entry = this.all.get(key)
    if (!entry) return
    const settings = entry.state.settings.map((s) => (s.id === id ? { ...s, value } : s))
    this.change(key, (state) => ({ ...state, settings, error: undefined }))
    entry.chat.set(id, value).catch((error) => this.fail(key, entry.chat, error))
  }

  answer(key: string, ask: string, answer: Answer) {
    const entry = this.all.get(key)
    entry?.chat.answer(ask, answer).catch((error) => this.fail(key, entry.chat, error))
  }

  interrupt(key: string) {
    const entry = this.all.get(key)
    entry?.chat.interrupt().catch((error) => this.fail(key, entry.chat, error))
  }

  close(key: string): Promise<unknown> {
    const entry = this.all.get(key)
    if (!entry) return Promise.resolve()
    this.all.delete(key)
    this.tell()
    return entry.chat.close()
  }

  /** Closes those that no tab shows any more. */
  keepOnly(keys: string[]) {
    for (const key of [...this.all.keys()]) if (!keys.includes(key)) this.close(key)
  }

  /** The open chat that uses this conversation. */
  find(tool: Subscription, conversation: string): string | undefined {
    for (const [key, entry] of this.all) {
      if (entry.tool === tool && entry.state.conversation === conversation) return key
    }
  }

  working = () => [...this.all.values()].filter(({ state }) => state.busy).length

  private fail(key: string, chat: Chat, error: unknown, closed = false) {
    if (this.all.get(key)?.chat !== chat) return
    this.change(key, (state) => ({ ...state, busy: false, closed: state.closed || closed, error }))
  }

  private change(key: string, next: (state: ChatState) => ChatState) {
    const entry = this.all.get(key)
    if (!entry) return
    this.all.set(key, { ...entry, state: next(entry.state) })
    this.tell()
  }

  private tell() {
    for (const listener of [...this.listeners]) listener()
  }
}
