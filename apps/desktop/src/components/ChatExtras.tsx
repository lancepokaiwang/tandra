import { type CSSProperties, type MouseEvent, useEffect, useState } from 'react'
import { openOutside, readPicture } from '../api'
import { nameOf } from '../attachments'
import type { Chats, ChatState } from '../chats'
import { describeError, useTexts } from '../i18n'
import { Dialog } from './Dialogs'
import { Icon } from './Icon'
import { MarkdownPage } from './Preview'

/** From here on, the user may want to make room. */
const NEARLY_FULL = 80

type Bar = { chats: Chats; id: string; chat: ChatState }

/** How much of what the model can remember is in use. */
export function Capacity({ chats, id, chat }: Bar) {
  const t = useTexts()
  const [open, setOpen] = useState(false)
  if (!chat.usage || chat.usage.size <= 0) return null
  const { used, size } = chat.usage
  const percent = Math.min(100, Math.round((used / size) * 100))
  const full = percent > NEARLY_FULL
  const numbers = t.capacityHint(used.toLocaleString('en-US'), size.toLocaleString('en-US'))
  const canCompact = chat.commands === null || chat.commands.some(({ name }) => name === 'compact')
  return (
    <span className={full ? 'capacity full' : 'capacity'}>
      <button aria-label={t.capacity(percent)} title={`${t.capacity(percent)}\n${numbers}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="gauge" style={{ '--used': `${percent}%` } as CSSProperties} />
        {percent}%
      </button>
      {open && <small>{numbers}</small>}
      {full && canCompact && (
        <button title={t.compactHint} disabled={chat.closed} onClick={() => chats.compact(id)}>
          {t.compact}
        </button>
      )}
    </span>
  )
}

/** What the agent wants to do, as long as something is left. */
export function TodoBar({ chats, id, chat }: Bar) {
  const t = useTexts()
  const [open, setOpen] = useState(false)
  const { todo } = chat
  const done = todo.filter((step) => step.state === 'done').length
  if (done === todo.length) return null
  const now = todo.find((step) => step.state === 'active') ?? todo.find((step) => step.state === 'pending')!
  return (
    <div className="todo-bar" role="group" aria-label={t.todoList}>
      <div className="goal-bar">
        <Icon name="task" size={14} />
        <strong>
          {done}/{todo.length}
        </strong>
        <span className="name" title={now.text}>
          {now.text}
        </span>
        <button aria-expanded={open} aria-label={open ? t.todoHide : t.todoShow} onClick={() => setOpen(!open)}>
          <span className="arrow">
            <Icon name="chevron" size={13} />
          </span>
        </button>
        <button aria-label={t.todoClose} title={t.todoClose} onClick={() => chats.hideTodo(id)}>
          <Icon name="close" size={13} />
        </button>
      </div>
      {open && (
        <ol>
          {todo.map((step, i) => (
            <li key={i} className={step.state}>
              <Icon name={step.state === 'done' ? 'check' : step.state === 'active' ? 'arrow' : 'clock'} size={12} />
              {step.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** A question that the work does not know of. */
export function AsideCard(props: Bar & { projectId: number; root: string; missing: boolean; onOpen: (path: string, event: MouseEvent, full: boolean) => void }) {
  const { chats, id, chat } = props
  const t = useTexts()
  const { aside } = chat
  if (!aside) return null
  const failed = aside.done && aside.text === null
  const why = typeof aside.error === 'string' || aside.error === undefined ? aside.error : describeError(aside.error, t)
  return (
    <div className="aside" role="group" aria-label={t.aside}>
      <header>
        <Icon name="chat" size={14} />
        <strong className="name" title={aside.question}>
          {aside.question}
        </strong>
        <button className="ghost" aria-label={t.close} title={t.close} onClick={() => chats.closeAside(id)}>
          <Icon name="close" size={13} />
        </button>
      </header>
      {!aside.done && <small role="status">{t.asideWaiting}</small>}
      {failed && (
        <p role="alert" className="error">
          {t.asideFailed} {why}
        </p>
      )}
      {aside.text !== null && (
        <MarkdownPage projectId={props.projectId} missing={props.missing} path="" root={props.root} text={aside.text} onOpen={props.onOpen} />
      )}
    </div>
  )
}

/** Only there while a server with tools for the agent does not work. */
export function ServerStatus({ chats, id, chat }: Bar) {
  const t = useTexts()
  const [open, setOpen] = useState(false)
  /** Those that try again, until the tool has said how they are. */
  const [trying, setTrying] = useState<string[]>([])
  const { servers } = chat
  useEffect(() => setTrying([]), [servers, chat.error])
  if (servers.length === 0) return null
  return (
    <span className="servers">
      {/* One that only needs a sign-in may never have been wanted. */}
      <button className={servers.some(({ state }) => state === 'failed') ? 'failed' : undefined} aria-label={t.serversBad(servers.length)} title={t.serversBad(servers.length)} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="plug" size={13} />
        {servers.length}
      </button>
      {open && (
        <span role="group" aria-label={t.servers}>
          {servers.map(({ name, state, error, can_connect }) => (
            <span key={name} className="server">
              <strong>{name}</strong> {t.serverStates[state]}
              {error && (
                <small className="name" title={error}>
                  {error}
                </small>
              )}
              {can_connect && (
                <button
                  disabled={trying.includes(name)}
                  onClick={() => {
                    setTrying([...trying, name])
                    chats.connect(id, name)
                  }}
                >
                  {trying.includes(name) ? t.serverConnecting : t.serverConnect}
                </button>
              )}
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

/** Asks what should happen to the files that the agent has changed since a message. */
export function RestartDialog(props: {
  files: string[]
  /** The agent works, and nobody should change its files. */
  working: boolean
  /** Gives the reason if they could not be brought back. */
  onRestore: () => Promise<string | null>
  onRestart: () => void
  onClose: () => void
}) {
  const t = useTexts()
  const [restore, setRestore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const start = async (close: () => void) => {
    setError(null)
    if (restore) {
      setBusy(true)
      const failed = await props.onRestore()
      setBusy(false)
      if (failed !== null) return setError(failed)
    }
    close()
    props.onRestart()
  }
  return (
    <Dialog title={t.restart} busy={busy} onClose={props.onClose}>
      {(close) => (
        <div>
          <p>{t.restartHint}</p>
          <p>{t.restartFiles}</p>
          <ul className="all-that-goes">
            {props.files.map((file) => (
              <li key={file} className="what-goes">
                {file}
              </li>
            ))}
          </ul>
          <label className="check">
            <input type="checkbox" checked={restore} disabled={busy} onChange={(e) => setRestore(e.target.checked)} />
            {t.restoreToo}
          </label>
          {restore && <p>{t.restoreHint}</p>}
          {error !== null && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <footer>
            <button disabled={busy} onClick={close}>
              {t.cancel}
            </button>
            <button autoFocus className={restore ? 'danger' : 'primary'} disabled={busy || (restore && props.working)} onClick={() => start(close)}>
              {t.restart}
            </button>
          </footer>
        </div>
      )}
    </Dialog>
  )
}

/** One that the agent has made. A click opens it in full size. */
export function MadePicture({ path, onError }: { path: string; onError: (error: unknown) => void }) {
  const [source, setSource] = useState<string>()
  useEffect(() => {
    let over = false
    readPicture(path).then(
      (picture) => !over && picture.kind === 'image' && setSource(picture.data_url),
      // Its name stays.
      () => {},
    )
    return () => {
      over = true
    }
  }, [path])
  return (
    <button className="made" title={path} onClick={() => openOutside(path).catch(onError)}>
      {source ? (
        <img src={source} alt={nameOf(path)} />
      ) : (
        <>
          <Icon name="image" size={14} /> {nameOf(path)}
        </>
      )}
    </button>
  )
}
