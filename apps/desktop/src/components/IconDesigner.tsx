import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { designIcons, type Subscription } from '../api'
import { describeError, useTexts } from '../i18n'
import { AIS, Dialog, useAttempt } from './Dialogs'
import { Avatar, hueOf, Icon } from './Icon'

/** For an `img`, in which no script of the picture runs. */
export const pictureOf = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`

/** An AI draws some icons, and the user picks one. */
export function IconDesigner(props: {
  /** One that is there says itself what it is for. */
  project?: number
  name: string
  purpose?: string
  onPick: (svg: string) => unknown
  onClose: () => void
}) {
  const t = useTexts()
  const [tool, setTool] = useState<Subscription>('claude')
  const [style, setStyle] = useState('')
  const [drawn, setDrawn] = useState<string[]>()
  const [picked, setPicked] = useState<string>()
  const [drawing, setDrawing] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const { attempt, busy, problem } = useAttempt()
  const there = useRef(true)
  useEffect(() => {
    there.current = true
    return () => void (there.current = false)
  }, [])
  const draw = async () => {
    setDrawing(true)
    setFailure(undefined)
    setDrawn(undefined)
    setPicked(undefined)
    try {
      const all = await designIcons(tool, { projectId: props.project ?? null, name: props.name, purpose: props.purpose ?? '', style: style.trim() })
      if (there.current) setDrawn(all)
    } catch (e) {
      if (there.current) setFailure(e)
    }
    if (there.current) setDrawing(false)
  }
  return (
    <Dialog form title={t.designIconTitle(props.name)} onClose={props.onClose}>
      {(close) => (
        <div>
          <div className="fields">
            <label className="field">
              {t.designWith}
              <select value={tool} disabled={drawing} onChange={(e) => setTool(e.target.value as Subscription)}>
                {AIS.map((one) => (
                  <option key={one} value={one}>
                    {t.programs[one]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t.designStyle}
              <input maxLength={300} placeholder={t.designStyleExample} value={style} disabled={drawing} onChange={(e) => setStyle(e.target.value)} />
            </label>
          </div>
          <div className={drawing ? 'drawings drawing' : 'drawings'} role="group" aria-label={t.designChoices} aria-busy={drawing}>
            {(drawn ?? Array<undefined>(4).fill(undefined)).map((svg, i) =>
              svg === undefined ? (
                <span key={i} className="drawing-place" style={{ '--i': i } as CSSProperties}>
                  <Icon name="spark" size={20} />
                </span>
              ) : (
                <button
                  key={i}
                  style={{ '--i': i } as CSSProperties}
                  aria-label={t.designChoice(i + 1)}
                  aria-pressed={picked === svg}
                  onClick={() => setPicked(svg)}
                >
                  <img src={pictureOf(svg)} alt="" draggable={false} />
                </button>
              ),
            )}
          </div>
          <p role="status">{drawing ? t.designing : drawn ? t.designPick : t.designHint}</p>
          {failure !== undefined && (
            <p role="alert" className="error">
              {describeError(failure, t)}
            </p>
          )}
          {problem}
          <footer>
            <button onClick={close}>{t.cancel}</button>
            <button className={drawn ? '' : 'primary'} disabled={drawing || busy} onClick={draw}>
              <Icon name="spark" size={14} />
              {drawn ? t.designAgain : t.design}
            </button>
            {drawn && (
              <button className="primary" disabled={!picked || busy} onClick={() => attempt(() => props.onPick(picked!), close)}>
                {t.useIcon}
              </button>
            )}
          </footer>
        </div>
      )}
    </Dialog>
  )
}

/** The icon of a project that is not there yet. It follows the name while the user types. */
export function LivingIcon({ name, svg }: { name: string; svg?: string }) {
  return (
    <div className="living-icon" style={{ '--hue': hueOf(name) } as CSSProperties} aria-hidden="true">
      {/* Another animation each time, so that it starts again. */}
      <span className="beat" data-beat={svg ? 'drawn' : [...name].length % 2}>
        {name || svg ? (
          <Avatar name={name} icon={svg && pictureOf(svg)} />
        ) : (
          <span className="avatar">
            <Icon name="plus" size={26} />
          </span>
        )}
      </span>
      <i />
      <i />
      <i />
    </div>
  )
}
