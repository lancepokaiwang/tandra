import { useLayoutEffect, useRef, useState } from 'react'
import { useTexts } from '../i18n'

type Box = { left: number; top: number; width: number; height: number }
const IN_PROJECT = '.project-view:not([hidden])'
/** What each step points at. The texts have the same names. */
const STEPS = [
  { id: 'projects', at: '.sidebar .add', project: false },
  { id: 'lists', at: `${IN_PROJECT} .browse`, project: true },
  { id: 'chats', at: `${IN_PROJECT} .preview`, project: true },
  { id: 'terminal', at: `${IN_PROJECT} .terminals`, project: true },
  { id: 'notices', at: '.sidebar [data-drag="place notices"]', project: false },
  { id: 'help', at: '.sidebar .place.help', project: false },
] as const
export type StepId = (typeof STEPS)[number]['id']

/** The page moves for a while after each step, and nothing tells when it is still. */
const LOOK_MS = 120
/** Between the marked place, the card and the edge of the window. */
const GAP = 12

/** Nothing if it is hidden, or folded away. */
function find(selector: string): Box | undefined {
  const element = document.querySelector(selector)
  if (!element || element.closest('[inert]')) return
  const { left, top, width, height } = element.getBoundingClientRect()
  return width > 0 && height > 0 ? { left, top, width, height } : undefined
}

/** Next to the marked place where there is room, and always inside the window. */
export function place(box: Box | undefined, card: { width: number; height: number }, window: { width: number; height: number }) {
  const inside = (at: number, size: number, all: number) => Math.max(GAP, Math.min(at, all - size - GAP))
  const middle = { left: (window.width - card.width) / 2, top: (window.height - card.height) / 2 }
  const at = (left: number, top: number) => ({
    left: inside(left, card.width, window.width),
    top: inside(top, card.height, window.height),
  })
  if (!box) return at(middle.left, middle.top)
  const right = box.left + box.width + GAP
  const below = box.top + box.height + GAP
  if (right + card.width + GAP <= window.width) return at(right, box.top)
  if (box.left - GAP * 2 >= card.width) return at(box.left - GAP - card.width, box.top)
  if (below + card.height + GAP <= window.height) return at(box.left, below)
  if (box.top - GAP * 2 >= card.height) return at(box.left, box.top - GAP - card.height)
  // No side has room, so it covers as little as it can.
  return at(box.left > window.width - right ? 0 : window.width, box.top)
}

/** Shows the parts of the window one after the other. It changes nothing. */
export function Tour(props: {
  hasProject: boolean
  /** Called before each step, so that its part of the window is there. */
  onStep: (inProject: boolean) => void
  onClose: () => void
}) {
  const t = useTexts()
  const [steps] = useState(() => STEPS.filter((step) => props.hasProject || !step.project))
  const [at, setAt] = useState(0)
  const step = steps[at]!
  const dialog = useRef<HTMLDialogElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)

  const [box, setBox] = useState<Box>()
  const [spot, setSpot] = useState<{ left: number; top: number }>()
  // Before the first step, because the browser moves the focus when it opens.
  useLayoutEffect(() => dialog.current?.showModal(), [])
  useLayoutEffect(() => {
    props.onStep(step.project)
    const look = () => {
      const found = find(step.at)
      const { offsetWidth: width, offsetHeight: height } = card.current!
      const where = place(found, { width, height }, { width: innerWidth, height: innerHeight })
      const same = <T,>(old: T, now: T) => (JSON.stringify(old) === JSON.stringify(now) ? old : now)
      setBox((old) => same(old, found))
      setSpot((old) => same(old, where))
    }
    look()
    const timer = setInterval(look, LOOK_MS)
    window.addEventListener('resize', look)
    next.current?.focus()
    return () => {
      clearInterval(timer)
      window.removeEventListener('resize', look)
    }
  }, [step])
  const close = () => dialog.current?.close()
  const { title, text } = t.tour[step.id]
  const last = at === steps.length - 1
  return (
    <dialog ref={dialog} className="tour" aria-label={t.tourTitle} onClose={props.onClose}>
      <div className={box ? 'tour-mark' : 'tour-mark none'} style={box} />
      <div className="tour-card" ref={card} style={spot} aria-live="polite">
        <small>
          {at + 1}/{steps.length}
        </small>
        <h3>{title}</h3>
        <p>{text}</p>
        <footer>
          {!last && (
            <button className="ghost" onClick={close}>
              {t.skip}
            </button>
          )}
          {at > 0 && <button onClick={() => setAt(at - 1)}>{t.previousStep}</button>}
          <button ref={next} className="primary" onClick={() => (last ? close() : setAt(at + 1))}>
            {last ? t.firstStepsDone : t.followingStep}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
