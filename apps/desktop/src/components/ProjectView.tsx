import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AGENTS, type Local, type Now, startRun, takeOver, TOOL_OF, writeHandoff } from '../agents'
import {
  acceptDispatch,
  allowDispatch,
  cancelDispatch,
  type Claimed,
  type Conversation,
  deleteConversation,
  listConversations,
  listDispatchLinks,
  listTasks,
  openIn,
  type Program,
  type Project,
  readChanges,
  retryDispatch,
  setAutoDispatch,
  type Subscription,
  type Task,
} from '../api'
import { ChatDrafts } from '../chatDrafts'
import { SentToCloud } from '../cloud'
import { Comments, CommentsContext, describeComments, type Reader } from '../comments'
import { Chats, type From, goesOn, needsUser, titleOf } from '../chats'
import { Drafts } from '../drafts'
import type { Runner } from '../dispatch'
import { isNew, useLoaded, useRefresh } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { openerIcon, openerName, useOpeners } from '../openers'
import { EMPTY, forget, keep, keyOf, open, openBehind, type Panes, show as front, type Shown } from '../panes'
import { useShortcuts } from '../shortcuts'
import type { TabId } from '../sidebar'
import { tabIds } from './tablist'
import { readTabs, saveTabs } from '../tabs'
import { Broken } from './Broken'
import { BrowseTabs, firstTab } from './BrowseTabs'
import { addTaskChat, readTaskChats } from '../taskChats'
import { fromPlan, type Schedule, type Schedules } from '../schedules'
import { needOf } from '../tasks'
import { timerText } from '../timers'
import { guessLink } from '../tree'
import { BROWSE_WIDTH, PREVIEW_MIN, type ChangeSettings, nameIn, useSettings, withArchived, withMode, withName } from '../settings'
import { Changes } from './Changes'
import type { Restart } from './Chat'
import { CloudDialog } from './Cloud'
import { type ChatFilter, Conversations, DeleteDialog, NO_FILTER, type Doomed } from './Conversations'
import { AutoDispatchSwitch, type DispatchAct, isActive, isUnstarted } from './Dispatch'
import { RenameChatDialog } from './Dialogs'
import { Editor } from './Editor'
import { FileSearch } from './FileSearch'
import { titleOfCommit } from './Commits'
import { Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'
import { NewChatButton } from './NewChat'
import { type AllPulls, PullList } from './Pulls'
import { type ChatOfTask, Tasks } from './Tasks'
import { type CloudRequest, Terminals } from './Terminals'

/** Enough for the start of a chat with each agent, and to hand a task over. */
const WORK_MIN = 215
const TERMINALS_MIN = 120
const SPLITTER = 8
/** Reading the changes can take half a second of several programs, so it is not done all the time. */
const CHANGES_MS = 2_000
/** While they are not on the screen, only their number is. */
const CHANGES_BEHIND_MS = 5_000
/** A chat without a tab ends so long after its last word. */
const BEHIND_MS = 10_000

/** Brings a tab to the front, on the side where it is. */
function toFront(panes: Panes, key: string | undefined): Panes {
  const at = panes.groups.findIndex((group) => group.tabs.some((tab) => tab.key === key))
  return key !== undefined && at >= 0 ? front(panes, at, key) : panes
}

/** What to show, chosen outside of the view of the project. */
export type Target =
  | { task: number }
  /** Only one of its lists. */
  | { tab: TabId }
  /** `mine` says that it was a chat of this window. */
  | { agent: Now; mine?: boolean }
  | { file: string }
  | { conversation: Conversation }
  /** A message whose time has come. */
  | { remind: Schedule; behind: boolean }
  | { open: { tool: Subscription; id: string } }
  | { begin: { tool: Subscription; message?: string; behind?: boolean } }
  /** A schedule that begins a conversation of its own. */
  | { start: Schedule; behind: boolean }

/** What the user can see of a project. */
export type Visible = { chats: string[]; tasks: number[]; terminal: Program | null }

export function ProjectView(props: {
  project: Project
  active: boolean
  target: Target | undefined
  /** Counts the changes of tasks that the user has made by hand. */
  edits: number
  /** The tasks that the user has deleted. */
  deleted: number[]
  /** Of all projects. */
  agents: Now[]
  pulls: AllPulls
  /** The dispatches of this project that this window runs. */
  runs: Claimed[]
  runner: Runner
  schedules: Schedules
  browse: boolean
  onSettings: ChangeSettings
  onLive: (id: number, count: number) => void
  onLocal: (id: number, now: Local[]) => void
  onError: (error: unknown) => void
  /** A scheduled message was not sent. */
  onMissed: (schedule: Schedule, why: string) => void
  /** Gets what is in front now, as JSON of `Visible`. */
  onVisible: (id: number, visible: string) => void
  /** The user has done something with a dispatch here. */
  onTasks: () => void
  /** A conversation is gone, also for the projects around this one. */
  onDeleted: () => void
  /** The project as it has just been saved. */
  onProject: (project: Project) => void
  /** Looks again whether the folders of the projects are there. */
  onCheck: () => Promise<void>
}) {
  const { project, active, target, runs, runner, browse, onLive, onLocal, onError, onCheck } = props
  const { exists } = project
  /** For what goes on while the folder disappears. */
  const there = useRef(exists)
  there.current = exists
  const t = useTexts()
  const settings = useSettings()
  const [tab, setTab] = useState<TabId>(() => firstTab(settings.tabs, !!project.general))
  const [drafts] = useState(() => new Drafts(project.id))
  const [chatDrafts] = useState(() => new ChatDrafts(project.id))
  // The tabs are open again after a restart, and so is what was not saved.
  const [shownIn, setPanes] = useState<Panes>(() =>
    drafts.dirty().reduce((all, path) => openBehind(all, { type: 'file', path }), project.exists ? readTabs(project.id) : EMPTY),
  )
  useEffect(() => {
    const all = [drafts, chatDrafts]
    const keepAll = () => all.forEach((one) => one.keep())
    window.addEventListener('pagehide', keepAll)
    return () => {
      window.removeEventListener('pagehide', keepAll)
      all.forEach((one) => one.stop())
    }
  }, [chatDrafts, drafts])
  const { groups, focus } = shownIn
  const pulls = props.pulls.answers[project.id]
  const openPulls = pulls?.value?.pulls.length ?? 0
  /** What is in front on the side that is in use. */
  const shown = groups[focus]?.tabs.find((tab) => tab.key === groups[focus]!.current)?.item
  const show = (item: Shown) => setPanes((p) => open(p, item))
  const keepName = (one: { tool: Subscription; id: string }, name: string) =>
    latest.current.onSettings(({ names }) => ({ names: withName(names, one, name) }))
  const [sent] = useState(() => new SentToCloud(project.id))
  const [cloudOpen, setCloudOpen] = useState(false)
  /** Work for the cloud that is not sent yet. */
  const [cloudText, setCloudText] = useState('')
  const [cloud, setCloud] = useState<CloudRequest>()
  const [comments] = useState(() => new Comments(project.id))
  /** The conversation that the user wants to call something else. */
  const [renamed, setRenamed] = useState<Conversation>()
  /** For the chats, which live longer than one render. */
  const latest = useRef({ settings, onSettings: props.onSettings, schedules: props.schedules, onMissed: props.onMissed })
  latest.current = { settings, onSettings: props.onSettings, schedules: props.schedules, onMissed: props.onMissed }
  const [chats] = useState(
    () =>
      new Chats(project.id, {
        chosen: (tool) => latest.current.settings.chatDefaults[tool] ?? {},
        choose: (tool, chosen) =>
          latest.current.onSettings({
            chatDefaults: { ...latest.current.settings.chatDefaults, [tool]: chosen },
          }),
        mode: (conversation) => latest.current.settings.chatModes[conversation],
        keepMode: (conversation, mode) =>
          latest.current.onSettings({
            chatModes: withMode(latest.current.settings.chatModes, conversation, mode),
          }),
        maySchedule: () => latest.current.settings.selfSchedule,
        allowSchedules: () => latest.current.onSettings({ selfSchedule: true }),
        schedule: (tool, chat, plan) => {
          const chatTitle = titleOf(chats.state(chats.find(tool, chat) ?? ''))
          const one = fromPlan(plan, { project: project.id, tool, chat, chatTitle }, new Date())
          if (one) latest.current.schedules.save(one)
          return one !== null
        },
        unschedule: (chat, id) => latest.current.schedules.removeFrom(chat, id),
        timerSent: (id, ok) => latest.current.schedules.settle(id, ok),
        hasTimer: (id) => latest.current.schedules.has(id),
        name: (tool, id) => nameIn(latest.current.settings.names, { tool, id }),
        keepName: (tool, id, name) => keepName({ tool, id }, name),
        autoTitle: () => latest.current.settings.autoTitle,
      }, chatDrafts),
  )
  useEffect(() => {
    if (settings.selfSchedule) chats.grantPlans()
  }, [chats, settings.selfSchedule])
  const working = useSyncExternalStore(chats.subscribe, chats.working)
  const turnsEnded = useSyncExternalStore(chats.subscribe, chats.turnsEnded)
  const [running, setRunning] = useState(0)
  /** Conversations that go on in a terminal: the tool and the id. */
  const [inTerminals, setInTerminals] = useState<string[]>([])
  const [lastChat] = useState(() => {
    const open = shownIn.groups.flatMap((group) => group.tabs.map(({ item }) => (item.type === 'chat' ? item.number : 0)))
    return { current: Math.max(chatDrafts.last(), ...open) }
  })
  const newNumber = () => (lastChat.current = chatDrafts.next(lastChat.current))
  /** Chats that go on without a tab, by their keys. */
  const [behind, setBehind] = useState<Record<string, Shown>>({})
  const isShown = (key: string) => groups.some((group) => group.tabs.some((tab) => tab.key === key))
  /** Shows a chat that is open here, also one without a tab. */
  const bring = (key: string | undefined) =>
    setPanes((p) => {
      const item = key === undefined || p.groups.some((group) => group.tabs.some((tab) => tab.key === key)) ? undefined : behind[key]
      return item ? open(p, item, true) : toFront(p, key)
    })
  /** `behind` leaves the tab in front where it is: nobody has asked for this chat now. */
  const newChat = (tool: Subscription, message?: string, behind = false): string => {
    const item: Shown = { type: 'chat', tool, number: newNumber(), quiet: behind }
    if (message) {
      chats.open(keyOf(item), tool, null)
      chats.send(keyOf(item), message, 'start')
    } else chatDrafts.pass(tool, keyOf(item), [...groups.flatMap((group) => group.tabs.map((tab) => tab.key)), ...Object.keys(behind)])
    setPanes((p) => (behind ? openBehind(p, item) : open(p, item, true)))
    return keyOf(item)
  }
  /** Begins a chat with what was said in another one, or with nothing if there is no `from`. */
  const newFork = (tool: Subscription, from: From | undefined, start?: Restart, mode?: string) => {
    const item: Shown = { type: 'chat', tool, number: newNumber(), from, mode }
    const key = keyOf(item)
    chats.open(key, tool, null, mode, from)
    if (start) {
      chats.write(key, start.draft)
      chats.attach(key, start.files)
    }
    const { settings, onSettings } = latest.current
    const hints = [start?.hint, !settings.knowsForks && t.forkHint].filter(Boolean)
    if (hints.length > 0) chats.hint(key, hints.join(' '))
    if (!settings.knowsForks) onSettings({ knowsForks: true })
    setPanes((p) => open(p, item, true))
  }
  const restart = (key: string, tool: Subscription, start: Restart) => {
    const conversation = chats.source(key)
    const title = titleOf(chats.state(key))
    const from = conversation !== null && start.before !== null ? { conversation, fork: { upto: start.before }, title: title && t.forkTitle(title) } : undefined
    newFork(tool, from, start, chats.modeOf(key))
  }
  const forkAll = (tool: Subscription, conversation: string, title: string) =>
    newFork(tool, { conversation, fork: { upto: null }, title: t.forkTitle(title) })
  const rename = (c: Conversation, name: string) => {
    const key = chats.find(c.tool, c.id)
    if (key) chats.rename(key, name)
    else keepName(c, name)
  }
  const archive = (all: Conversation[], on: boolean) =>
    props.onSettings(({ archived }) => ({ archived: all.reduce((now, c) => withArchived(now, c, on), archived) }))
  const readers = (): Reader[] =>
    (JSON.parse(chats.now()) as Local[]).flatMap(({ chat, tool, title }) =>
      chat && !chats.state(chat)?.closed ? [{ key: chat, tool, label: title || t.newChatWith(t.programs[tool]) }] : [],
    )
  /** The user can still change the message before it goes out. */
  const sendComments = (to: string) => {
    const tool = (['claude', 'codex', 'antigravity'] as const).find((one) => one === to)
    let key = to
    if (tool) {
      key = newChat(tool)
      chats.open(key, tool, null)
    }
    const state = chats.state(key)
    if (!state) return
    chats.write(key, [state.draft, describeComments(comments.all(), t.commentsHead)].filter(Boolean).join('\n\n'))
    comments.clear()
    if (!tool) bring(key)
  }
  const commenting = useRef({ readers, sendComments })
  commenting.current = { readers, sendComments }
  /** Stays the same, so that long changes are not drawn again and again. */
  const [shared] = useState(() => ({
    comments,
    readers: () => commenting.current.readers(),
    onSend: (to: string) => commenting.current.sendComments(to),
  }))
  /** The chats that were started here for a task, and the conversations that they became. */
  const [taken, setTaken] = useState<Record<string, number>>({})
  const [taskChats, setTaskChats] = useState(() => readTaskChats(project.id))
  /** Counts the changes made here, after each of which the tasks are loaded again. */
  const [changed, setChanged] = useState(0)
  const taking = useRef(new Set<number>())
  /**
   * Starts an agent that takes over the task, and cancels a dispatch that has
   * not started. Gives `false`, and starts nobody, while a dispatch runs.
   */
  const handOver = async (task: Task, to: Subscription) => {
    if (taking.current.has(task.id)) return true
    taking.current.add(task.id)
    try {
      // The list on the screen can be some seconds old.
      const fresh = (await listTasks(project.id)).find((one) => one.id === task.id)
      const dispatch = fresh?.latest_dispatch
      if (dispatch && isActive(dispatch)) return false
      if (dispatch && isUnstarted(dispatch)) await cancelDispatch(project.id, dispatch.id)
      const key = newChat(to, takeOver(task, to, t.languageName))
      setTaken((all) => ({ ...all, [key]: task.id }))
      return true
    } finally {
      taking.current.delete(task.id)
      setChanged((n) => n + 1)
    }
  }
  /**
   * For the chat that is handing over, which says why nobody starts. Says
   * whether somebody does.
   */
  const handOverFrom = async (key: string, task: Task, to: Subscription) => {
    try {
      if (await handOver(task, to)) return true
      chats.report(key, t.dispatchBusy)
    } catch (error) {
      chats.report(key, error)
    }
    return false
  }
  /** The dispatches whose command has not settled yet. */
  const acting = useRef(new Set<number>())
  const act = async (task: Task, what: DispatchAct) => {
    const dispatch = task.latest_dispatch
    if (!dispatch) return
    if (what === 'open') return bring(runner.chatOf(dispatch.id))
    if (acting.current.has(dispatch.id)) return
    acting.current.add(dispatch.id)
    onError(undefined)
    const change = {
      allow: allowDispatch,
      cancel: cancelDispatch,
      retry: retryDispatch,
      accept: acceptDispatch,
      stop: () => runner.stop(dispatch.id),
    }[what]
    // It is the work that is accepted, also from its review.
    const id = what === 'accept' ? (dispatch.work_id ?? dispatch.id) : dispatch.id
    try {
      await change(project.id, id)
    } catch (error) {
      onError(error)
    } finally {
      acting.current.delete(dispatch.id)
    }
    setChanged((n) => n + 1)
    props.onTasks()
  }
  const [saving, setSaving] = useState(false)
  const switchDispatch = async (on: boolean) => {
    if (saving) return
    setSaving(true)
    onError(undefined)
    try {
      await setAutoDispatch(project.id, on)
      props.onProject({ ...project, auto_dispatch: on })
      // Switching off takes dispatches out of the queue.
      setChanged((n) => n + 1)
    } catch (error) {
      onError(error)
    }
    setSaving(false)
  }
  /** The agent of a chat writes down where it is, and then the next one starts. */
  const passing = useRef(new Set<string>())
  const passOn = async (key: string, from: Subscription, to: Subscription) => {
    if (passing.current.has(key)) return
    passing.current.add(key)
    const request = crypto.randomUUID()
    const handoffs = async () =>
      (await listTasks(project.id)).filter(({ latest_handoff: last }) => last?.from === AGENTS[from] && last.to === AGENTS[to])
    try {
      const known = (await handoffs()).map((task) => task.latest_handoff!.id)
      chats.send(key, writeHandoff(from, to, request, t.languageName), 'tandra')
      const state = await chats.rest(key)
      if (!state || state.closed || state.stopped || state.error !== undefined) return
      const fresh = (await handoffs()).filter((task) => !known.includes(task.latest_handoff!.id))
      const mine = fresh.find((task) => task.latest_handoff!.request === request)
      if (mine && there.current) await handOverFrom(key, mine, to)
      // It waits there until the folder is back.
      else if (mine) chats.offer(key, { to, tasks: [mine] })
      // Another chat can have written them, so the user has to know.
      else if (fresh.length > 0) chats.offer(key, { to, tasks: fresh })
      else chats.report(key, t.noHandoff(t.programs[from], t.programs[to]))
    } catch (error) {
      chats.report(key, error)
    } finally {
      passing.current.delete(key)
    }
  }
  /** Without a task, nobody takes over. */
  const choose = (key: string, task?: Task) => {
    const offer = chats.takeOffer(key)
    if (!offer || !task) return
    handOverFrom(key, task, offer.to).then((started) => {
      // The user can choose again, unless there is a newer choice.
      if (!started && !chats.state(key)?.offer) chats.offer(key, offer)
    })
  }
  const now = useSyncExternalStore(chats.subscribe, chats.now)
  const todos = useMemo(
    () => Object.fromEntries((JSON.parse(now) as Local[]).flatMap(({ tool, id, todo }) => (id && todo ? [[`${tool} ${id}`, todo]] : []))),
    [now],
  )
  /** The programs in terminals that need an answer, as JSON. */
  const [blocked, setBlocked] = useState('[]')
  const tellBlocked = useCallback((programs: Local[]) => setBlocked(JSON.stringify(programs)), [])
  useEffect(() => {
    onLocal(project.id, [...JSON.parse(now), ...JSON.parse(blocked)] as Local[])
  }, [now, onLocal, project.id, blocked])
  /** Where the conversation is shown: the tab of a chat that began it, too. */
  const itemOf = (c: Conversation): Shown => {
    const key = chats.find(c.tool, c.id)
    const tabs = groups.flatMap((group) => group.tabs)
    return tabs.find((tab) => tab.key === key)?.item ?? behind[key ?? ''] ?? { type: 'conversation', conversation: c }
  }
  const chat = shown?.type === 'chat' || shown?.type === 'conversation' ? keyOf(shown) : ''
  const conversation = useSyncExternalStore(
    chats.subscribe,
    () => chats.state(chat)?.conversation ?? undefined,
  )
  useEffect(
    () => chats.keepOnly([...shownIn.groups.flatMap((group) => group.tabs.map((tab) => tab.key)), ...Object.keys(behind)]),
    [behind, chats, shownIn],
  )
  useEffect(() => {
    if (exists) saveTabs(project.id, shownIn, chats.state, chatDrafts)
  }, [chatDrafts, chats, exists, now, project.id, shownIn])
  const leaveBehind = (keys: string[]) =>
    setBehind((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key))))
  // One that has a tab again is a chat like all others.
  useEffect(() => {
    const again = Object.keys(behind).filter(isShown)
    if (again.length > 0) leaveBehind(again)
  }, [behind, shownIn])
  useEffect(() => {
    const over = Object.keys(behind).filter((key) => {
      const state = chats.state(key)
      if (!state) return true
      const isRun = runs.some((run) => runner.chatOf(run.id) === key)
      // The reason of a failure is only here.
      return !isRun && !goesOn(state) && !needsUser(state) && state.queue.length === 0 && state.failure === undefined
    })
    if (over.length === 0) return
    const timer = setTimeout(() => leaveBehind(over), BEHIND_MS)
    return () => clearTimeout(timer)
  }, [behind, chats, now, runner, runs])
  useEffect(() => () => chats.keepOnly([]), [chats])
  // The runner lets each run start only once, however often this is asked.
  // After `keepOnly`, which would close a chat whose tab is not there yet.
  // Without the folder it starts nothing, and the runner ends the run.
  useEffect(() => {
    if (!exists) return
    for (const run of runs) {
      runner.begin(run, () => {
        const tool = TOOL_OF[run.to]
        const item: Shown = { type: 'chat', tool, number: newNumber(), quiet: true }
        const key = keyOf(item)
        chats.open(key, tool, null)
        chats.send(key, startRun(run, t.languageName), 'run')
        setPanes((p) => openBehind(p, item))
        return { chats, key }
      })
    }
  }, [runs, runner, chats, t, exists])
  const [front, setFront] = useState<Program | null>(null)
  const { onVisible } = props
  const inFront = groups.flatMap((group) => group.tabs.filter((tab) => tab.key === group.current && !tab.asleep))
  const visible: Visible = {
    chats: inFront.filter(({ item }) => item.type === 'chat' || item.type === 'conversation').map((tab) => tab.key),
    tasks: inFront.flatMap(({ item }) => (item.type === 'task' ? [item.id] : [])),
    terminal: front,
  }
  const inSight = JSON.stringify(visible)
  useEffect(() => onVisible(project.id, inSight), [inSight, onVisible, project.id])
  /** The program in a terminal, and the conversation in the list, that should come to the front. */
  const [attend, setAttend] = useState<{ tool: Subscription }>()
  const [reveal, setReveal] = useState<{ tool: Subscription; id: string }>()
  const showAgent = ({ chat, tool, id, state }: Now, mine: boolean) => {
    const waits = (JSON.parse(blocked) as Local[]).some((one) => one.tool === tool)
    if (chat && (isShown(chat) || behind[chat])) bring(chat)
    else if (id && (mine || inTerminals.includes(`${tool} ${id}`))) showConversation(tool, id)
    else if (state === 'waiting' && waits) setAttend({ tool })
    else if (id) {
      setReveal({ tool, id })
      setRemoved((n) => n + 1)
    } else onError(t.chatGone)
  }
  /** The conversation to go on with. A new object for each click. */
  const [resume, setResume] = useState<{ conversation: Conversation }>()
  /** Counts deletions, after which the list is read again. */
  const [removed, setRemoved] = useState(0)
  /** Deleted conversations. A list that was being read may still have them. */
  const [gone, setGone] = useState<string[]>([])
  /** The groups of conversations that the user looks into. All others are folded away. */
  const [unfolded, setUnfolded] = useState<string[]>([])
  const [filter, setFilter] = useState<ChatFilter>(NO_FILTER)
  const [height, setHeight] = useState(300)
  /** The refresh icon turns once for each click. */
  const [turns, setTurns] = useState(0)
  const [refresh, refreshNow] = useRefresh(active)
  /** Files are not read while the folder is missing. */
  const files = useRef(refresh)
  if (exists) files.current = refresh
  const looking = (tab === 'changes' && browse) || shown?.type === 'change'
  const [seen] = useRefresh(active && exists, looking ? CHANGES_MS : CHANGES_BEHIND_MS)
  const [asked, setAsked] = useState(0)
  /** Counts what makes new changes likely. */
  const hurry = asked + turnsEnded
  const status = useLoaded(`${project.id}`, seen, () => readChanges(project.id), hurry, !exists)
  const git = status.value
  const root = git?.find((repo) => repo.path === '')
  const changes = git?.flatMap((repo) => repo.changes) ?? []
  const changeCount = changes.length
  // The list of projects is read less often, so this notices it first.
  useEffect(() => {
    if (status.error !== undefined && there.current) onCheck()
  }, [onCheck, status.error])
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    if (!exists) return () => refreshNow()
    setChecked(false)
  }, [exists, refreshNow])
  const tasks = useLoaded(`${project.id}`, refresh, () => listTasks(project.id), changed + props.edits)
  const openTasks = tasks.value?.filter((task) => task.status !== 'done').length ?? 0

  const needy = tasks.value?.filter((task) => needOf(task)).length ?? 0
  // This only makes it easier to find the way, so a failure is not worth a message.
  const links = useLoaded(`${project.id}`, Math.floor(refresh / 5), () => listDispatchLinks(project.id).catch(() => []), changed)
  useEffect(() => {
    for (const [key, task] of Object.entries(taken)) {
      const state = chats.state(key)
      const tool = state?.conversation && chats.toolOf(key)
      if (!tool || taskChats.some((one) => one.tool === tool && one.id === state.conversation)) continue
      setTaskChats(addTaskChat(project.id, { task, tool, id: state.conversation! }))
    }
  }, [chats, now, project.id, taken, taskChats])
  const showConversation = async (tool: Subscription, id: string) => {
    onError(undefined)
    const key = chats.find(tool, id)
    if (key && (isShown(key) || behind[key])) return bring(key)
    try {
      const all = (await listConversations(project.id)).flatMap((one) => one.conversations)
      const found = all.find((one) => one.tool === tool && one.id === id)
      if (!found) onError(t.chatGone)
      // It comes to the front there instead.
      else if (inTerminals.includes(`${tool} ${id}`)) setResume({ conversation: found })
      else show(itemOf(found))
    } catch (error) {
      onError(error)
    }
  }
  /** The last chat of each schedule. */
  const started = useRef(new Map<string, string>())
  const startSchedule = async (one: Schedule, behind: boolean) => {
    const last = chats.state(started.current.get(one.id) ?? '')
    const skip = (why: string) => {
      latest.current.schedules.miss(one.id)
      latest.current.onMissed(one, why)
    }
    // Two of them would do the same work in the same files. The user may want that.
    if (behind && last && goesOn(last)) return skip(t.scheduleStillRuns(one.title))
    const key = newChat(one.tool, one.prompt, behind)
    started.current.set(one.id, key)
    const failed = await chats.began(key)
    if (!failed || !behind) return
    const { error } = failed
    skip(t.scheduleNotStarted(one.title, error === undefined ? '' : typeof error === 'string' ? error : describeError(error, t)))
  }
  /** Goes on with the conversation, in the back if nobody looks at it. */
  const remind = async (one: Schedule, behind: boolean) => {
    const { schedules } = latest.current
    const { tool, chat: id, title } = one
    const missed = (why: string) => latest.current.onMissed(one, why)
    let key = chats.find(tool, id!)
    try {
      if (!key) {
        const group = (await listConversations(project.id)).find((one) => one.tool === tool)
        const conversation = group?.conversations.find((c) => c.id === id)
        // It may still be there when the list can be read again.
        if (!conversation && group?.error !== null) throw group?.error
        if (!conversation) {
          schedules.removeFrom(id!, null)
          return missed(t.scheduleChatGone(title))
        }
        // Two programs would write into one conversation.
        if (inTerminals.includes(`${tool} ${id}`)) {
          schedules.miss(one.id)
          return missed(t.scheduleInTerminal(title))
        }
        const item = itemOf(conversation)
        key = keyOf(item)
        const found = key
        chats.open(found, tool, id!)
        setBehind((all) => ({ ...all, [found]: item }))
        if (!behind) setPanes((p) => open(p, item))
      } else if (!behind) bring(key)
      chats.remind(key, timerText(one))
    } catch (error) {
      schedules.miss(one.id)
      missed(t.scheduleNotSent(title, error === undefined ? '' : describeError(error, t)))
    }
  }
  const chatsOfTask = (task: Task): ChatOfTask[] => {
    const all: ChatOfTask[] = []
    const add = (chat: ChatOfTask) => all.some((one) => one.key === chat.key) || all.push(chat)
    // Those that work now have no conversation yet, or not one that is noted.
    for (const run of runs) {
      const key = run.task_id === task.id ? runner.chatOf(run.id) : undefined
      const tool = TOOL_OF[run.to]
      if (key) add({ key: `${tool} ${chats.state(key)?.conversation ?? key}`, tool, kind: run.kind, live: true, open: () => bring(key) })
    }
    for (const [key, id] of Object.entries(taken)) {
      const tool = id === task.id ? chats.toolOf(key) : undefined
      if (tool) add({ key: `${tool} ${chats.state(key)?.conversation ?? key}`, tool, kind: 'taken', live: false, open: () => bring(key) })
    }
    for (const { tool, id, task: of } of taskChats.toReversed()) {
      if (of === task.id) add({ key: `${tool} ${id}`, tool, kind: 'taken', live: false, open: () => showConversation(tool, id) })
    }
    for (const link of links.value?.toReversed() ?? []) {
      const tool = TOOL_OF[link.agent]
      if (link.task_id === task.id) {
        add({ key: `${tool} ${link.conversation}`, tool, kind: link.kind, live: false, open: () => showConversation(tool, link.conversation) })
      }
    }
    return all
  }
  const taskOfChat = (item: Shown): number | undefined => {
    const key = keyOf(item)
    const run = runs.find((run) => runner.chatOf(run.id) === key)
    if (run) return run.task_id
    if (taken[key] !== undefined) return taken[key]
    const id = item.type === 'conversation' ? item.conversation.id : chats.state(key)?.conversation
    const tool = item.type === 'conversation' ? item.conversation.tool : chats.toolOf(key)
    return (
      taskChats.find((one) => one.tool === tool && one.id === id)?.task ??
      links.value?.find((one) => TOOL_OF[one.agent] === tool && one.conversation === id)?.task_id ??
      (item.type === 'conversation' ? guessLink(item.conversation)?.task_id : undefined)
    )
  }
  const showTask = (id: number) => {
    setTab('tasks')
    show({ type: 'task', id })
  }

  const { deleted } = props
  useEffect(() => {
    for (const id of deleted) setPanes((p) => forget(p, { type: 'task', id }))
  }, [deleted])
  useEffect(() => {
    // The effect can run again without a new one.
    if (!target || !isNew(target)) return
    if ('tab' in target) {
      setTab(target.tab)
      if (!browse) props.onSettings({ browse: true })
      return
    }
    if ('begin' in target) {
      newChat(target.begin.tool, target.begin.message, target.begin.behind)
      return
    }
    if ('start' in target) {
      startSchedule(target.start, target.behind)
      return
    }
    if ('remind' in target) {
      remind(target.remind, target.behind)
      return
    }
    if ('open' in target) {
      setTab('conversations')
      showConversation(target.open.tool, target.open.id)
      return
    }
    if ('agent' in target) {
      setTab('conversations')
      showAgent(target.agent, !!target.mine)
      return
    }
    if ('file' in target) {
      setTab('files')
      show({ type: 'file', path: target.file })
      return
    }
    if ('conversation' in target) {
      const { conversation: c } = target
      setTab('conversations')
      if (inTerminals.includes(`${c.tool} ${c.id}`)) setResume({ conversation: c })
      else show(itemOf(c))
      return
    }
    setTab('tasks')
    setPanes((p) => open(p, { type: 'task', id: target.task }))
  }, [target])

  const live = running + working
  useEffect(() => onLive(project.id, live), [onLive, project.id, live])
  // All of it ends with this view, also when that is because of an error.
  useEffect(
    () => () => {
      onLive(project.id, 0)
      onLocal(project.id, [])
    },
    [onLive, onLocal, project.id],
  )

  const openMenu = useMenu()
  const pathItems = usePathItems()

  const openers = useOpeners()
  const opener = openers.includes(settings.opener) ? settings.opener : 'vscode'
  const openProject = () => {
    onError(undefined)
    openIn(opener, project.id).catch(onError)
  }

  const [terminalsOpen, setTerminalsOpen] = useState(false)

  const [noTerminals, setNoTerminals] = useState(false)
  const turnTerminals = (broken: boolean) => {
    setNoTerminals(broken)
    if (!broken) return
    setRunning(0)
    setInTerminals([])
    setFront(null)
    tellBlocked([])
  }
  const work = useRef<HTMLDivElement>(null)
  /** What there is on the screen. 0 until it is known. */
  const [room, setRoom] = useState({ width: 0, terminals: 0 })
  useLayoutEffect(() => {
    const area = work.current!
    const terminals = area.parentElement!.querySelector<HTMLElement>(':scope > .terminals')
    const measure = () => {
      // A hidden project has no size, and keeps the one it had.
      if (area.offsetWidth === 0) return
      const next = { width: area.offsetWidth, terminals: !terminals || terminals.classList.contains('shut') ? 0 : terminals.offsetHeight }
      setRoom((old) => (old.width === next.width && old.terminals === next.terminals ? old : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    if (terminals) observer.observe(terminals)
    return () => observer.disconnect()
  }, [noTerminals])

  /** A small window can show less than the height that was chosen. */
  const shownHeight = Math.min(height, room.terminals || height)
  const resize = (next: number) => {
    // There is no more room, and the choice counts again in a larger window.
    if (next > shownHeight && shownHeight < height) return
    setHeight(Math.round(Math.max(TERMINALS_MIN, Math.min(next, window.innerHeight - 220))))
  }
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerHeight - e.clientY - 8 - SPLITTER / 2)
  }
  const arrows = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp') resize(shownHeight + 24)
    if (e.key === 'ArrowDown') resize(shownHeight - 24)
  }

  const { browseWidth } = settings
  /** The width while the edge is being dragged. It is saved at the end. */
  const [dragged, setDragged] = useState<number>()
  const widest = room.width
    ? Math.max(BROWSE_WIDTH.min, Math.min(BROWSE_WIDTH.max, room.width - SPLITTER - PREVIEW_MIN))
    : BROWSE_WIDTH.max
  const fit = (next: number) => Math.round(Math.max(BROWSE_WIDTH.min, Math.min(next, widest)))
  /** The saved width stays as it is while there is no room for it. */
  const settled = fit(browseWidth)
  const width = dragged === undefined ? settled : fit(dragged)
  const saveWidth = (next: number) => {
    if (next !== settled) props.onSettings({ browseWidth: next })
  }
  const dragWidth = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const { left } = e.currentTarget.parentElement!.getBoundingClientRect()
    setDragged(fit(e.clientX - left - 4))
  }
  const dropWidth = () => {
    if (dragged !== undefined) saveWidth(width)
    setDragged(undefined)
  }
  const widthKeys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') saveWidth(fit(width - 24))
    if (e.key === 'ArrowRight') saveWidth(fit(width + 24))
  }

  /** The conversations that the user may want to delete. */
  const [doomed, setDoomed] = useState<{ all: Doomed[]; kept: number }>()
  const removeAll = async (all: Doomed[]) => {
    // One after the other: after a failure, the rest still stands below its dispatcher.
    for (const { conversation } of all) {
      if (!(await remove(conversation))) break
    }
    setRemoved((n) => n + 1)
  }
  /** Whether it is gone. */
  const remove = async (c: Conversation): Promise<boolean> => {
    onError(undefined)
    const item = itemOf(c)
    try {
      await chats.close(keyOf(item))
      await deleteConversation(project.id, c)
      props.onDeleted()
      chatDrafts.drop(`${c.tool} ${c.id}`)
      latest.current.schedules.removeFrom(c.id, null)
      props.onSettings(({ names, archived }) => ({ names: withName(names, c, ''), archived: withArchived(archived, c, false) }))
      leaveBehind([keyOf(item)])
      setPanes((p) => forget(p, item))
      setGone((all) => [...all, keyOf({ type: 'conversation', conversation: c })])
      return true
    } catch (error) {
      onError(error)
      if (isShown(keyOf(item))) {
        chats.open(keyOf(item), c.tool, c.id)
      }
      return false
    }
  }

  useShortcuts({ terminals: active ? () => setTerminalsOpen(!terminalsOpen) : undefined })
  const list = `lists-${project.id}`
  const panel = (id: TabId) => {
    const ids = tabIds(list, id)
    return { role: 'tabpanel', id: ids.panel, 'aria-labelledby': ids.tab }
  }
  const toggle = browse ? t.collapseBrowse : t.expandBrowse

  return (
    <section
      className="project-view"
      hidden={!active}
      style={{
        gridTemplateRows: `auto ${exists ? '' : 'auto '}minmax(${WORK_MIN}px, 1fr) ${SPLITTER}px ${terminalsOpen ? `minmax(${TERMINALS_MIN}px, ${height}px)` : 'auto'}`,
      }}
    >
      <header>
        <button
          className="ghost"
          aria-label={toggle}
          title={toggle}
          onClick={() => props.onSettings({ browse: !browse })}
        >
          <Icon name="browse" />
        </button>
        <h2>{project.general ? t.generalChats : project.name}</h2>
        {root && (
          <span className="branch">
            <Icon name="branch" size={13} />
            {root.branch ?? t.noBranch}
          </span>
        )}
        <span className="path" title={project.path}>
          {project.path}
        </span>
        <div className="open-in">
          <button
            disabled={!exists}
            aria-label={t.openWith(openerName(opener, t))}
            title={t.openWith(openerName(opener, t))}
            onClick={openProject}
          >
            <Icon name={openerIcon(opener)} />
            {settings.tabNames && t.openWith(openerName(opener, t))}
          </button>
          <button
            aria-label={t.openOther}
            title={t.openOther}
            aria-haspopup="menu"
            onClick={(e) =>
              // The next time it is on the button.
              openMenu(e, pathItems(project, '', true, false, (used) => props.onSettings({ opener: used })))
            }
          >
            <Icon name="down" size={13} />
          </button>
        </div>
      </header>
      {!exists && (
        <div className="error banner missing-folder">
          <p role="alert">
            {t.folderGone(project.path)} <span>{t.folderGoneHint}</span>
          </p>
          <span role="status">{checked && t.stillGone}</span>
          <button
            onClick={() => {
              setChecked(false)
              onCheck().then(() => setChecked(true))
            }}
          >
            <Icon name="refresh" size={14} />
            {t.retry}
          </button>
        </div>
      )}
      <div
        ref={work}
        className={`work ${browse ? '' : 'folded'} ${dragged === undefined ? '' : 'dragged'}`}
        style={{ '--browse': `${width}px` } as CSSProperties}
      >
        <div
          className="browse panel"
          inert={!browse}
          // The first click has opened it already.
          onDoubleClick={(e) => {
            if (!(e.target as Element).closest('.row[aria-current]')) return
            setPanes((p) => keep(p, p.focus, p.groups[p.focus]?.current ?? ''))
          }}
        >
          <BrowseTabs
            tab={tab}
            list={list}
            general={!!project.general}
            counts={{
              changes: { count: changeCount },
              tasks: { count: openTasks, needs: needy > 0 ? t.needsYou(needy) : undefined },
              pulls: { count: openPulls },
            }}
            onTab={setTab}
            onTabs={(tabs) => props.onSettings({ tabs })}
          >
            <button
              className="refresh"
              aria-label={t.refresh}
              title={t.refresh}
              onClick={() => {
                refreshNow()
                setAsked((n) => n + 1)
                props.pulls.ask(project.id)
                setTurns(turns + 1)
              }}
            >
              <span style={{ rotate: `${turns}turn` }}>
                <Icon name="refresh" />
              </span>
            </button>
          </BrowseTabs>
          <div className="scroll" {...panel('files')} hidden={tab !== 'files' || !exists}>
            <Broken>
              <FileSearch
                project={project}
                refresh={files.current}
                selected={shown?.type === 'file' ? shown.path : undefined}
                onOpen={(path) => show({ type: 'file', path })}
              />
            </Broken>
          </div>
          <div className="scroll" {...panel('changes')} hidden={tab !== 'changes' || !exists}>
            <Broken>
              <Changes
                project={project}
                status={status}
                selected={shown?.type === 'change' ? shown.change.path : undefined}
                onOpen={(change) => show({ type: 'change', change })}
                visible={tab === 'changes' && exists}
                refresh={seen + hurry}
                commit={shown?.type === 'commit' ? shown : undefined}
                onCommit={(repo, commit) => show({ type: 'commit', repo, hash: commit.hash, title: titleOfCommit(commit) })}
              />
            </Broken>
          </div>
          {!exists && (tab === 'files' || tab === 'changes') && <p className="hint">{t.missingFolder}</p>}
          <div className="scroll" {...panel('tasks')} hidden={tab !== 'tasks'}>
            <Broken>
              <AutoDispatchSwitch project={project} saving={saving} onChange={switchDispatch} />
              <Tasks
                projectId={project.id}
                refresh={refresh}
                tasks={tasks}
                selected={shown?.type === 'task' ? shown.id : undefined}
                onOpen={(id) => show({ type: 'task', id })}
                chatsOf={chatsOfTask}
                onAct={act}
                missing={!exists}
              />
            </Broken>
          </div>
          <div className="scroll" {...panel('pulls')} hidden={tab !== 'pulls'}>
            <Broken>
              <PullList answer={pulls} />
            </Broken>
          </div>
          {tab === 'conversations' && (
            <div className="scroll" {...panel('conversations')}>
              <div className="chat-starters">
                <NewChatButton disabled={!exists} onChat={(tool) => newChat(tool)}>
                  <Icon name="plus" size={14} />
                  {t.newChat}
                </NewChatButton>
                <button disabled={!exists} onClick={() => setCloudOpen(true)}>
                  <Icon name="cloud" size={14} />
                  {t.cloudOpen}
                </button>
              </div>
              <Broken>
                <Conversations
                  gone={gone}
                  filter={filter}
                  onFilter={(change) => setFilter((old) => ({ ...old, ...change }))}
                  unfolded={unfolded}
                  reveal={reveal}
                  onRevealed={(found) => {
                    setReveal(undefined)
                    if (!found) onError(t.chatGone)
                  }}
                  onUnfold={(keys) => setUnfolded((all) => [...new Set([...all, ...keys])])}
                  onFold={(key) =>
                    setUnfolded((all) => (all.includes(key) ? all.filter((one) => one !== key) : [...all, key]))
                  }
                  exists={exists}
                  isOpen={(c) =>
                    inTerminals.includes(`${c.tool} ${c.id}`) ||
                    isShown(keyOf(itemOf(c))) || behind[keyOf(itemOf(c))] !== undefined
                  }
                  agents={props.agents.filter((agent) => agent.project_id === project.id)}
                  projectId={project.id}
                  todos={todos}
                  refresh={refresh}
                  asked={turns + removed}
                  onResume={(conversation) => {
                    // Two programs in the same conversation would get in each other's way.
                    const item = itemOf(conversation)
                    chats.close(keyOf(item)).then(() => setResume({ conversation }))
                    setPanes((p) => forget(p, item))
                    leaveBehind([keyOf(item)])
                  }}
                  onDelete={(all, kept) => setDoomed({ all, kept })}
                  onRename={setRenamed}
                  onFork={(c) => forkAll(c.tool, c.id, nameIn(settings.names, c) ?? c.title ?? t.untitled)}
                  onArchive={archive}
                  onOrder={(conversationOrder) => props.onSettings({ conversationOrder })}
                  selected={conversation}
                  onOpen={(c) => {
                    // It comes to the front there instead.
                    if (inTerminals.includes(`${c.tool} ${c.id}`)) setResume({ conversation: c })
                    else show(itemOf(c))
                  }}
                />
              </Broken>
            </div>
          )}
        </div>
        <div
          className="splitter upright"
          role="separator"
          aria-orientation="vertical"
          aria-label={t.resizeBrowse}
          aria-valuemin={BROWSE_WIDTH.min}
          aria-valuemax={widest}
          aria-valuenow={width}
          tabIndex={0}
          hidden={!browse}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={dragWidth}
          onLostPointerCapture={dropWidth}
          onDoubleClick={() => props.onSettings({ browseWidth: BROWSE_WIDTH.normal })}
          onKeyDown={widthKeys}
        />
        <CommentsContext value={shared}>
        <Editor
          project={project}
          panes={shownIn}
          onChange={setPanes}
          refresh={refresh}
          changesRefresh={seen + hurry}
          tasks={tasks.value}
          changes={changes}
          runs={runs}
          chatOf={runner.chatOf}
          chats={chats}
          drafts={drafts}
          onBehind={(items) => setBehind((all) => ({ ...all, ...Object.fromEntries(items.map((item) => [keyOf(item), item])) }))}
          onChat={(tool) => newChat(tool)}
          onHandOver={(task, to) => {
            onError(undefined)
            handOver(task, to).catch(onError)
          }}
          onAct={act}
          chatsOfTask={chatsOfTask}
          taskOfChat={taskOfChat}
          onTask={showTask}
          onPassOn={passOn}
          onChoose={choose}
          onRestart={restart}
          onFork={forkAll}
        />
        </CommentsContext>
      </div>
      <div
        className="splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t.resizeTerminals}
        aria-valuenow={shownHeight}
        tabIndex={terminalsOpen ? 0 : -1}
        style={terminalsOpen ? undefined : { visibility: 'hidden' }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={drag}
        onKeyDown={arrows}
      />
      <Broken onTurn={turnTerminals}>
        <Terminals
          projectId={project.id}
          missing={!exists}
          active={active}
          open={terminalsOpen}
          onToggle={setTerminalsOpen}
          attend={attend}
          onFront={setFront}
          resume={resume} cloud={cloud} onLive={setRunning} onConversations={setInTerminals} onBlocked={tellBlocked} />
      </Broken>
      <Broken
        onClose={() => {
          setCloudOpen(false)
          setRenamed(undefined)
          setDoomed(undefined)
        }}
      >
      {cloudOpen && (
        <CloudDialog
          repositories={git}
          error={status.error}
          sent={sent}
          text={cloudText}
          onText={setCloudText}
          onRun={(job, repo) => {
            const entry = job.act === 'send' ? sent.add(job.text, repo) : undefined
            if (entry) setCloudText('')
            setCloud({
              job,
              repo,
              onSession: (id) => entry && sent.found(entry, id),
              onFail: () => entry && sent.failed(entry),
            })
          }}
          onClose={() => setCloudOpen(false)}
        />
      )}
      {renamed && (
        <RenameChatDialog
          name={nameIn(settings.names, renamed) ?? renamed.title ?? ''}
          onRename={(name) => rename(renamed, name === renamed.title ? '' : name)}
          onClose={() => setRenamed(undefined)}
        />
      )}
      {doomed && (
        <DeleteDialog
          doomed={doomed.all}
          kept={doomed.kept}
          onDelete={() => removeAll(doomed.all)}
          onClose={() => setDoomed(undefined)}
        />
      )}
      </Broken>
    </section>
  )
}
