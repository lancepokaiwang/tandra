import { useEffect, useRef } from 'react'

const isMac = /Mac/.test(navigator.platform)
export const QUICK_KEYS = isMac ? '⌘K' : 'Ctrl+K'

/** `lists` are those beside the editor: the files, the changes and so on. */
export type Shortcut = 'search' | 'help' | 'lists' | 'terminals' | 'settings'

/** With another keyboard or an input method, the key can have another letter. */
const isKey = (e: KeyboardEvent, letter: string, code: string) =>
  e.key.toLowerCase() === letter || (!/^[\x20-\x7e]$/.test(e.key) && e.code === code)

function shortcutOf(e: KeyboardEvent): Shortcut | undefined {
  if (e.shiftKey || e.altKey) return undefined
  if (e.key === 'F1' && !e.ctrlKey && !e.metaKey) return 'help'
  // On a Mac, ⌘` goes to the next window, so this is the same key everywhere.
  if (e.code === 'Backquote' && e.ctrlKey && !e.metaKey) return 'terminals'
  // On a Mac, Ctrl+K and Ctrl+B belong to the text field.
  if (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return undefined
  if (isKey(e, 'k', 'KeyK')) return 'search'
  if (isKey(e, 'b', 'KeyB')) return 'lists'
  if (isKey(e, ',', 'Comma')) return 'settings'
  return undefined
}

/** Whether something else needs the key. */
function isTaken(shortcut: Shortcut, target: Element): boolean {
  if (target.closest?.('.screen') || document.querySelector('dialog[open]')) return true
  if (shortcut === 'search') return false
  // An open menu has the keys.
  if (document.querySelector('[role=menu]')) return true
  if (shortcut === 'help') return false
  if (document.querySelector('.notices')) return true
  return shortcut === 'lists' && !!target.closest?.('input, textarea, select, [contenteditable=true]')
}

/** Calls what belongs to a key, except where a program, a dialog or a text needs it. */
export function useShortcuts(actions: Partial<Record<Shortcut, (() => void) | undefined>>) {
  const latest = useRef(actions)
  latest.current = actions
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      const shortcut = shortcutOf(e)
      const act = shortcut && latest.current[shortcut]
      if (!act || e.defaultPrevented || e.isComposing || isTaken(shortcut, e.target as Element)) return
      e.preventDefault()
      // A key that is held down must not open and close it again and again.
      if (!e.repeat) act()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}
