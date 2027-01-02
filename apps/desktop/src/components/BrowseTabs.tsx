import type { KeyboardEvent, ReactNode } from 'react'
import { useSlider } from '../hooks'
import { useTexts, type Texts } from '../i18n'
import { useSettings } from '../settings'
import { moveShown, type TabId, type TabSetting } from '../sidebar'
import { Icon, type IconName } from './Icon'
import { type MenuItem, useMenu } from './Menu'
import { nextTab, tabIds } from './tablist'
import { useDrag } from './useDrag'

export const TAB_ICONS: Record<TabId, IconName> = {
  files: 'folder',
  changes: 'source',
  tasks: 'task',
  conversations: 'chat',
  pulls: 'pull',
}
export const tabNames = (t: Texts): Record<TabId, string> => ({
  files: t.files,
  changes: t.changes,
  tasks: t.tasks,
  conversations: t.conversations,
  pulls: t.pulls,
})
/** What chats without a project have. */
const GENERAL: TabId[] = ['files', 'conversations']

/** The one that a project starts with. */
export const firstTab = (tabs: TabSetting[], general: boolean): TabId =>
  general ? 'conversations' : (tabs.find((tab) => !tab.hidden)?.id ?? 'files')

/** The lists of a project, in the order of the user. */
export function BrowseTabs(props: {
  tab: TabId
  /** Names the list in the ids of its tabs and panels. */
  list: string
  general: boolean
  counts: Partial<Record<TabId, { count: number; needs?: string }>>
  onTab: (tab: TabId) => void
  onTabs: (tabs: TabSetting[]) => void
  children: ReactNode
}) {
  const t = useTexts()
  const { tabs, tabNames: named } = useSettings()
  const { tab: current, onTabs } = props
  const names = tabNames(t)
  const openMenu = useMenu()
  const slider = useSlider<HTMLDivElement>()
  const all = tabs.filter(({ id }) => !props.general || GENERAL.includes(id))
  // Tandra can lead the user to a hidden one.
  const shown = all.filter(({ id, hidden }) => !hidden || id === current)
  const drag = useDrag((key, spot) => onTabs(moveShown(tabs, key.split(' ')[1] as TabId, spot)), true)
  const hide = (id: TabId, hidden: boolean) => onTabs(tabs.map((tab) => (tab.id === id ? { id, hidden } : tab)))
  const items = (id: TabId): MenuItem[] => {
    const at = shown.findIndex((tab) => tab.id === id)
    const others = all.filter((tab) => !tab.hidden && tab.id !== id)
    const to = (next: TabSetting | undefined, where: 'before' | 'after') => ({
      disabled: !next,
      run: () => next && onTabs(moveShown(tabs, id, { key: `tab ${next.id}`, where })),
    })
    return [
      { label: t.moveLeft, icon: 'back', ...to(shown[at - 1], 'before') },
      { label: t.moveRight, icon: 'arrow', ...to(shown[at + 1], 'after') },
      {
        label: t.hideTab,
        icon: 'close',
        disabled: others.length === 0,
        run: () => {
          hide(id, true)
          if (id === current) props.onTab(others[0]!.id)
        },
      },
      ...all.filter((tab) => tab.hidden).map((tab): MenuItem => ({ label: t.showPlace(names[tab.id]), icon: 'plus', run: () => hide(tab.id, false) })),
    ]
  }
  const keys = (e: KeyboardEvent) => {
    const next = nextTab(e, shown.findIndex(({ id }) => id === current), shown.length)
    if (next === undefined) return
    const { id } = shown[next]!
    props.onTab(id)
    document.getElementById(tabIds(props.list, id).tab)?.focus()
  }
  return (
    <div className="lists">
      <div
        className={drag.dragging ? 'tabs slide dragging' : 'tabs slide'}
        ref={slider}
        role="tablist"
        aria-label={t.projectLists}
        onKeyDown={keys}
      >
        {shown.map(({ id }) => {
          const { count = 0, needs } = props.counts[id] ?? {}
          return (
            <button
              key={id}
              {...drag.item(`tab ${id}`)}
              title={named || id === current ? undefined : names[id]}
              role="tab"
              id={tabIds(props.list, id).tab}
              aria-selected={id === current}
              aria-controls={id === current ? tabIds(props.list, id).panel : undefined}
              tabIndex={id === current ? 0 : -1}
              data-current={id === current ? '' : undefined}
              onClick={() => props.onTab(id)}
              onContextMenu={(e) => openMenu(e, items(id))}
            >
              <Icon name={TAB_ICONS[id]} />
              <span className={named || id === current ? 'tab-name' : 'tab-name unseen'}>{names[id]}</span>
              {count > 0 && (
                <span className={needs ? 'count needs' : 'count'} title={needs} key={count}>
                  {count}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {props.children}
    </div>
  )
}
