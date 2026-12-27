import { useEffect, useState } from 'react'
import { type Chats, type ChatState, type Helper, running } from '../chats'
import { useTexts } from '../i18n'
import { Icon } from './Icon'

/** Commands in the background do not send their output by themselves. */
const LOOK_EVERY = 1500

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  // Read aloud, it would never end.
  return (
    <time aria-hidden="true">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </time>
  )
}

/** Above the message: what goes on now, and all that runs beside it. */
export function Activity(props: {
  chat: ChatState
  name: string
  /** The helper that is shown. */
  shown: string | null
  onShow: (helper: string | null) => void
}) {
  const { chat, name, shown } = props
  const t = useTexts()
  const [all, setAll] = useState(false)
  const now = running(chat)
  const over = chat.helpers.filter((helper) => !now.includes(helper))
  const asks = chat.asks.length > 0
  if (!chat.busy && !asks && chat.helpers.length === 0) return null
  const chip = (helper: Helper) => (
    <li key={helper.id}>
      <button
        className={`helper ${helper.state}`}
        aria-pressed={helper.id === shown}
        title={helper.title ?? undefined}
        onClick={() => props.onShow(helper.id === shown ? null : helper.id)}
      >
        <span className="badge">
          <Icon name={helper.kind === 'agent' ? 'steps' : 'shell'} size={14} />
        </span>
        <span className="what">
          <span className="name">{helper.title ?? helper.id}</span>
          <small>
            {t.helperKinds[helper.kind]}
            {helper.note && ` · ${helper.note}`}
          </small>
        </span>
        <span className="state">
          {helper.state === 'running' ? (
            <span className="spinner" />
          ) : (
            <Icon name={helper.state === 'done' ? 'check' : 'close'} size={11} />
          )}
          {t.toolStates[helper.state]}
        </span>
      </button>
    </li>
  )
  return (
    <div className={`under-way ${asks ? 'asks' : ''}`}>
      <p role="status">
        {(chat.busy || asks || now.length > 0) && (
          <>
            {asks ? <span className="dot" /> : chat.resting ? <Icon name="clock" size={13} /> : <span className="spinner" />}
            <strong>{asks ? t.chatAsks(name) : chat.resting ? t.chatRests(name) : chat.busy ? t.chatWorking(name) : t.chatBehind(now.length)}</strong>
            {chat.since !== null && <Clock key={chat.since} since={chat.since} />}
          </>
        )}
      </p>
      {chat.helpers.length > 0 && (
        <div className="helpers">
          <p className="team">
            {t.helpers}
            {/* How much of the work is behind them, while there is some left. */}
            {now.length > 0 && <progress value={over.length} max={chat.helpers.length} aria-label={t.helpersOver(over.length)} />}
            {over.length > 0 && (
              <button className="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
                <Icon name="chevron" size={11} />
                {t.helpersOver(over.length)}
              </button>
            )}
          </p>
          <ul aria-label={t.helpers}>
            {now.map(chip)}
            {all && over.map(chip)}
          </ul>
        </div>
      )}
    </div>
  )
}

/** Names the helper that is shown instead of the conversation. */
export function HelperBar(props: { chats: Chats; id: string; helper: Helper; visible: boolean; onBack: () => void }) {
  const { chats, id, helper, visible } = props
  const t = useTexts()
  const live = helper.kind === 'task' && helper.state === 'running'
  useEffect(() => {
    if (!visible) return
    chats.look(id, helper.id)
    if (!live) return
    const timer = setInterval(() => chats.look(id, helper.id), LOOK_EVERY)
    return () => clearInterval(timer)
  }, [chats, id, helper.id, live, visible])
  return (
    <div className="helper-bar">
      {/* The button that was pressed is gone. */}
      <button autoFocus onClick={props.onBack}>
        <Icon name="back" size={13} />
        {t.backToChat}
      </button>
      <div>
        <strong>{helper.title ?? t.helperKinds[helper.kind]}</strong>
        <small>
          {t.helperKinds[helper.kind]} · {t.toolStates[helper.state]}
          {helper.note && ` · ${helper.note}`}
        </small>
      </div>
      {helper.canStop && (
        <button onClick={() => chats.stop(id, helper.id)}>
          <Icon name="stop" size={13} />
          {t.helperStop}
        </button>
      )}
    </div>
  )
}
