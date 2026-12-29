import type { Local, Now } from './agents'
import type { Subscription, Task } from './api'
import { type Need, needOf } from './tasks'

export type News = {
  project_id: number
  /** Missing if it is about a task. */
  tool?: Subscription
  /** What a task needs is news, too. */
  kind: 'waiting' | 'done' | 'failed' | 'schedule' | Need
  title?: string
  /** What the agent has said or asks. */
  text?: string
  /** Names the chat of this window. */
  chat?: string
  /** From a chat of an earlier window, so that it can be opened here again. */
  mine?: boolean
  task?: number
  /** Of the conversation. */
  session: string | null
}
export type Notice = News & { id: number; at: string; read: boolean }

/** Older ones are dropped. */
export const MOST = 50

const KEY = 'tandra.notices'

/** Those of the last time. What waited then is asked again if it still waits. */
export function readNotices(): Notice[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return (saved as Notice[])
      .filter((one) => typeof one?.id === 'number' && typeof one.project_id === 'number' && typeof one.at === 'string')
      .slice(0, MOST)
      .map(({ chat, ...one }) => ({
        ...one,
        mine: one.mine || chat !== undefined,
        read: one.read || one.kind === 'waiting' || one.kind === 'allow',
      }))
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

/** Names what a task needs. Another attempt that fails is news again. */
export const needKey = (task: Task) => {
  const need = needOf(task)
  return need && [task.id, need, task.latest_dispatch?.id, task.latest_dispatch?.attempts].join(' ')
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
    for (const { chat, tool, id, state, title, said, end } of chats) {
      if (!chat) continue
      const last = before.local[Number(project)]?.find((one) => one.chat === chat)
      const old = last?.state
      const what = { project_id: Number(project), tool, title, text: said, chat, session: id }
      // It can stay busy or waiting after that, so only the change itself is news.
      const isNew = end !== last?.end
      if (last && old !== 'idle' && end === 'failed' && isNew) news.push({ ...what, kind: 'failed' })
      else if (state === 'waiting' && old !== 'waiting') {
        // The user has stopped it just now, and knows the question that is still open.
        if (!(end === 'stopped' && isNew)) news.push({ ...what, kind: 'waiting' })
      } else if (old === 'busy' && state === 'idle' && end === undefined) news.push({ ...what, kind: 'done' })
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
