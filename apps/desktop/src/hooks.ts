import { useCallback, useEffect, useRef, useState } from 'react'

const REFRESH_MS = 1000
/** Without the focus, only every third time. */
const UNFOCUSED_STEPS = 3

/**
 * Counts up when files may have changed: regularly while the project is on
 * screen, at once on return, and when the returned function is called.
 */
export function useRefresh(active: boolean): [number, () => void] {
  const [count, setCount] = useState(0)
  const started = useRef(false)
  const refresh = useCallback(() => setCount((n) => n + 1), [])
  useEffect(() => {
    if (!active) return
    if (started.current) refresh()
    started.current = true
    let step = 0
    const timer = setInterval(() => {
      if (document.hidden) return
      step++
      if (document.hasFocus() || step % UNFOCUSED_STEPS === 0) refresh()
    }, REFRESH_MS)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [active, refresh])
  return [count, refresh]
}

type Loaded<T> = { key: string; value?: T; error?: unknown }

/**
 * Loads a value for `key`, and again whenever `refresh` changes. The old value
 * stays on screen during a refresh, but never for another key. A refresh is
 * skipped while the one before is still running.
 */
export function useLoaded<T>(key: string, refresh: number, load: () => Promise<T>) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ key })
  const latest = useRef(key)
  const running = useRef<string | null>(null)
  latest.current = key
  useEffect(() => {
    if (running.current === key) return
    running.current = key
    const finish = (result: Loaded<T>) => {
      if (running.current === key) running.current = null
      if (latest.current === key) setLoaded(result)
    }
    load().then(
      (value) => finish({ key, value }),
      (error) => finish({ key, error }),
    )
    // `load` is new in every render, and `key` says what it loads.
  }, [key, refresh])
  return loaded.key === key ? loaded : { key }
}
