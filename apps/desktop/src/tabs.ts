import type { ChatDrafts } from './chatDrafts'
import { type ChatState, titleOf } from './chats'
import { EMPTY, type Group, keyOf, type Panes, type Shown, type Tab } from './panes'

/** The open tabs of each project, which are there again after a restart. */
const keyFor = (project: number) => `tandra.tabs.${project}`

/** What can be opened again. A change may be gone, and an empty chat is not worth it. */
function lasting(tab: Tab, state: ChatState | undefined, hasDraft: boolean): Shown | undefined {
  const { item } = tab
  if (item.type === 'change') return
  if (item.type !== 'chat') return item
  const { tool, number, from, mode } = item
  if (!state?.conversation) return hasDraft || from ? { type: 'chat', tool, number, from, mode } : undefined
  return {
    type: 'conversation',
    conversation: { tool, id: state.conversation, title: titleOf(state) ?? null, at: Date.now(), origin: 'unknown', resumable: true },
  }
}

export function saveTabs(project: number, panes: Panes, stateOf: (key: string) => ChatState | undefined, drafts: ChatDrafts) {
  const groups = panes.groups.flatMap(({ id, tabs, current }): Group[] => {
    const kept: Tab[] = []
    let front = ''
    for (const tab of tabs) {
      const item = lasting(tab, stateOf(tab.key), drafts.get(tab.key) !== undefined)
      if (!item) continue
      const key = keyOf(item)
      if (tab.key === current) front = key
      if (!kept.some((one) => one.key === key)) kept.push({ key, item, kept: tab.kept })
    }
    return kept.length > 0 ? [{ id, tabs: kept, current: front || kept.at(-1)!.key }] : []
  })
  try {
    if (groups.length === 0) localStorage.removeItem(keyFor(project))
    else localStorage.setItem(keyFor(project), JSON.stringify({ groups, focus: groups[panes.focus] ? panes.focus : 0 }))
  } catch {
    // Then they are not there after a restart.
  }
}

/** The chats among them sleep: no AI starts before the user wants to go on. */
export function readTabs(project: number): Panes {
  try {
    const { groups, focus } = JSON.parse(localStorage.getItem(keyFor(project)) ?? '') as Panes
    const all = groups.map(({ id, tabs, current }): Group => ({
      id: id === 1 ? 1 : 0,
      current: String(current),
      tabs: tabs.map(({ item, kept }) => {
        const asleep = item.type === 'chat' || item.type === 'conversation'
        return { key: keyOf(item), item, kept: !!kept, ...(asleep && { asleep }) }
      }),
    }))
    const whole = all.every(({ tabs, current }) => tabs.some((tab) => tab.key === current))
    return whole && all.length > 0 && all.length < 3 && all[focus] ? { groups: all, focus } : EMPTY
  } catch {
    return EMPTY
  }
}

export const forgetTabs = (project: number) => localStorage.removeItem(keyFor(project))
