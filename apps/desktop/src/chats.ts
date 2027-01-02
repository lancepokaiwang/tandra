import type { Local } from './agents'
import type { ChatDrafts } from './chatDrafts'
import { compose, nameOf, split } from './attachments'
import {
  type Act,
  type Answer,
  type Ask,
  type Chat,
  type ChatEvent,
  type ChatText,
  type ChatTool,
  type Command,
  type Fork,
  type Goal,
  type GoalAction,
  linkDispatch,
  openChat,
  type OwnTimer,
  type Plan,
  type Restored,
  type Server,
  type Setting,
  type Step,
  type Subscription,
  type Task,
  type Usage,
  type Wish,
} from './api'
import type { Progress } from './progress'
import { asksInText } from './question'
import { cut, lastPart, plain, shortTitle } from './words'
import { askToSchedule, asksToSchedule, spoken, timerIn } from './timers'

export type Item =
  | ({ kind: 'text' } & ChatText)
  | ({ kind: 'tool' } & ChatTool)
  /** The agent has made it. */
  | { kind: 'picture'; id: string; path: string }

/** Where a chat can begin again without a message of the user. */
export type Anchor = {
  /** The last thing before it, as the tool calls it. `null` if it is the first. */
  before: string | null
  /** Brings back the files as they were then. */
  restore: string | null
}

/** A question beside the work, and its answer once both are not `null`. */
export type Aside = { id: string; question: string; text: string | null; error: unknown; done: boolean }

/** The conversation that another one has begun with. */
export type From = { conversation: string; fork: Fork; title?: string }

export type ChatState = {
  items: Item[]
  asks: Ask[]
  /** The agent works, or waits for an answer. */
  busy: boolean
  ready: boolean
  /** The tool has ended. */
  closed: boolean
  /** The tool takes long to start. These are its last errors, if there are any. */
  slow: string | null
  /** The last problem, for the user. It need not have ended anything. */
  error: unknown
  /** The error that has ended the last turn or the tool, until the next message. */
  failure: unknown
  conversation: string | null
  settings: Setting[]
  /** What can be called with a slash. `null` until the tool has said it. */
  commands: Command[] | null
  /** What the agent works towards, turn after turn. */
  goal: Goal | null
  /** The agent waits in the middle of its turn, and goes on by itself. */
  resting: { until: number | null } | null
  /** The last effort before persistent mode. */
  calmEffort: string | null
  /** The turn has begun in persistent mode, and may have no end. */
  endless: boolean
  /** What the user has written but not sent. */
  draft: string
  /** The full paths of the files that go with the draft. */
  files: string[]
  /** What goes out by itself, one after each turn. */
  queue: Queued[]
  /** The one that must not wait. The turn is being stopped for it. */
  pushed: number | null
  helpers: Helper[]
  /** When the turn has begun. */
  since: number | null
  /** The user has stopped the last turn. */
  stopped: boolean
  /** What the user has queued waits for a word of the user, whatever Tandra sends in between. */
  held: boolean
  /** Who has written the last message. */
  author: Author
  /** A task that this chat should have taken over, but the tool never got it. */
  undelivered: string | null
  /** The last turn has ended with a question in the text. */
  asking: boolean
  /** The words of an earlier turn with a question that is still open. Only the user answers it, and no scheduled message. */
  owed: string | null
  /** What the user may want to write next, in the words of the tool. */
  suggested: string | null
  /** A turn of this window has ended well, and nothing has begun since. */
  rested: boolean
  /** Whether the chat works for a dispatch. What came of one that is over is told by its report, until somebody writes again. */
  run: 'on' | 'over' | null
  /** The run of this chat rests, but has no result. */
  stuck: boolean
  /** New handoffs of which nobody knows whether this chat has written them. */
  offer: Offer | null
  /** What the agent wants to be told later, until the user allows it. */
  plans: Plan[]
  /** The user has asked for that in this turn, so nobody is asked. */
  planning: boolean
  /** Those that the tool keeps itself. */
  ownTimers: OwnTimer[]
  /** `null` until the tool has said it. */
  usage: Usage | null
  /** What the agent wants to do, if it keeps a list. */
  todo: Step[]
  /** What the tool calls the conversation. */
  title: string | null
  /** What the user calls it, which counts more. */
  name: string | null
  /** By the ids of the messages. */
  anchors: Record<string, Anchor>
  aside: Aside | null
  /** Those that do not work. */
  servers: Server[]
  /** Something that the user should know, until the next message. */
  hint: string | null
}

/**
 * `start` is what Tandra tells an agent that takes over a task, `run` the same
 * in the chat of a dispatch, and `tandra` what it asks of an agent in between.
 * One of a `run` that the tool never got is not offered again: that would start
 * work outside of the dispatch, which has its own retry. `timer` is a message
 * whose time has come.
 */
export type Author = 'user' | 'start' | 'run' | 'tandra' | 'timer'

export type Queued = { id: number; text: string }

export type Offer = { to: Subscription; tasks: Task[] }

/** Another agent or a command that goes on beside the conversation. */
export type Helper = {
  id: string
  parent: string | null
  kind: 'agent' | 'task'
  title: string | null
  /** The step that has started it. */
  tool: string | null
  state: ChatTool['state']
  note: string | null
  canStop: boolean
  inside: ChatState
}

export const START: ChatState = {
  items: [],
  asks: [],
  busy: false,
  ready: false,
  closed: false,
  slow: null,
  error: undefined,
  failure: undefined,
  conversation: null,
  settings: [],
  commands: null,
  goal: null,
  resting: null,
  calmEffort: null,
  endless: false,
  draft: '',
  files: [],
  queue: [],
  pushed: null,
  helpers: [],
  since: null,
  stopped: false,
  held: false,
  author: 'user',
  undelivered: null,
  asking: false,
  owed: null,
  suggested: null,
  rested: false,
  run: null,
  stuck: false,
  offer: null,
  plans: [],
  planning: false,
  ownTimers: [],
  usage: null,
  todo: [],
  title: null,
  name: null,
  anchors: {},
  aside: null,
  servers: [],
  hint: null,
}

const UNKNOWN: Helper = {
  id: '',
  parent: null,
  kind: 'agent',
  title: null,
  tool: null,
  // Only what is said to run does.
  state: 'done',
  note: null,
  canStop: false,
  inside: START,
}

/** The next turn for the goal begins by itself, right after this one. */
const pursues = (state: ChatState) => state.goal?.status === 'active' && state.rested && !state.closed

