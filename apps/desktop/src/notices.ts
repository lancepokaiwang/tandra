import type { Local, Now } from './agents'
import type { Subscription } from './api'

export type News = {
  project_id: number
  tool: Subscription
  kind: 'waiting' | 'done' | 'failed'
  title?: string
  /** Names the chat of this window. */
  chat?: string
  /** Of the conversation. */
  session: string | null
}
export type Notice = News & { id: number; at: string; read: boolean }

/** Older ones are dropped. */
export const MOST = 50

type Before = { local: Record<number, Local[]>; agents: Now[] }

/**
 * What has happened since the last time that the user should know. The chats of
 * this window say best what they do, and the records tell of all others.
 */
export function newsOf(before: Before, now: Before): News[] {
  const news: News[] = []
  for (const [project, chats] of Object.entries(now.local)) {
    for (const { chat, tool, id, state, title, end } of chats) {
      if (!chat) continue
      const old = before.local[Number(project)]?.find((one) => one.chat === chat)?.state
      const what = { project_id: Number(project), tool, title, chat, session: id }
      if (state === 'waiting' && old !== 'waiting') news.push({ ...what, kind: 'waiting' })
      // The user knows what they have stopped.
      else if (old === 'busy' && state === 'idle' && end !== 'stopped') {
        news.push({ ...what, kind: end === 'failed' ? 'failed' : 'done' })
      }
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
