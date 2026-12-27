import { TOOL_OF } from './agents'
import type { DispatchLink } from './api'
import type { Node } from './tree'

export type Progress = { done: number; total: number }

/**
 * How much of its work is done, or `null` if nothing is known to be left. The
 * list that the agent keeps says most, then the tasks that it has dispatched,
 * and then the one that it does itself. The links count, and not what is in the
 * list, because conversations can be deleted or in the archive.
 */
export function progressOf(node: Node, links: DispatchLink[], todo?: Progress): Progress | null {
  if (todo && todo.done < todo.total) return todo
  const isBelow = ({ task_id, parent }: DispatchLink) =>
    node.type === 'task' ? task_id === node.id : parent !== null && `${TOOL_OF[parent.agent]} ${parent.conversation}` === node.key
  /** By task, because each attempt and each review has a conversation. */
  const tasks = new Map<number, boolean>()
  for (const link of links) if (link.status && isBelow(link)) tasks.set(link.task_id, link.status === 'done')
  const done = [...tasks.values()].filter(Boolean).length
  if (done < tasks.size) return { done, total: tasks.size }
  const own = node.type === 'conversation' ? node.link?.status : null
  return own && own !== 'done' ? { done: 0, total: 1 } : null
}
