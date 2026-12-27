import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react'
import { END, type Spot } from '../sidebar'

/** Less than this is a click by a hand that is not quite still. */
const SLOP = 6

const isFolder = (key: string) => key.startsWith('folder ')
/** Places and tabs stay among themselves. */
const groupOf = (key: string) => key.match(/^(place|tab) /)?.[1]

/** Where the pointer would put it, by the elements with `data-drag`. */
function spotAt(key: string, x: number, y: number, across: boolean): Spot | null {
  const over = document
    .elementsFromPoint(x, y)
    .map((element) => element.closest<HTMLElement>('[data-drag]'))
    .find((element) => element !== null)
  if (!over) return null
  const target = over.dataset.drag!
  const { left, top, width, height } = over.getBoundingClientRect()
  const part = across ? (x - left) / width : (y - top) / height
  if (groupOf(target) !== groupOf(key)) return null
  if (target === END) return { key: END, where: 'before' }
  if (isFolder(target) && !isFolder(key)) {
    if (part < 0.3) return { key: target, where: 'before' }
    // Right below the name of an open folder is still inside it.
    return { key: target, where: part > 0.7 && over.dataset.open === undefined ? 'after' : 'into' }
  }
  // A folder goes next to another one, and never into it.
  const around = isFolder(key) && over.dataset.in ? `folder ${over.dataset.in}` : target
  return around === key ? null : { key: around, where: part < 0.5 ? 'before' : 'after' }
}

/** Lets items be moved with the pointer. The page of the window gets no drag events of the system. */
export function useDrag(onDrop: (key: string, spot: Spot) => void, across = false) {
  const [now, setNow] = useState<{ key: string; spot: Spot | null }>()
  const drop = useRef(onDrop)
  drop.current = onDrop
  const stop = useRef(() => {})
  useEffect(() => () => stop.current(), [])

  const begin = (e: ReactPointerEvent, key: string) => {
    if (e.button !== 0) return
    stop.current()
    const { clientX: x, clientY: y } = e
    let dragged = false
    let given = false
    let spot: Spot | null = null
    const move = (e: PointerEvent) => {
      // The button was let go where this window did not see it.
      if (given && e.buttons === 0) return stop.current()
      if (given || (!dragged && Math.hypot(e.clientX - x, e.clientY - y) < SLOP)) return
      dragged = true
      spot = spotAt(key, e.clientX, e.clientY, across)
      setNow({ key, spot })
    }
    const giveUp = () => {
      given = true
      setNow(undefined)
    }
    const press = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !dragged) return
      e.preventDefault()
      giveUp()
    }
    const end = () => {
      stop.current()
      if (!dragged) return
      // The click that follows is a part of the drag.
      const swallow = (e: Event) => {
        e.stopPropagation()
        e.preventDefault()
      }
      window.addEventListener('click', swallow, true)
      setTimeout(() => window.removeEventListener('click', swallow, true))
      if (!given && spot) drop.current(key, spot)
    }
    const all = { pointermove: move, pointerup: end, pointercancel: cancel, keydown: press, blur: giveUp }
    function cancel() {
      giveUp()
      stop.current()
    }
    for (const [name, listener] of Object.entries(all)) window.addEventListener(name, listener as EventListener)
    stop.current = () => {
      for (const [name, listener] of Object.entries(all)) window.removeEventListener(name, listener as EventListener)
      stop.current = () => {}
      setNow(undefined)
    }
  }
  /** What an element needs to be moved, and to have others put next to it. */
  const item = (key: string) => ({
    'data-drag': key,
    'data-dragged': now?.key === key ? '' : undefined,
    'data-spot': now?.spot?.key === key ? now.spot.where : undefined,
    onPointerDown: (e: ReactPointerEvent) => begin(e, key),
  })
  /** What the space below all items needs. */
  const end = { 'data-drag': END, 'data-spot': now?.spot?.key === END ? now.spot.where : undefined }
  return { item, end, dragging: now !== undefined }
}
