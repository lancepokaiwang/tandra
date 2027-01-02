/** What is written down under a key, by name. Broken ones are the same as none. */
export function readAll(key: string): Record<string, unknown> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    return typeof all === 'object' && all !== null && !Array.isArray(all) ? (all as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** What there was no room for, and what was written down at that time. */
const unwritten = new Map<string, { text: string; old: string | null }>()

/** What `write` has kept under a key. */
export function readText(key: string): string | null {
  const now = localStorage.getItem(key)
  const mine = unwritten.get(key)
  // Another window may have written something newer.
  return mine && mine.old === now ? mine.text : now
}

/**
 * Writes one value down, and says whether there was room for it. Without, it
 * only counts in this window and until Tandra is closed.
 */
export function write(key: string, value: unknown): boolean {
  const text = JSON.stringify(value)
  try {
    localStorage.setItem(key, text)
    unwritten.delete(key)
    return true
  } catch {
    unwritten.set(key, { text, old: localStorage.getItem(key) })
    return false
  }
}

/**
 * Writes down only what has changed here, because another window may have changed
 * the others. `undefined` takes one away. Says whether there was room for it.
 */
export function writeChanged(key: string, changed: Iterable<string>, valueOf: (name: string) => unknown): boolean {
  const all = new Map(Object.entries(readAll(key)))
  for (const name of changed) {
    const value = valueOf(name)
    if (value === undefined) all.delete(name)
    else all.set(name, value)
  }
  try {
    if (all.size === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(Object.fromEntries(all)))
    return true
  } catch {
    return false
  }
}