export const isWorking = (state: ChatState) => state.busy || running(state).length > 0 || pursues(state)

/** The effort with which Codex works on by itself. It has a button of its own. */
export const PERSISTENT = 'persistent'

const effortOf = (state: ChatState) => state.settings.find((setting) => setting.kind === 'effort')

export const isPersistent = (state: ChatState) => effortOf(state)?.value === PERSISTENT

export const canPersist = (state: ChatState) =>
  effortOf(state)?.options.some((option) => option.value === PERSISTENT) ?? false

/** The name after a slash at the beginning, and what follows it. */
const commandIn = (text: string) => {
  const [, name, rest] = /^\/(\S+)\s*([\s\S]*)$/.exec(text) ?? []
  return name === undefined ? null : { name, rest: rest!.trim() }
}

const isGoalAction = (word: string): word is GoalAction => ['pause', 'resume', 'clear'].includes(word)

/** Whether closing it would end something. */
export const goesOn = (state: ChatState) => isWorking(state) || state.asks.length > 0

/**
 * Whether nothing goes on before the user has said something. A dispatch that
 * has its result only asks out of politeness, and without one it is stuck.
 */
export const needsUser = (state: ChatState) =>
  state.asks.length > 0 ||
  state.offer !== null ||
  state.plans.length > 0 ||
  (!state.closed && ((state.asking && state.run === null) || state.stuck))

/** Whether something is in the queue that does not go out by itself now. */
export const isHeld = (state: ChatState) => !state.busy && state.queue.length > 0

/** What the user or the tool calls it, or else what the user has asked for first. */
export function titleOf(state: ChatState | undefined): string | undefined {
  const name = state?.name ?? state?.title
  if (name) return name
  const said = state?.items.find((item) => item.kind === 'text' && item.role === 'user')
  if (said?.kind !== 'text') return
  const { text, files } = split(spoken(said.text))
  return shortTitle(text) || files.map(nameOf).join(', ').slice(0, 80)
}

/** What the agent has said last, unless the user has written since. */
function lastWords(items: Item[]): string {
  const last = items.findLast((item) => item.kind === 'text' && item.role !== 'thought')
  return last?.kind === 'text' && last.role === 'agent' ? last.text : ''
}

/** The words with the question that the user still has to answer. A new one counts more than an old one. */
function questionOf({ items, owed }: ChatState): string {
  const words = lastWords(items)
  return owed !== null && !asksInText(words) ? owed : words
}

/** What the user should hear of it. While it works that changes all the time, so there is nothing. */
function saidBy(state: ChatState): string | undefined {
  const [ask] = state.asks
  if (!ask && state.busy) return
  // A command must stay as it is, because the user decides about it.
  if (ask) return cut(ask.questions[0]?.text || ask.detail) || undefined
  return (state.asking ? lastPart(questionOf(state)) : plain(lastWords(state.items))) || undefined
}

/** Nothing if there is no list, or nothing is left of it. */
function leftOf({ todo }: ChatState): Progress | undefined {
  const done = todo.filter((step) => step.state === 'done').length
  return done < todo.length ? { done, total: todo.length } : undefined
}

export const running = (state: ChatState) => state.helpers.filter((helper) => helper.state === 'running')

/** Begins the ids of messages from the user in this window. */
const SENT = 'sent-'

/** Takes a message back that the tool never got, so that it can be sent again. */
function withdraw(state: ChatState, id: string): ChatState {
  const last = state.items.at(-1)
  if (last?.kind !== 'text' || last.id !== id) return state
  state.items.pop()
  if (state.author === 'user') {
    const { text, files } = split(last.text)
    return {
      ...state,
      draft: [text, state.draft].filter(Boolean).join('\n'),
      files: [...new Set([...files, ...state.files])],
    }
  }
  return state.author === 'start' ? { ...state, undelivered: last.text } : state
}

/**
 * All that has happened at once, which can be a whole conversation. `cut` says
 * that a turn which ends here was not finished.
 */
