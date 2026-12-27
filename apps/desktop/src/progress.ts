import type { Node } from './tree'

export type Progress = { done: number; total: number }

/**
 * How much of its work is done, or `null` if nothing is known to be left. The
 * list that the agent keeps says most, then the tasks that it has dispatched,
 * and then the one that it does itself.
 */
export function progressOf(node: Node, todo?: Progress): Progress | null {
  if (todo && todo.done < todo.total) return todo
  /** By task, because each attempt and each review has a conversation. */
  const tasks = new Map<number, boolean>()
  for (const child of node.children) {
    const link = child.type === 'conversation' ? child.link : null
    if (link?.status) tasks.set(link.task_id, link.status === 'done')
  }
  const done = [...tasks.values()].filter(Boolean).length
  if (done < tasks.size) return { done, total: tasks.size }
  const own = node.type === 'conversation' ? node.link?.status : null
  return own && own !== 'done' ? { done: 0, total: 1 } : null
}
