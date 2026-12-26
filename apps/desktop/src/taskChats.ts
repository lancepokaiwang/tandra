import type { Subscription } from './api'

/** A chat that was started by hand to take over a task. */
export type TaskChat = { task: number; tool: Subscription; id: string }

const MOST = 200
const keyFor = (project: number) => `tandra.task-chats.${project}`

export function readTaskChats(project: number): TaskChat[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(keyFor(project)) ?? '[]')
    return Array.isArray(all) ? (all as TaskChat[]) : []
  } catch {
    return []
  }
}

/** Gives the whole list. The oldest are dropped when there are too many. */
export function addTaskChat(project: number, chat: TaskChat): TaskChat[] {
  const others = readTaskChats(project).filter((one) => one.tool !== chat.tool || one.id !== chat.id)
  const all = [...others, chat].slice(-MOST)
  try {
    localStorage.setItem(keyFor(project), JSON.stringify(all))
  } catch {
    // Then it is only known until the window closes.
  }
  return all
}