export function reduce(before: ChatState, events: ChatEvent[], cut = false): ChatState {
  const state = { ...before, items: [...before.items] }
  const { items } = state
  const places = new Map(items.map((item, i) => [item.id, i]))
  const put = (item: Item) => {
    const at = places.get(item.id) ?? items.length
    places.set(item.id, at)
    items[at] = item
  }
  const get = (id: string) => items[places.get(id) ?? -1]
  /**
   * The agent itself does nothing and asks nothing any more. Some tools do not
   * report the end of each step, so after a good turn they count as done.
   */
  const rest = (finished: boolean) => {
    state.busy = false
    state.planning = false
    state.resting = null
    state.since = null
    state.asks = state.asks.filter((ask) => ask.helper !== null)
    items.forEach((item, i) => {
      if (item.kind === 'tool' && item.state === 'running') {
        items[i] = { ...item, state: finished && !cut ? 'done' : 'stopped' }
      }
    })
  }
  /** Gives the last message back if the tool has not reacted to it. */
  const takeBack = () => {
    const last = items.at(-1)
    if (last?.kind !== 'text' || !last.id.startsWith(SENT)) return
    places.delete(last.id)
    Object.assign(state, withdraw(state, last.id))
  }
  const helper = (id: string, change: (old: Helper) => Helper) => {
    const old = state.helpers.find((helper) => helper.id === id)
    if (old) state.helpers = state.helpers.map((helper) => (helper === old ? change(old) : helper))
    else state.helpers = [...state.helpers, change({ ...UNKNOWN, id })]
  }
  for (const event of events) {
    switch (event.type) {
      case 'slow':
        state.slow = event.errors
        break
      case 'started':
        state.slow = null
        break
      case 'ready':
        state.ready = true
        state.conversation = event.conversation ?? state.conversation
        break
      case 'working':
        state.busy = true
        state.endless = isPersistent(state)
        state.asking = state.stuck = state.rested = false
        state.suggested = null
        state.since ??= Date.now()
        break
      case 'text': {
        const { id, role, append } = event
        const old = get(id)
        const start = append && old?.kind === 'text' ? old.text : ''
        put({ kind: 'text', id, role, text: start + event.text })
        break
      }
      case 'tool': {
        const item = get(event.id)
        const old = item?.kind === 'tool' ? item : undefined
        put({
          kind: 'tool',
          id: event.id,
          title: event.title ?? old?.title ?? '',
          detail: event.detail ?? old?.detail ?? null,
          output: event.output ?? old?.output ?? null,
          state: event.state ?? old?.state ?? 'running',
        })
        break
      }
      case 'output': {
        const old = get(event.id)
        // A program can print without end, and only the last part matters then.
        if (old?.kind === 'tool') put({ ...old, output: ((old.output ?? '') + event.text).slice(-20_000) })
        break
      }
      case 'helper':
        if (event.state && event.state !== 'running') {
          state.asks = state.asks.filter((ask) => ask.helper !== event.id)
        }
        helper(event.id, (old) => {
          const now = event.state ?? old.state
          // The output of a task is one step, which ended as the task did.
          const end: ChatEvent[] = old.inside.items.some((item) => item.id === event.id)
            ? [{ type: 'tool', id: event.id, title: null, detail: null, output: null, state: now }]
            : []
          return {
            id: event.id,
            parent: event.parent ?? old.parent,
            kind: event.kind,
            title: event.title ?? old.title,
            tool: event.tool ?? old.tool,
            state: now,
            // What was said about an earlier run does not count any more.
            note: event.note ?? (event.state === 'running' ? null : old.note),
            canStop: now === 'running' && (event.can_stop || old.canStop),
            inside:
              now === 'running'
                ? old.inside
                : reduce(old.inside, [...end, { type: 'idle', error: null }], now !== 'done'),
          }
        })
        break
      case 'inside':
        helper(event.id, (old) => ({ ...old, inside: reduce(old.inside, event.events) }))
        break
      case 'settings':
        state.settings = event.settings
        if (!isPersistent(state)) state.calmEffort = effortOf(state)?.value ?? state.calmEffort
        break
      case 'commands':
        state.commands = event.commands
        break
      case 'goal':
        state.goal = event.goal
        break
      case 'timer': {
        const others = state.ownTimers.filter(({ id }) => id !== event.id)
        state.ownTimers = event.plan ? [...others, { id: event.id, ...event.plan }] : others
        break
      }
      case 'resting':
        state.resting = { until: event.until }
        break
      case 'awake':
        state.resting = null
        break
      case 'problem':
        state.error = event.error
        break
      case 'ask':
        state.asks = [...state.asks, event]
        break
      case 'answered':
        state.asks = state.asks.filter((ask) => ask.id !== event.id)
        break
      case 'suggested':
        state.suggested = event.text
        break
      case 'usage':
        state.usage = { used: event.used, size: event.size }
        break
      case 'todo':
        state.todo = event.steps
        break
      case 'titled':
        state.title = event.title
        break
      case 'anchor': {
        const id = event.message ?? items.findLast((item) => item.id.startsWith(SENT))?.id
        const { before, restore } = event
        if (id) state.anchors = { ...state.anchors, [id]: { before, restore } }
        break
      }
      case 'aside':
        if (state.aside?.id === event.id) {
          state.aside = { ...state.aside, text: event.text, error: event.error ?? undefined, done: true }
        }
        break
      case 'picture':
        put({ kind: 'picture', id: event.id, path: event.path })
        break
      case 'servers':
        state.servers = event.servers
        break
      case 'unsent':
        rest(false)
        takeBack()
        state.asking = state.owed !== null
        break
      case 'idle':
        // What an earlier conversation has said was not said now.
        if (state.busy) {
          state.rested = !event.error && !state.stopped
          state.asking = state.owed !== null || (state.rested && asksInText(lastWords(items)))
        }
        rest(!event.error && !state.stopped)
        state.error = state.failure = event.error ?? undefined
        break
      case 'closed':
        if (state.busy) takeBack()
        rest(false)
        state.asks = []
        state.ownTimers = []
        state.servers = []
        if (state.aside && !state.aside.done) state.aside = { ...state.aside, done: true }
        // They have ended with the tool.
        state.helpers = state.helpers.map((old) =>
          old.state === 'running'
            ? {
                ...old,
                state: 'stopped',
                canStop: false,
                inside: reduce(old.inside, [{ type: 'idle', error: null }], true),
              }
            : old,
        )
        state.closed = true
        state.slow = null
        state.error = state.failure = event.error ?? undefined
    }
  }
  return state
}

type Entry = {
  tool: Subscription
  state: ChatState
  chat: Chat
  /** The mode that the user chose here. A new chat has no conversation yet to keep it for. */
  mode?: string
  /** Only the text is left. What still comes from the tool does not count. */
  ended?: boolean
  /** What it has begun with, as long as it has no conversation of its own. */
  from?: From
  /** Began here. `asked` waits for the title that the tool finds. */
  naming?: 'new' | 'asked'
  /** The name that the tool does not know yet. */
  unwritten?: string
}

/** How long the tool may need for the files. */
const DRY_MS = 30_000
const RESTORE_MS = 120_000

/** What the user has chosen last in a chat with a tool. */
export type Chosen = Partial<Record<'model' | 'effort', string>>

export type Memory = {
  chosen: (tool: Subscription) => Chosen
  choose: (tool: Subscription, chosen: Chosen) => void
  /** The mode that the user has chosen in this conversation. */
  mode: (conversation: string) => string | undefined
  keepMode: (conversation: string, mode: string) => void
  /** Whether agents may plan messages for later without asking. */
  maySchedule?: () => boolean
  allowSchedules?: () => void
  /** Whether that time is still to come. */
  schedule?: (tool: Subscription, conversation: string, plan: Plan) => boolean
  /** `null` stands for all of the conversation. */
  unschedule?: (conversation: string, id: string | null) => void
  /** Whether a message whose time had come has reached the agent. */
  timerSent?: (id: string, ok: boolean) => void
  /** Whether the message is still wanted. */
  hasTimer?: (id: string) => boolean
  /** What the user calls a conversation. */
  name?: (tool: Subscription, conversation: string) => string | undefined
  /** An empty one takes the name back. */
  keepName?: (tool: Subscription, conversation: string, name: string) => void
  /** Whether a tool may find titles, which costs a little. */
  autoTitle?: () => boolean
}

const isTimer = ({ text }: Queued) => timerIn(text) !== null

/** What a model offers depends on it, so it comes first. */
const wishesOf = ({ model, effort }: Chosen): Wish[] => [
  ...(model === undefined ? [] : [{ kind: 'model' as const, value: model }]),
  // Persistent mode can use much more, so it never begins by itself.
  ...(effort === undefined || effort === PERSISTENT ? [] : [{ kind: 'effort' as const, value: effort }]),
]

