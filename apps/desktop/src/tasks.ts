import type { Dispatch, Task } from './api'
import type { Texts } from './i18n'

export const isPaused = (task: Task) => !!task.paused && task.status !== 'done'

/** A question of an agent is more important than the pause. */
export const stateName = (task: Task, t: Texts) => (isPaused(task) && task.status !== 'waiting' ? t.paused : t.statuses[task.status])

/** What a task wants from the user, if anything. */
export type Need = 'answer' | 'allow' | 'look'

export const hasFailed = ({ status }: Dispatch) => status === 'failed' || status === 'interrupted'

/** Work is often called waiting although its dispatch is what waits. */
export function needOf(task: Task): Need | undefined {
  // It is put aside. Only a run that still waits for the user counts, because the agent takes no other work until then.
  if (isPaused(task)) return task.status === 'waiting' || task.latest_dispatch?.status === 'waiting' ? 'answer' : undefined
  const d = task.latest_dispatch
  // What became of the work does not matter any more once the task is done.
  const counts = !!d && (task.status !== 'done' || d.kind === 'review')
  if (counts && d.status === 'pending') return 'allow'
  if (task.status === 'waiting' || (counts && d.status === 'waiting')) return 'answer'
  if (counts && hasFailed(d)) return 'look'
}

const waitsForOthers = (d: Dispatch | null) => !!d && (d.status === 'pending' || d.status === 'queued')

/** The numbers of the tasks that come before it, also those that only its dispatch names. */
export const before = (task: Task) => [
  ...new Set([...(task.after ?? []), ...(waitsForOthers(task.latest_dispatch) ? task.latest_dispatch!.depends_on : [])]),
]

/** The tasks that have to be finished before this one can start. */
export const blockers = (task: Task, all: Task[]) =>
  task.status === 'done' ? [] : all.filter((one) => one.status !== 'done' && before(task).includes(one.id))

export const partsOf = (task: Task, all: Task[]) => all.filter((one) => one.parent_id === task.id)

/** The bigger task, if it is still there. */
export const wholeOf = (task: Task, all: Task[]) => all.find((one) => one.id === task.parent_id)

/** Whether going on from a task, again and again, leads to another one. */
function leadsTo(from: Task, to: Task, all: Task[], next: (task: Task) => number[]): boolean {
  const seen = new Set<number>()
  const open = [from.id]
  for (const id of open) {
    if (id === to.id) return true
    if (seen.has(id)) continue
    seen.add(id)
    const task = all.find((one) => one.id === id)
    if (task) open.push(...next(task))
  }
  return false
}

/** Whether it is the other task, or a part of it or of its parts. */
export const isBelow = (task: Task, whole: Task, all: Task[]) =>
  leadsTo(task, whole, all, (one) => (one.parent_id ? [one.parent_id] : []))

/** Whether it is the other task, or has to wait for it. */
export const isLater = (task: Task, first: Task, all: Task[]) => leadsTo(task, first, all, (one) => one.after ?? [])

export type Step = { task: Task; step: number }

/** In the order of the work. Those with the same step can be done at the same time. */
export function inOrder(parts: Task[]): Step[] {
  const steps = new Map<number, number>()
  const step = (task: Task, seen: number[]): number => {
    const known = steps.get(task.id)
    if (known !== undefined) return known
    // The core refuses circles, but a dispatch can add another order.
    const earlier = parts.filter((one) => before(task).includes(one.id) && !seen.includes(one.id))
    const own = 1 + Math.max(0, ...earlier.map((one) => step(one, [...seen, task.id])))
    steps.set(task.id, own)
    return own
  }
  return parts
    .map((task) => ({ task, step: step(task, [task.id]) }))
    .sort((a, b) => a.step - b.step || a.task.id - b.task.id)
}

/** Whether the task and everything below it is done. */
export const isOver = (task: Task, all: Task[]): boolean =>
  task.status === 'done' && partsOf(task, all).every((part) => isOver(part, all))
