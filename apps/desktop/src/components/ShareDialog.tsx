import { type ReactNode, useEffect, useRef, useState } from 'react'
import { copyPicture, savePicture } from '../api'
import { describeError, useTexts } from '../i18n'
import { picture } from '../picture'
import { Icon } from './Icon'

/** Shows exactly what others will see. The user passes it on themselves. */
export function ShareDialog(props: {
  /** Of the file. */
  name: string
  children: (names: boolean) => ReactNode
  onClose: () => void
}) {
  const t = useTexts()
  const dialog = useRef<HTMLDialogElement>(null)
  const paper = useRef<HTMLDivElement>(null)
  const [names, setNames] = useState(false)
  const [drawn, setDrawn] = useState<{ png: Blob; url: string }>()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string>()
  const [error, setError] = useState<unknown>()
  const close = () => dialog.current?.close()
  useEffect(() => dialog.current?.showModal(), [])
  useEffect(() => {
    let current = true
    setDrawn(undefined)
    setError(undefined)
    picture(paper.current!.firstElementChild as HTMLElement)
      .then(async (png) => ({ png, url: await dataUrl(png) }))
      .then(
        (drawn) => current && setDrawn(drawn),
        (e) => current && setError(e),
      )
    return () => {
      current = false
    }
  }, [names])
  const run = async (work: (png: Blob) => Promise<string | undefined>) => {
    setBusy(true)
    setDone(undefined)
    setError(undefined)
    try {
      setDone(await work(drawn!.png))
    } catch (e) {
      setError(e)
    }
    setBusy(false)
  }
  return (
    <>
      {/* Away from the dialog, which has styles of its own. */}
      <div className="share-source" ref={paper} aria-hidden="true">
        {props.children(names)}
      </div>
      <dialog
        ref={dialog}
        className="settings confirm share"
        aria-labelledby="share-title"
        onClose={props.onClose}
        onClick={(e) => e.target === e.currentTarget && close()}
      >
        <div className="settings-body">
          <h2 id="share-title">{t.shareTitle}</h2>
          <div className="share-paper">{drawn && <img src={drawn.url} alt={t.bill} />}</div>
          <label>
            <input
              type="checkbox"
              checked={names}
              disabled={busy}
              onChange={(e) => {
                setNames(e.target.checked)
                setDone(undefined)
              }}
            />
            {t.shareNames}
          </label>
          <p role="status">{done ?? t.shareNote}</p>
          {error !== undefined && (
            <p role="alert" className="error">
              {describeError(error, t)}
            </p>
          )}
          <footer>
            <button onClick={close}>{t.close}</button>
            <button
              disabled={busy || !drawn}
              onClick={() => run(async (png) => ((await savePicture(props.name, png)) ? t.pictureSaved : undefined))}
            >
              {t.savePicture}
            </button>
            <button
              className="primary"
              disabled={busy || !drawn}
              onClick={() => run((png) => copyPicture(png).then(() => t.pictureCopied))}
            >
              <Icon name="copy" size={14} />
              {t.copyPicture}
            </button>
          </footer>
        </div>
      </dialog>
    </>
  )
}

const dataUrl = (png: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(png)
  })