/**
 * The chats of one project. They live outside of the views, because the same
 * one can be seen on both sides, and goes on while another tab is in front.
 */
export class Chats {
  private all = new Map<string, Entry>()
  /** Those that were closed, by their key, until their tools have ended. */
  private leaving = new Map<string, Set<Chat>>()
  private listeners = new Set<() => void>()
  private sent = 0
  private ended = 0
  private queued = 0
  /** Messages whose time had come, until it is known whether the agent has them. */
  private underWay = new Map<string, { id: string; item: string }[]>()
  /** While something changes in several steps, nobody hears of those in between. */
  private quiet = false

  constructor(
    private projectId: number,
    private memory: Memory = {
      chosen: () => ({}),
      choose: () => {},
      mode: () => undefined,
      keepMode: () => {},
    },
    /** Keeps what the user has not sent when a tab or Tandra is closed. */
    private drafts?: ChatDrafts,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  state = (key: string) => this.all.get(key)?.state

  /** Whether there is a chat, or a tool that has not ended yet. */
  has = (key: string) => this.all.has(key) || this.leaving.has(key)

  /** Does nothing if it is open already. */
  open(key: string, tool: Subscription, resume: string | null, mode?: string, from?: From) {
    if (this.all.has(key)) return
    // An earlier conversation keeps its model and effort, but the tools forget its mode.
    const earlier = resume ?? from?.conversation ?? null
    const wishes = earlier === null ? wishesOf(this.memory.chosen(tool)) : []
    const kept = mode ?? (earlier === null ? undefined : this.memory.mode(earlier))
    wishes.push({ kind: 'mode', value: kept ?? 'auto' })
    const chat = openChat(this.projectId, tool, earlier, from?.fork ?? null, wishes, (events) => {
      if (!this.isOpen(key, chat)) return
      // The turn can end in the same moment.
      const planning = this.state(key)?.planning ?? false
      this.together(() => {
        const before = this.state(key)
        this.change(key, (state) => reduce(state, events))
        const now = this.state(key)
        if (now?.conversation !== before?.conversation) this.keepMode(key)
        this.keepTitle(key, events)
        if (events.some(({ type }) => type === 'idle' || type === 'closed')) this.ended++
        // The next model does not have it, but the turn could go on for hours.
        if (before && now && isPersistent(before) && !isPersistent(now) && now.busy && now.endless) this.interrupt(key)
        this.goOn(key)
      })
      this.note(key, events, planning)
      this.tellRestored(key, events)
    })
    // Only Claude Code finds a title. A fork with another tool would have the same one as before.
    const name = resume === null ? null : (this.memory.name?.(tool, resume) ?? null)
    const titled = from?.title !== undefined && (tool === 'claude' && this.memory.autoTitle?.() ? { title: from.title } : { name: from.title })
    this.all.set(key, {
      tool,
      chat,
      // The new conversation does not know the mode of the other one.
      mode: from && kept !== undefined ? kept : mode,
      from,
      naming: resume === null ? 'new' : undefined,
      state: { ...START, conversation: resume, name, ...titled, ...this.unsent(key, tool, resume) },
    })
    this.tell()
    chat.opened.catch((error) => this.fail(key, chat, error, true))
  }

  /** What was left here the last time. The queue waits for a word of the user. */
  private unsent(key: string, tool: Subscription, conversation: string | null): Partial<ChatState> {
    const left = this.drafts?.get(conversation ? `${tool} ${conversation}` : key)
    if (!left) return {}
    const queue = left.queue.map((text) => ({ id: ++this.queued, text }))
    return { draft: left.draft, files: left.files, queue, stopped: queue.length > 0 }
  }

  private remember(key: string, before: ChatState) {
    const entry = this.all.get(key)
    if (!entry || !this.drafts) return
    const { draft, files, queue, conversation } = entry.state
    const moved = conversation !== before.conversation
    if (!moved && draft === before.draft && files === before.files && queue === before.queue) return
    if (moved) this.drafts.drop(before.conversation ? `${entry.tool} ${before.conversation}` : key)
    this.drafts.put(conversation ? `${entry.tool} ${conversation}` : key, {
      tool: entry.tool,
      draft,
      files,
      // The schedules know of the others.
      queue: queue.filter((one) => !isTimer(one)).map((one) => one.text),
    })
  }

  private keepMode(key: string) {
    const entry = this.all.get(key)
    const conversation = entry?.state.conversation
    if (conversation && entry.mode !== undefined) this.memory.keepMode(conversation, entry.mode)
  }

  /** Writes the name down once there is a conversation, and lets the tool find one if there is none. */
  private keepTitle(key: string, events: ChatEvent[]) {
    const entry = this.all.get(key)
    if (!entry) return
    const { tool, state, chat, naming } = entry
    const { conversation, name, title } = state
    if (conversation === null) return
    if (name !== null && this.memory.name?.(tool, conversation) !== name) this.memory.keepName?.(tool, conversation, name)
    if (entry.unwritten && state.settings.length > 0) {
      this.all.set(key, { ...entry, unwritten: undefined })
      chat.act({ type: 'name', name: entry.unwritten }).catch(() => {})
      return
    }
    if (naming === 'asked' && events.some(({ type }) => type === 'titled')) {
      this.all.set(key, { ...entry, naming: undefined })
      if (name === null && title) chat.act({ type: 'name', name: title }).catch(() => {})
    }
    if (naming !== 'new' || !events.some((event) => event.type === 'idle' && !event.error) || state.stopped) return
    const said = state.items.findLast((item) => item.kind === 'text' && item.role === 'user')
    // Those that Tandra has started have the title of their task.
    const wanted = tool === 'claude' && state.author === 'user' && name === null && this.memory.autoTitle?.()
    this.all.set(key, { ...entry, naming: wanted ? 'asked' : undefined })
    if (wanted && said?.kind === 'text') {
      chat.act({ type: 'title', about: split(said.text).text.slice(0, 2000) }).catch(() => {})
    }
  }

  /** `name` is empty if the title of the tool should count again. */
  rename(key: string, name: string) {
    const entry = this.all.get(key)
    if (!entry) return
    const { tool, state } = entry
    if (state.conversation !== null) this.memory.keepName?.(tool, state.conversation, name)
    // Without a name, the tool gets back what it had before.
    this.all.set(key, { ...entry, unwritten: name || titleOf({ ...state, name: null }) })
    this.change(key, (state) => ({ ...state, name: name || null }))
    this.keepTitle(key, [])
  }

  modeOf = (key: string) => this.all.get(key)?.mode

  /** The conversation whose messages are shown, also in a fork that has none of its own yet. */
  source(key: string): string | null {
    const entry = this.all.get(key)
    return entry?.state.conversation ?? entry?.from?.conversation ?? null
  }

  private act(key: string, act: Act) {
    const entry = this.all.get(key)
    return entry ? entry.chat.act(act) : Promise.resolve()
  }

  /** Who waits for the files to be back, or for their list. One at a time for each chat. */
  private restoring = new Map<string, { message: string; dry: boolean; settle: (answer: Restored | null) => void }>()

  /**
   * Brings the files back as they were before a message. `dry` only says which.
   * Gives `null` if the chat is gone, or is asked for another one already.
   */
  restore(key: string, message: string, dry: boolean): Promise<Restored | null> {
    const state = this.state(key)
    if (!state || this.restoring.has(key)) return Promise.resolve(null)
    const failed = (error: unknown): Restored => ({ files: [], done: false, error })
    if (isWorking(state)) return Promise.resolve(failed({ code: 'restore_busy', detail: '' }))
    return new Promise((resolve) => {
      const settle = (answer: Restored | null) => {
        clearTimeout(timer)
        if (this.restoring.get(key)?.settle === settle) this.restoring.delete(key)
        resolve(answer)
      }
      // The tool may have to start first.
      const timer = setTimeout(() => settle(failed({ code: 'restore_silent', detail: '' })), dry ? DRY_MS : RESTORE_MS)
      this.restoring.set(key, { message, dry, settle })
      this.act(key, { type: 'restore', message, dry }).catch((error) => settle(failed(error)))
    })
  }

  private tellRestored(key: string, events: ChatEvent[]) {
    const waits = this.restoring.get(key)
    if (!waits) return
    const answer = events.find((one) => one.type === 'restored' && one.message === waits.message && one.dry === waits.dry)
    if (answer?.type === 'restored') return waits.settle(answer)
    const end = events.find((one) => one.type === 'closed')
    if (end?.type === 'closed') waits.settle({ files: [], done: false, error: end.error ?? { code: 'restore_silent', detail: '' } })
  }

  hideTodo(key: string) {
    this.change(key, (state) => ({ ...state, todo: [] }))
  }

  /** Asks something beside the work. Neither the turn nor the conversation knows of it. */
  ask(key: string, question: string) {
    const id = `aside-${++this.queued}`
    this.change(key, (state) => ({
      ...state,
      draft: '',
      files: [],
      aside: { id, question, text: null, error: undefined, done: false },
    }))
    this.act(key, { type: 'aside', id, question }).catch((error) =>
      this.change(key, (state) => (state.aside?.id === id ? { ...state, aside: { ...state.aside, error, done: true } } : state)),
    )
  }

  closeAside(key: string) {
    this.change(key, (state) => ({ ...state, aside: null }))
  }

  /** Lets a server with tools try again. */
  connect(key: string, server: string) {
    this.act(key, { type: 'connect', server }).catch((error) => this.report(key, error))
  }

  /** Makes room in the conversation, at the latest after this turn. */
  compact(key: string) {
    const state = this.state(key)
    if (!state || state.closed) return
    const text = '/compact'
    if (!state.busy) {
      const held = state.held || (state.queue.length > 0 && (state.stopped || state.failure !== undefined))
      this.send(key, text, 'user', true)
      // This is no word about the rest of the queue.
      return this.change(key, (state) => ({ ...state, held }))
    }
    if (state.queue.some((one) => one.text === text)) return
    this.change(key, (state) => ({ ...state, queue: [...state.queue, { id: ++this.queued, text }] }))
  }

  /** Tells the user something that is no problem. */
  hint(key: string, hint: string) {
    this.change(key, (state) => ({ ...state, hint }))
  }

  private plan(key: string, plans: Plan[]) {
    const entry = this.all.get(key)
    const conversation = entry?.state.conversation
    if (!conversation) return
    for (const plan of plans) {
      if (this.memory.schedule?.(entry.tool, conversation, plan) === false) {
        this.report(key, { code: 'schedule_past', detail: '' })
      }
    }
  }

  /** From now on, agents plan without asking. */
  allowPlans(key: string) {
    const plans = this.state(key)?.plans ?? []
    this.memory.allowSchedules?.()
    this.refusePlans(key)
    this.plan(key, plans)
  }

  /** The user has allowed it somewhere else. */
  grantPlans() {
    for (const [key, { state }] of [...this.all]) {
      if (state.plans.length === 0) continue
      this.refusePlans(key)
      this.plan(key, state.plans)
    }
  }

  refusePlans(key: string) {
    this.change(key, (state) => ({ ...state, plans: [] }))
  }

  /** The work that a chat has dispatched is listed below it. */
  private note(key: string, events: ChatEvent[], planning: boolean) {
    const conversation = this.state(key)?.conversation
    if (!conversation) return
    for (const event of events) {
      if (event.type === 'unschedule') {
        this.change(key, (state) => ({ ...state, plans: state.plans.filter(({ id }) => event.id !== null && id !== event.id) }))
        this.memory.unschedule?.(conversation, event.id)
      }
      if (event.type === 'schedule') {
        const { id, message, when } = event
        if (planning || this.memory.maySchedule?.()) this.plan(key, [{ id, message, when }])
        else this.change(key, (state) => ({ ...state, plans: [...state.plans, { id, message, when }] }))
      }
      if (event.type !== 'dispatched') continue
      // Without this, the work is listed below its task.
      linkDispatch(this.projectId, event.id, 0, conversation).catch(() => {})
    }
  }

  /** Starts the tool again, with the conversation as it was. */
  reopen(key: string) {
    const entry = this.all.get(key)
    if (!entry) return
    this.close(key)
    this.open(key, entry.tool, entry.state.conversation, entry.mode, entry.state.conversation === null ? entry.from : undefined)
    const { draft, files, undelivered, offer } = entry.state
    const queue = entry.state.queue.filter((one) => !isTimer(one))
    // The queue waits for a word of the user.
    const stopped = queue.length > 0
    const { name, title } = entry.state
    this.change(key, (state) => ({ ...state, draft, files, queue, stopped, undelivered, offer, name, title }))
  }

  /** Sends what the user has written, or lets it wait for the end of the turn. */
  submit(key: string) {
    const state = this.state(key)
    if (!state || state.closed) return
    const written = compose(state.draft, state.files)
    if (!written.trim()) return
    const command = commandIn(written)
    if (command?.name === 'btw' && this.all.get(key)?.tool !== 'antigravity') {
      if (command.rest) this.ask(key, command.rest)
      else this.report(key, { code: 'aside_missing', detail: '' })
      return
    }
    const text = command?.name === 'schedule' && command.rest ? askToSchedule(command.rest) : written
    if (this.all.get(key)?.tool === 'codex' && this.steersGoal(key, state, text)) return
    if (!state.busy) return this.send(key, text)
    const id = ++this.queued
    this.together(() => {
      this.change(key, (state) => ({ ...state, draft: '', files: [], held: false, queue: [...state.queue, { id, text }] }))
      if (state.resting) this.goOn(key)
    })
  }

  /** Whether the text was no message, but about the goal of Codex. */
  private steersGoal(key: string, state: ChatState, text: string): boolean {
    const { name, rest } = commandIn(text) ?? {}
    if (name !== 'goal' && name !== PERSISTENT) return false
    const refuse = (code: string) => {
      this.report(key, { code, detail: '' })
      return true
    }
    if (!rest) return refuse('goal_missing')
    if (name === PERSISTENT) return state.settings.length > 0 && !canPersist(state) && refuse('no_persistent')
    if (!isGoalAction(rest)) return false
    this.change(key, (state) => ({ ...state, draft: '', files: [] }))
    this.goal(key, rest)
    return true
  }

  goal(key: string, action: GoalAction) {
    const entry = this.all.get(key)
    if (action === 'resume') {
      this.change(key, (state) => ({ ...state, stopped: false, held: false, error: undefined, failure: undefined }))
    }
    entry?.chat.goal(action).catch((error) => this.trouble(key, entry.chat, error))
  }

  /** Turns persistent mode on or off, only for this chat. */
  persist(key: string, on: boolean) {
    const state = this.state(key)
    const effort = state && effortOf(state)
    if (!state || !effort || !canPersist(state)) return
    const calm = effort.options.map((option) => option.value).filter((value) => value !== PERSISTENT)
    const value = on ? PERSISTENT : ([state.calmEffort, 'medium'].find((one) => one && calm.includes(one)) ?? calm[0])
    if (value) this.set(key, effort.id, value, false)
    // It could go on for hours.
    if (!on && state.busy && state.endless) this.interrupt(key)
  }

  /** Takes one out of the queue. With `edit` it comes back to the draft. */
  unqueue(key: string, id: number, edit = false) {
    this.change(key, (state) => {
      const one = state.queue.find((one) => one.id === id)
      if (!one || state.pushed === id) return state
      const { text, files } = split(spoken(one.text))
      return {
        ...state,
        queue: state.queue.filter((other) => other !== one),
        ...(edit && {
          draft: [state.draft, text].filter(Boolean).join('\n'),
          files: [...new Set([...state.files, ...files])],
        }),
      }
    })
  }

  /** Stops the turn, and goes on with this one from the queue. */
  push(key: string, id: number) {
    const entry = this.all.get(key)
    if (!entry || entry.state.closed || entry.state.pushed !== null) return
    this.together(() => {
      this.change(key, (state) => ({ ...state, pushed: id }))
      this.goOn(key)
    })
    // It is not `stopped`: a run of a dispatch would end with that.
    if (this.state(key)?.pushed !== id) return
    entry.chat.interrupt().catch((error) => {
      // The turn goes on, and so does the queue after it.
      if (this.isOpen(key, entry.chat)) this.change(key, (state) => ({ ...state, pushed: null, error }))
    })
  }

  /** Sends the next one from the queue once the agent rests. */
  private goOn(key: string) {
    const isOff = (id: string | undefined) => id !== undefined && this.memory.hasTimer?.(id) === false
    const dropped = this.state(key)?.queue.filter((one) => isOff(timerIn(one.text)?.id))
    if (dropped?.length) {
      this.change(key, (state) => ({ ...state, queue: state.queue.filter((one) => !dropped.includes(one)) }))
    }
    const state = this.state(key)
    if (!state || state.closed || state.queue.length === 0) return
    if (state.busy) return this.interject(key, state)
    const { pushed, queue } = state
    if (pushed === null && (state.stopped || !state.ready)) return
    // Nobody may be there to say that it goes on, so a timer does not wait for that.
    const waits = state.held || state.failure !== undefined
    const next = queue.find((one) => one.id === pushed) ?? (waits ? queue.find(isTimer) : queue[0])
    if (!next) return
    this.change(key, (state) => ({ ...state, pushed: null, queue: queue.filter((one) => one !== next) }))
    this.send(key, next.text, isTimer(next) ? 'timer' : 'user', true)
  }

  /** An agent that rests can hear the user, but only a new turn runs a command. */
  private interject(key: string, state: ChatState) {
    const next = state.held ? state.queue.find(isTimer) : state.queue[0]
    if (!next || !state.resting || state.pushed !== null || state.stopped) return
    const command = commandIn(next.text)?.name
    if (command && state.commands?.some(({ name }) => name === command)) return this.push(key, next.id)
    const { chat } = this.all.get(key)!
    const id = `${SENT}${++this.sent}`
    const item: Item = { kind: 'text', id, role: 'user', text: next.text }
    const { owed } = state
    this.follow(key, next.text, id)
    this.change(key, (state) => ({
      ...state,
      owed: isTimer(next) ? owed : null,
      author: isTimer(next) ? 'timer' : 'user',
      run: state.run === 'on' ? 'on' : null,
      planning: state.planning || asksToSchedule(next.text),
      queue: state.queue.filter((one) => one !== next),
      items: [...state.items, item],
    }))
    chat.steer(next.text).catch((error) => {
      if (!this.isOpen(key, chat)) return
      this.change(key, (state) => withdraw({ ...state, owed, items: [...state.items] }, id))
      this.report(key, error)
    })
    this.goOn(key)
  }

  attach(key: string, paths: string[]) {
    this.change(key, (state) => ({ ...state, files: [...new Set([...state.files, ...paths])] }))
  }

  detach(key: string, path: string) {
    this.change(key, (state) => ({ ...state, files: state.files.filter((file) => file !== path) }))
  }

  /** Sends a message whose time has come, or lets it wait for the end of the turn. */
  remind(key: string, text: string) {
    if (this.state(key)?.closed) this.reopen(key)
    const state = this.state(key)
    if (!state) return
    const id = timerIn(text)?.id
    const waits = state.queue.some((one) => timerIn(one.text)?.id === id)
    this.together(() => {
      if (state.busy) {
        // They do not pile up.
        if (waits) return
        this.change(key, (state) => ({ ...state, queue: [...state.queue, { id: ++this.queued, text }] }))
        return this.goOn(key)
      }
      // One that is held would hold up all later ones.
      this.change(key, (state) => ({ ...state, queue: state.queue.filter((one) => timerIn(one.text)?.id !== id) }))
      this.send(key, text, 'timer')
    })
  }

  /** What the user writes stays if the text is from Tandra or from the queue. */
  send(key: string, text: string, author: Author = 'user', queued = false) {
    const entry = this.all.get(key)
    if (!entry || entry.ended) return
    // The tool changes its mode by itself for this command.
    if (author === 'user' && entry.tool === 'claude' && commandIn(text)?.name === 'plan') {
      this.all.set(key, { ...entry, mode: 'plan' })
      this.keepMode(key)
    }
    const id = `${SENT}${++this.sent}`
    if (author === 'timer') this.follow(key, text, id)
    this.change(key, (state) => ({
      ...state,
      busy: true,
      since: Date.now(),
      ...(author === 'user' && !queued && { draft: '', files: [] }),
      stopped: false,
      // Nobody is there who wants the rest of the queue to go out, too.
      held:
        author === 'timer' &&
        (state.stopped || state.held || state.failure !== undefined) &&
        state.queue.some((one) => !isTimer(one)),
      planning: author === 'user' && asksToSchedule(text),
      author,
      run: author === 'run' || state.run === 'on' ? 'on' : null,
      undelivered: author === 'start' ? null : state.undelivered,
      asking: false,
      owed: author !== 'timer' ? null : state.asking ? questionOf(state) : state.owed,
      stuck: false,
      offer: author === 'timer' ? state.offer : null,
      hint: null,
      error: undefined,
      failure: undefined,
      items: [...state.items, { kind: 'text', id, role: 'user', text }],
    }))
    entry.chat.send(text, author === 'user').catch((error) => {
      if (!this.isOpen(key, entry.chat)) return
      this.change(key, (state) => withdraw({ ...state, asking: state.owed !== null, items: [...state.items] }, id))
      this.fail(key, entry.chat, error)
    })
  }

  /** Sends what the tool did not get when it should have taken over a task. */
  deliver(key: string) {
    const text = this.state(key)?.undelivered
    if (text) this.send(key, text, 'start')
  }

  /** The dispatch is over. A turn that somebody else has begun after its result does not belong to it. */
  leaveRun(key: string, finished: boolean) {
    this.change(key, (state) => ({ ...state, run: finished && state.busy && state.author !== 'run' ? null : state.run && 'over' }))
  }

  /** Says whether the run of a chat rests without a result. */
  setStuck(key: string, stuck: boolean) {
    if (this.state(key)?.stuck !== stuck) this.change(key, (state) => ({ ...state, stuck }))
  }

  /** Lets the user say which handoff is meant. */
  offer(key: string, offer: Offer) {
    this.change(key, (state) => ({ ...state, offer }))
  }

  /** Gives the offer to the first one who asks, so that nothing starts twice. */
  takeOffer(key: string): Offer | null {
    const offer = this.state(key)?.offer ?? null
    if (offer) this.change(key, (state) => ({ ...state, offer: null }))
    return offer
  }

  write(key: string, draft: string) {
    this.change(key, (state) => ({ ...state, draft }))
  }

  prepare(key: string) {
    const entry = this.all.get(key)
    if (entry?.state.settings.length !== 0 || entry.state.closed) return
    entry.chat.prepare().catch((error) => this.trouble(key, entry.chat, error))
  }

  /** The tool says afterwards what it has really become. `keep` is for new chats, too. */
  set(key: string, id: string, value: string, keep = value !== PERSISTENT) {
    const entry = this.all.get(key)
    if (!entry) return
    const settings = entry.state.settings.map((s) => (s.id === id ? { ...s, value } : s))
    const kind = settings.find((s) => s.id === id)?.kind
    // Every new chat starts with the same mode, so that one only counts for this conversation.
    if (keep && (kind === 'model' || kind === 'effort')) {
      this.memory.choose(entry.tool, { ...this.memory.chosen(entry.tool), [kind]: value })
    }
    if (kind === 'mode') {
      this.all.set(key, { ...entry, mode: value })
      this.keepMode(key)
    }
    this.change(key, (state) => ({ ...state, settings, error: undefined }))
    entry.chat.set(id, value).catch((error) => this.trouble(key, entry.chat, error))
  }

  /** Says whether the answer has reached the tool. */
  async answer(key: string, ask: string, answer: Answer): Promise<boolean> {
    const entry = this.all.get(key)
    if (!entry) return false
    try {
      await entry.chat.answer(ask, answer)
      return true
    } catch (error) {
      this.trouble(key, entry.chat, error)
      return false
    }
  }

  look(key: string, helper: string) {
    // What was there stays if this fails, for example because the chat ends.
    this.all.get(key)?.chat.look(helper).catch(() => {})
  }

  stop(key: string, helper: string) {
    const entry = this.all.get(key)
    entry?.chat.stop(helper).catch((error) => this.report(key, error))
  }

  interrupt(key: string) {
    const entry = this.all.get(key)
    this.change(key, (state) => ({ ...state, stopped: true }))
    entry?.chat.interrupt().catch((error) => this.trouble(key, entry.chat, error, { busy: false, since: null }))
  }

  close(key: string): Promise<unknown> {
    const entry = this.all.get(key)
    if (!entry) return Promise.resolve()
    this.all.delete(key)
    this.restoring.get(key)?.settle(null)
    this.loseTimers(key, entry.state)
    const left = this.leave(key, entry.chat)
    this.tell()
    return left.catch(() => {})
  }

  /**
   * Ends the tool, and leaves the text on the screen with the reason. Resolves
   * when no tool runs under this key any more, also none that was closed before.
   */
  async end(key: string, reason: unknown) {
    const entry = this.all.get(key)
    const tools = new Set(this.leaving.get(key))
    if (entry && !entry.ended) {
      this.restoring.get(key)?.settle(null)
      tools.add(entry.chat)
      const { state } = entry
      // What the user wrote without an answer comes back to the draft. For all else the turn ends first,
      // so that the instruction of a run is not offered again.
      const ends: ChatEvent[] = [{ type: 'closed', error: null }]
      if (state.author !== 'user') ends.unshift({ type: 'idle', error: null })
      const closed = state.closed ? state : reduce(state, ends, true)
      // Nor is one that the tool never got: that would start stopped work a second time.
      const left: ChatState = { ...closed, undelivered: null, error: closed.error ?? reason }
      this.settle(key, left)
      this.loseTimers(key, left)
      this.all.set(key, { ...entry, ended: true, state: { ...left, queue: left.queue.filter((one) => !isTimer(one)) } })
      this.remember(key, state)
    }
    const left = Promise.all([...tools].map((chat) => this.leave(key, chat)))
    if (entry && !entry.ended) this.tell()
    try {
      await left
    } catch (error) {
      if (this.all.get(key)?.ended) this.report(key, error)
      throw error
    }
  }

  /** Closes those that no tab shows any more. */
  keepOnly(keys: string[]) {
    for (const key of [...this.all.keys()]) if (!keys.includes(key)) this.close(key)
  }

  /** The open chat that uses this conversation. */
  toolOf = (key: string): Subscription | undefined => this.all.get(key)?.tool

  find(tool: Subscription, conversation: string): string | undefined {
    for (const [key, entry] of this.all) {
      if (entry.tool === tool && entry.state.conversation === conversation) return key
    }
  }

  /** What they do now, as JSON, so that the same is equal to itself. */
  now = () =>
    JSON.stringify(
      [...this.all].map(([chat, { tool, state }]): Local => ({
        tool,
        id: state.conversation,
        state: needsUser(state) ? 'waiting' : isWorking(state) ? 'busy' : 'idle',
        chat,
        title: titleOf(state),
        said: saidBy(state),
        todo: leftOf(state),
        end: state.failure !== undefined ? 'failed' : state.stopped ? 'stopped' : undefined,
        open: goesOn(state) || undefined,
        run: state.run !== null || undefined,
      })),
    )

  /** Waits for the end of the turn. The state is gone if the chat is closed. */
  rest(key: string): Promise<ChatState | undefined> {
    return new Promise((resolve) => {
      const look = () => {
        const state = this.state(key)
        if (state?.busy) return
        this.listeners.delete(look)
        resolve(state)
      }
      this.listeners.add(look)
      look()
    })
  }

  /**
   * Waits until the tool has answered a first message. Gives the error if it
   * never will, which is empty if the tool has not said why.
   */
  began(key: string): Promise<{ error: unknown } | null> {
    return new Promise((resolve) => {
      const look = () => {
        const state = this.state(key)
        const answered = !state || state.items.some(({ id }) => !id.startsWith(SENT))
        const failed = !answered && (state.closed || state.failure !== undefined)
        if (!answered && !failed && state.busy) return
        this.listeners.delete(look)
        resolve(failed ? { error: state.failure ?? state.error } : null)
      }
      this.listeners.add(look)
      look()
    })
  }

  /** Shows a problem that did not come from the tool. */
  report(key: string, error: unknown) {
    this.change(key, (state) => ({ ...state, error }))
  }

  /** Counts the turns that have ended, also those after which a waiting message was sent at once. */
  turnsEnded = () => this.ended

  working = () => [...this.all.values()].filter(({ state }) => isWorking(state)).length

  private isOpen(key: string, chat: Chat) {
    const entry = this.all.get(key)
    return entry?.chat === chat && !entry.ended
  }

  /** Closes the tool, and remembers it for as long as it may still run. */
  private async leave(key: string, chat: Chat) {
    const tools = this.leaving.get(key) ?? new Set()
    this.leaving.set(key, tools.add(chat))
    await chat.close()
    tools.delete(chat)
    if (tools.size === 0 && this.leaving.get(key) === tools) this.leaving.delete(key)
  }

  /** The message or the tool itself has failed, so there is no turn. */
  private fail(key: string, chat: Chat, error: unknown, closed = false) {
    const closes = closed ? { closed } : {}
    this.trouble(key, chat, error, { busy: false, since: null, failure: error, ...closes })
  }

  /** Something beside the turn has failed, which goes on. */
  private trouble(key: string, chat: Chat, error: unknown, more: Partial<ChatState> = {}) {
    if (this.isOpen(key, chat)) this.change(key, (state) => ({ ...state, ...more, error }))
  }

  private change(key: string, next: (state: ChatState) => ChatState) {
    const entry = this.all.get(key)
    if (!entry) return
    const state = next(entry.state)
    this.all.set(key, { ...entry, state })
    this.remember(key, entry.state)
    this.settle(key, state)
    this.tell()
  }

  private follow(key: string, text: string, item: string) {
    const id = timerIn(text)?.id
    if (id) this.underWay.set(key, [...(this.underWay.get(key) ?? []), { id, item }])
  }

  /** Says of each timer whether it has arrived, as soon as that is known. */
  private settle(key: string, state: ChatState) {
    const all = this.underWay.get(key)
    if (!all) return
    const known = all.flatMap((one) => {
      const at = state.items.findIndex(({ id }) => id === one.item)
      if (at < 0) return [{ one, ok: false }]
      const answered = state.items.slice(at + 1).some(({ id }) => !id.startsWith(SENT))
      if (answered) return [{ one, ok: true }]
      return state.busy ? [] : [{ one, ok: !state.closed && state.failure === undefined }]
    })
    if (known.length === 0) return
    this.underWay.set(key, all.filter((one) => !known.some((other) => other.one === one)))
    for (const { one, ok } of known) this.memory.timerSent?.(one.id, ok)
  }

  /** Those that have not arrived do not come any more. */
  private loseTimers(key: string, state: ChatState) {
    const ids = (this.underWay.get(key) ?? []).map(({ id }) => id)
    this.underWay.delete(key)
    ids.push(...state.queue.flatMap((one) => timerIn(one.text)?.id ?? []))
    for (const id of new Set(ids)) this.memory.timerSent?.(id, false)
  }

  private together(work: () => void) {
    this.quiet = true
    try {
      work()
    } finally {
      this.quiet = false
    }
    this.tell()
  }

  private tell() {
    if (this.quiet) return
    for (const listener of [...this.listeners]) listener()
  }
}
