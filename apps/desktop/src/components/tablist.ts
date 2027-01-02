import type { KeyboardEvent } from 'react'

/** Where a key leads in a list of tabs, or nothing if it is not one of its keys. */
export function nextTab(e: KeyboardEvent, now: number, count: number): number | undefined {
  if ((e.target as Element).getAttribute('role') !== 'tab') return undefined
  if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return undefined
  const next = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: count - 1 }[e.key]
  if (next === undefined || count === 0) return undefined
  e.preventDefault()
  return (next + count) % count
}

/** Whether the key closes the tab that has the focus. Its button is no stop of its own for Tab. */
export const closesTab = (e: KeyboardEvent) =>
  e.key === 'Delete' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (e.target as Element).getAttribute('role') === 'tab'

/** The ids that join a tab and what it shows. A key can have spaces, and an id cannot. */
export const tabIds = (list: string, key: string | number) => {
  const name = `${list}-${encodeURIComponent(key)}`
  return { tab: `tab-${name}`, panel: `panel-${name}` }
}
