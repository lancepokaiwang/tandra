import { useEffect, useRef, useState } from 'react'

const REFRESH_MS = 3000

/**
 * Counts up when files may have changed: every few seconds while the project is
 * on screen and the window has the focus, and at once on return.
 */
export function useRefresh(active: boolean): number {
  const [count, setCount] = useState(0)
  const started = useRef(false)
  useEffect(() => {
    if (!active) return
    const refresh = () => setCount((n) => n + 1)
    if (started.current) refresh()
    started.current = true
    const timer = setInterval(() => {
      if (document.hasFocus()) refresh()
    }, REFRESH_MS)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [active])
  return count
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
