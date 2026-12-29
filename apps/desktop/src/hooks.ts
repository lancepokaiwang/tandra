import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const taken = new WeakSet<object>()
/**
 * Whether nobody has acted on this request yet. A part that failed and is drawn
 * again gets its last request once more, and must not start the same work twice.
 */
export function isNew(request: object): boolean {
  if (taken.has(request)) return false
  taken.add(request)
  return true
}

const REFRESH_MS = 1000
/** Without the focus, only every third time. */
const UNFOCUSED_STEPS = 3

/**
 * Counts up when files may have changed: regularly while the project is on
 * screen, at once on return, and when the returned function is called.
 */
export function useRefresh(active: boolean, interval = REFRESH_MS): [number, () => void] {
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
    }, interval)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [active, refresh, interval])
  return [count, refresh]
}

type Loaded<T> = { key: string; value?: T; error?: unknown }

/**
 * Loads a value for `key`, and again whenever `refresh` changes. The old value
 * stays on screen during a refresh, but never for another key. A refresh is
 * skipped while the one before is still running, but a change of `now` is not:
 * it loads at once, and the answers of older loads are dropped. While `paused`,
 * nothing loads, the value stays, and the answer of a running load is dropped.
 * It loads again at the end of the pause.
 */
export function useLoaded<T>(key: string, refresh: number, load: () => Promise<T>, now = 0, paused = false) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ key })
  const running = useRef<string | null>(null)
  const loads = useRef(0)
  useEffect(() => {
    if (paused) {
      // What is still under way was asked before the pause.
      running.current = null
      loads.current++
      return
    }
    const asked = `${now} ${key}`
    if (running.current === asked) return
    running.current = asked
    const number = ++loads.current
    const finish = (result: Loaded<T>) => {
      if (number !== loads.current) return
      running.current = null
      setLoaded(result)
    }
    load().then(
      (value) => finish({ key, value }),
      (error) => finish({ key, error }),
    )
    // `load` is new in every render, and `key` says what it loads.
  }, [key, refresh, now, paused])
  return loaded.key === key ? loaded : { key }
}

/**
 * Lets the mark behind the current item glide to the next one. CSS draws it in
 * `::before` of the container, at the place given here.
 */
export function useSlider<T extends HTMLElement>() {
  const container = useRef<T>(null)
  useLayoutEffect(() => {
    const box = container.current
    const item = box?.querySelector<HTMLElement>('[data-current]')
    if (!box) return
    if (!item) {
      delete box.dataset.slide
      return
    }
    // Without a size the container is hidden, and nobody sees the mark.
    if (item.offsetWidth === 0) return
    let [x, y] = [0, 0]
    // Something between the two can have a position of its own.
    for (let at: Element | null = item; at instanceof HTMLElement && at !== box && box.contains(at); at = at.offsetParent) {
      x += at.offsetLeft
      y += at.offsetTop
    }
    box.style.setProperty('--x', `${x}px`)
    box.style.setProperty('--y', `${y}px`)
    box.style.setProperty('--w', `${item.offsetWidth}px`)
    box.style.setProperty('--h', `${item.offsetHeight}px`)
    // The first place is taken without gliding in from the corner.
    box.dataset.slide = box.dataset.slide ? 'move' : 'first'
  })
  return container
}
