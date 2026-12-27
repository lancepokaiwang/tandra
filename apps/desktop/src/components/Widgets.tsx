import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react'
import { useTexts } from '../i18n'
import { DEFAULT_WIDGETS, type Widget, WIDGET_SIZE } from '../settings'
import { Icon } from './Icon'

/** The same as in the styles. */
const ROW = 36
const GAP = 12
/** The height of a line in which all are empty. */
const LOW = 3

/** Widgets without anything take less room, if that leaves no hole next to them. The size that the user gave stays. */
export function lowered(widgets: Widget[], isEmpty: (id: Widget['id']) => boolean): Widget[] {
  const lines: Widget[][] = []
  let wide = Infinity
  for (const widget of widgets) {
    if (wide + widget.w > 12) {
      lines.push([])
      wide = 0
    }
    lines.at(-1)!.push(widget)
    wide += widget.w
  }
  const isLow = ({ id, h }: Widget) => isEmpty(id) && h === DEFAULT_WIDGETS.find((one) => one.id === id)!.h
  return lines.flatMap((line) => (line.every(isLow) ? line.map((widget) => ({ ...widget, h: LOW })) : line))
}

/** Moves one to the place of another one. */
export function moved(widgets: Widget[], id: Widget['id'], to: number): Widget[] {
  const one = widgets.find((widget) => widget.id === id)
  if (!one || to < 0 || to >= widgets.length) return widgets
  const rest = widgets.filter((widget) => widget !== one)
  return [...rest.slice(0, to), one, ...rest.slice(to)]
}

export function sized(widgets: Widget[], id: Widget['id'], w: number, h: number): Widget[] {
  const fit = (value: number, { min, max }: { min: number; max: number }) =>
    Math.max(min, Math.min(Math.round(value), max))
  return widgets.map((widget) =>
    widget.id === id ? { id, w: fit(w, WIDGET_SIZE.w), h: fit(h, WIDGET_SIZE.h) } : widget,
  )
}

/** Cards that the user can move and change in size. */
export function Widgets(props: {
  widgets: Widget[]
  /** Those without content are left out, and keep their place. */
  content: Partial<Record<Widget['id'], { title: string; view: ReactNode; empty?: boolean }>>
  onChange: (widgets: Widget[]) => void
}) {
  const t = useTexts()
  const grid = useRef<HTMLDivElement>(null)
  /** The order and the sizes while one is dragged. They are saved at the end. */
  const [draft, setDraft] = useState<Widget[]>()
  const [dragged, setDragged] = useState<Widget['id']>()
  /** The one that has just made room. It moves again only after the pointer has left it. */
  const passed = useRef<string>(undefined)
  const widgets = draft ?? props.widgets
  const shown = widgets.filter(({ id }) => props.content[id])
  /** As they are seen. */
  const sizes = lowered(shown, (id) => !!props.content[id]!.empty)

  const begin = (e: PointerEvent, id: Widget['id']) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    passed.current = undefined
    setDragged(id)
    setDraft(props.widgets)
  }
  const drag = (e: PointerEvent, id: Widget['id']) => {
    if (dragged !== id || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const over = document
      .elementsFromPoint(e.clientX, e.clientY)
      .map((element) => element.closest<HTMLElement>('[data-widget]')?.dataset.widget)
      .find((other) => other !== undefined)
    if (over === passed.current) return
    passed.current = over
    if (over && over !== id) setDraft(moved(widgets, id, widgets.findIndex((widget) => widget.id === over)))
  }
  const stretch = (e: PointerEvent, id: Widget['id']) => {
    if (dragged !== id || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const { left, top } = e.currentTarget.closest('[data-widget]')!.getBoundingClientRect()
    // The gap depends on the density.
    const gap = parseFloat(getComputedStyle(grid.current!).columnGap) || GAP
    const column = (grid.current!.clientWidth + gap) / 12
    resize(id, (e.clientX - left + gap) / column, (e.clientY - top + gap) / (ROW + gap), setDraft)
  }
  /** From the size that is seen. The same size again is no choice of the user. */
  function resize(id: Widget['id'], w: number, h: number, change: (widgets: Widget[]) => void) {
    const now = sizes.find((widget) => widget.id === id)!
    const next = sized(widgets, id, w, h).find((widget) => widget.id === id)!
    if (next.w === now.w && next.h === now.h) return
    // Only the width has changed, so the height that is not seen stays.
    const own = widgets.find((widget) => widget.id === id)!.h
    change(sized(widgets, id, next.w, next.h === now.h ? own : next.h))
  }
  const drop = () => {
    if (draft && JSON.stringify(draft) !== JSON.stringify(props.widgets)) props.onChange(draft)
    setDraft(undefined)
    setDragged(undefined)
  }
  const keys = (e: KeyboardEvent, widget: Widget, resizes: boolean) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!step) return
    e.preventDefault()
    const [x, y] = step as [number, number]
    const seen = sizes[shown.indexOf(widget)]!
    if (resizes || e.shiftKey) return resize(widget.id, seen.w + x, seen.h + y, props.onChange)
    // Past the next one that can be seen.
    const next = shown[shown.indexOf(widget) + x + y]
    if (next) props.onChange(moved(props.widgets, widget.id, props.widgets.indexOf(next)))
  }
  return (
    <div className={dragged ? 'widgets busy' : 'widgets'} ref={grid}>
      {shown.map((widget, i) => {
        const { id, w } = widget
        const { h } = sizes[i]!
        const { title, view } = props.content[id]!
        return (
          <div
            key={id}
            data-widget={id}
            className={dragged === id ? 'widget dragged' : 'widget'}
            style={{ gridColumn: `span ${w}`, gridRow: `span ${h}` }}
          >
            {view}
            <button
              className="ghost grip"
              aria-label={t.moveWidget(title)}
              title={t.widgetHint}
              onPointerDown={(e) => begin(e, id)}
              onPointerMove={(e) => drag(e, id)}
              onLostPointerCapture={drop}
              onKeyDown={(e) => keys(e, widget, false)}
            >
              <Icon name="grip" />
            </button>
            <button
              className="ghost corner"
              aria-label={t.resizeWidget(title)}
              title={t.resizeWidget(title)}
              onPointerDown={(e) => begin(e, id)}
              onPointerMove={(e) => stretch(e, id)}
              onLostPointerCapture={drop}
              onKeyDown={(e) => keys(e, widget, true)}
            />
          </div>
        )
      })}
    </div>
  )
}
