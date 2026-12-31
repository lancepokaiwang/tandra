import type { Conversation, FileChange, Subscription } from './api'
import type { From } from './chats'

export type Shown =
  /** With `preview`, it starts as a page instead of its text. */
  | { type: 'file'; path: string; preview?: boolean }
  | { type: 'change'; change: FileChange }
  | { type: 'commit'; repo: string; hash: string; title: string }
  | { type: 'task'; id: number }
  | { type: 'conversation'; conversation: Conversation }
  /**
   * A new one. The number tells them apart. A `quiet` one did not come from the
   * user. `from` is the conversation that it goes on with, until it has its own.
   */
  | { type: 'chat'; tool: Subscription; number: number; quiet?: boolean; from?: From; mode?: string }

/** A tab that is not kept gives way to the next one, like in VS Code. */
export type Tab = {
  key: string
  item: Shown
  kept: boolean
  /** A chat from before the restart, whose AI starts when the user comes to it. */
  asleep?: boolean
}
/** The id stays the same if the other side is closed. */
export type Group = { id: 0 | 1; tabs: Tab[]; current: string }
/** One or two groups side by side. `focus` is where new tabs open. */
export type Panes = { groups: Group[]; focus: number }

export const EMPTY: Panes = { groups: [], focus: 0 }

export function keyOf(item: Shown): string {
  switch (item.type) {
    case 'file':
      return `file ${item.path}`
    case 'change':
      return `change ${item.change.path}`
    case 'commit':
      return `commit ${item.repo} ${item.hash}`
    case 'task':
      return `task ${item.id}`
    case 'conversation':
      return `conversation ${item.conversation.tool} ${item.conversation.id}`
    case 'chat':
      return `chat ${item.number}`
  }
}

const change = (panes: Panes, at: number, next: (group: Group) => Group): Panes => ({
  ...panes,
  groups: panes.groups.map((group, i) => (i === at ? next(group) : group)),
})

export function open(panes: Panes, item: Shown, kept = false): Panes {
  const tab: Tab = { key: keyOf(item), item, kept }
  if (panes.groups.length === 0) return { groups: [{ id: 0, tabs: [tab], current: tab.key }], focus: 0 }
  return change(panes, panes.focus, ({ id, tabs }) => {
    const same = tabs.findIndex((other) => other.key === tab.key)
    const at = same >= 0 ? same : tabs.findIndex((other) => !other.kept)
    if (same >= 0) tab.kept ||= tabs[same]!.kept
    return { id, tabs: at < 0 ? [...tabs, tab] : tabs.with(at, tab), current: tab.key }
  })
}

/** Adds a tab that stays, and leaves the one in front and the focus as they are. */
export function openBehind(panes: Panes, item: Shown): Panes {
  if (panes.groups.length === 0) return open(panes, item, true)
  const key = keyOf(item)
  if (panes.groups.some((group) => group.tabs.some((tab) => tab.key === key))) return panes
  return change(panes, panes.focus, (group) => ({ ...group, tabs: [...group.tabs, { key, item, kept: true }] }))
}

export const keep = (panes: Panes, at: number, key: string) =>
  change(panes, at, (group) => ({
    ...group,
    tabs: group.tabs.map((tab) => (tab.key === key ? { ...tab, kept: true } : tab)),
  }))

export const show = (panes: Panes, at: number, key: string) =>
  focus(
    change(panes, at, ({ id, tabs }) => ({
      id,
      tabs: tabs.map((tab) => (tab.key === key && tab.asleep ? { ...tab, asleep: false } : tab)),
      current: key,
    })),
    at,
  )

export const focus = (panes: Panes, at: number): Panes =>
  panes.focus === at ? panes : { ...panes, focus: at }

export function close(panes: Panes, at: number, key: string): Panes {
  const next = change(panes, at, ({ id, tabs, current }) => {
    const index = tabs.findIndex((tab) => tab.key === key)
    const rest = tabs.filter((tab) => tab.key !== key)
    const neighbor = (rest[index] ?? rest.at(-1))?.key ?? ''
    return { id, tabs: rest, current: current === key ? neighbor : current }
  })
  const groups = next.groups.filter((group) => group.tabs.length > 0)
  return { groups, focus: groups.length === next.groups.length ? next.focus : 0 }
}

export const closeOthers = (panes: Panes, at: number, key: string) =>
  change(panes, at, ({ id, tabs }) => ({
    id,
    tabs: tabs.filter((tab) => tab.key === key),
    current: key,
  }))

/** Opens a tab on the other side too. */
export function split(panes: Panes, at: number, key: string): Panes {
  const tab = panes.groups[at]?.tabs.find((tab) => tab.key === key)
  if (!tab) return panes
  const other = at === 0 ? 1 : 0
  const id = panes.groups[at]!.id === 0 ? 1 : 0
  const groups = panes.groups[other]
    ? panes.groups
    : [...panes.groups, { id, tabs: [], current: '' } satisfies Group]
  return open({ groups, focus: other }, tab.item, true)
}

/** On the side where `key` is not, which is made if there is only one. */
export function openBeside(panes: Panes, key: string, item: Shown): Panes {
  const at = panes.groups[panes.focus]?.current === key ? panes.focus : 0
  const other = at === 0 ? 1 : 0
  const id = panes.groups[at]?.id === 0 ? 1 : 0
  const groups = panes.groups[other]
    ? panes.groups
    : [...panes.groups, { id, tabs: [], current: '' } satisfies Group]
  return open({ groups, focus: other }, item)
}

/** Closes what no longer exists. */
export function forget(panes: Panes, item: Shown): Panes {
  const key = keyOf(item)
  return panes.groups.reduceRight(
    (all, group, i) => (group.tabs.some((tab) => tab.key === key) ? close(all, i, key) : all),
    panes,
  )
}
