import type { Local, Now } from './agents'
import type { Dispatch, Subscription, Task } from './api'
import { hasFailed, type Need, needOf } from './tasks'

export type News = {
  project_id: number
  /** Missing if it is about a task. */
  tool?: Subscription
  /** What a task needs is news, too. */
  kind: 'waiting' | 'done' | 'failed' | 'schedule' | 'returned' | Need
  title?: string
  /** What the agent has said or asks. */
  text?: string
  /** Names the chat of this window. For a task, the one of its dispatch. */
  chat?: string
  /** From a chat of an earlier window, so that it can be opened here again. */
  mine?: boolean
  task?: number
  /** Of the conversation. */
  session: string | null
}
/** What came of a dispatch, the work or its review. */
export type Finished = { task: number; kind: Dispatch['kind']; title: string; at: string }
export type Notice = Omit<News, 'kind'> & {
  id: number
  at: string
  read: boolean
  /** One line stands for all the finished dispatches of a project, in `runs`. */
  kind: News['kind'] | 'dispatched'
  /** The newest first, and each task once. */
  runs?: Finished[]
}

/** Older ones are dropped. */
const MOST = 50

const KEY = 'tandra.notices'
const DAY_MS = 24 * 3_600_000

/** What waits for the user is shown for as long as it does, so nobody has to keep it. */
const isLive = ({ kind }: Notice) => kind === 'waiting' || kind === 'allow'

/** Whether both are about the same chat or the same task. */
function isSame(a: Notice, b: Notice) {
  if (a.project_id !== b.project_id) return false
  if (a.task !== undefined || b.task !== undefined) return a.task === b.task
  if (!a.tool || a.tool !== b.tool) return false
  return (a.session !== null && a.session === b.session) || (a.chat !== undefined && a.chat === b.chat)
}

/** Without those that a newer one replaces. The newest is the first. */
const latest = (all: Notice[]) =>
  all.filter((one, i) => !all.slice(0, i).some((newer) => isSame(newer, one)) && !isLive(one)).slice(0, MOST)

/** Adds what has just happened, in its order. Work that was sent back is not finished any more. */
export function collect(all: Notice[], fresh: Notice[]) {
  const back = fresh.filter((one) => one.kind === 'returned')
  const left = all.flatMap((one) => {
    if (!one.runs || back.length === 0) return [one]
    const runs = one.runs.filter((run) => !back.some((other) => other.project_id === one.project_id && other.task === run.task))
    return runs.length > 0 ? [{ ...one, runs }] : []
  })
  return latest([...fresh.toReversed(), ...left])
}

/** Adds a finished dispatch to the line of its project. Nobody has to read it. */
export function addFinished(all: Notice[], project_id: number, run: Finished, id: number): Notice[] {
  const isLine = (one: Notice) => one.kind === 'dispatched' && one.project_id === project_id
  const oldest = Date.parse(run.at) - DAY_MS
  const before = all.find(isLine)?.runs ?? []
  const runs = [run, ...before.filter((one) => one.task !== run.task && Date.parse(one.at) >= oldest)]
  const line: Notice = { id, at: run.at, read: true, project_id, kind: 'dispatched', session: null, runs }
  // What went wrong with the task before is settled, too.
  const others = all.filter((one) => !isLine(one) && !(one.project_id === project_id && one.task === run.task))
  return [line, ...others].slice(0, MOST)
}

/** Without what a task needed, once it does not need that any more. */
export function settle(all: Notice[], tasks: Task[]): Notice[] {
  const left = all.filter(
    ({ kind, project_id, task: id }) =>
      (kind !== 'answer' && kind !== 'look') ||
      tasks.some((task) => task.project_id === project_id && task.id === id && needOf(task) === kind),
  )
  return left.length === all.length ? all : left
}

/** Those of the last time. */
export function readNotices(): Notice[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    const all = (saved as Notice[]).filter(
      (one) =>
        typeof one?.id === 'number' &&
        typeof one.project_id === 'number' &&
        typeof one.at === 'string' &&
        (one.kind !== 'dispatched' || (Array.isArray(one.runs) && one.runs.every((run) => typeof run?.task === 'number'))),
    )
    return latest(all).map(({ chat, ...one }) => ({ ...one, mine: one.mine || chat !== undefined }))
  } catch {
    return []
  }
}

export function saveNotices(all: Notice[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    // Then they are gone with the window.
  }
}

/** Names what a task needs. Another attempt that fails is news again, and so is a failure while the task waits. */
export const needKey = (task: Task) => {
  const need = needOf(task)
  const d = task.latest_dispatch
  return need && [task.id, need, d?.id, d?.attempts, !!d && hasFailed(d)].join(' ')
}

/** The tasks that need something that they did not need before. */
export const taskNews = (before: Set<string>, tasks: Task[]): News[] =>
  tasks.flatMap((task) => {
    const key = needKey(task)
    if (!key || before.has(key)) return []
    const title = `#${task.id} ${task.title}`
    return [{ project_id: task.project_id, kind: needOf(task)!, title, session: null, task: task.id }]
  })

type Before = { local: Record<number, Local[]>; agents: Now[] }

/**
 * What has happened since the last time that the user should know. The chats of
 * this window say best what they do, and the records tell of all others.
 */
export function newsOf(before: Before, now: Before): News[] {
  const news: News[] = []
  for (const [project, chats] of Object.entries(now.local)) {
    for (const { chat, tool, id, state, title, said, end, run } of chats) {
      if (!chat) continue
      const last = before.local[Number(project)]?.find((one) => one.chat === chat)
      const old = last?.state
      const what = { project_id: Number(project), tool, title, text: said, chat, session: id }
      // It can stay busy or waiting after that, so only the change itself is news.
      const isNew = end !== last?.end
      if (last && old !== 'idle' && end === 'failed' && isNew && !run) news.push({ ...what, kind: 'failed' })
      else if (state === 'waiting' && old !== 'waiting') {
        // The user has stopped it just now, and knows the question that is still open.
        if (!(end === 'stopped' && isNew)) news.push({ ...what, kind: 'waiting' })
        // What came of a dispatch, only its report and its task can tell.
      } else if (old === 'busy' && state === 'idle' && end === undefined && !run) news.push({ ...what, kind: 'done' })
    }
  }
  for (const agent of now.agents) {
    if (agent.chat) continue
    const { project_id, tool, id, state } = agent
    const old = before.agents.find(
      (one) => !one.chat && one.project_id === project_id && one.tool === tool && one.id === id,
    )?.state
    const what = { project_id, tool, session: id }
    if (state === 'waiting' && old !== 'waiting') news.push({ ...what, kind: 'waiting' })
    else if (state === 'idle' && old !== undefined && old !== 'idle') news.push({ ...what, kind: 'done' })
  }
  return news
}
