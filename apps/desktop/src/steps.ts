import type { Helper, Item } from './chats'

/** Steps in a row, which are only counted until the user wants to see them. */
export type Steps = { id: string; steps: Item[] }

const isStep = (item: Item) => item.kind === 'tool' || (item.kind === 'text' && item.role === 'thought')

/** Where a list has to begin so that it does not cut steps apart that belong together. */
export function beginOf(items: Item[], helpers: Helper[], at: number): number {
  const isFolded = (item: Item | undefined) => !!item && isStep(item) && !helpers.some((helper) => helper.tool === item.id)
  let begin = at
  while (begin > 0 && isFolded(items[begin]) && isFolded(items[begin - 1])) begin--
  return begin
}

/** Puts steps together that come one after the other. One alone stays as it is. */
export function groupSteps(items: Item[], helpers: Helper[]): (Item | Steps)[] {
  const all: (Item | Steps)[] = []
  let run: Item[] = []
  const end = () => {
    if (run.length > 1) all.push({ id: `steps ${run[0]!.id}`, steps: run })
    else all.push(...run)
    run = []
  }
  for (const item of items) {
    // One that has started a helper leads to it, and must stay in sight.
    if (isStep(item) && !helpers.some((helper) => helper.tool === item.id)) {
      run.push(item)
      continue
    }
    end()
    all.push(item)
  }
  end()
  return all
}
