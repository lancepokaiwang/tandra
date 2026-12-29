import { useEffect, useRef } from 'react'
import type { Now } from '../agents'
import type { Project } from '../api'
import { type Texts, timeAgo, useTexts } from '../i18n'
import type { News, Notice } from '../notices'
import type { Quiet } from '../quiet'
import { AgentsPanel } from './Agents'
import { Empty } from './Empty'
import { Icon } from './Icon'
import { QuietChoice } from './QuietChoice'

/** Buttons with this open and close the center themselves. */
export const OPENS_NOTICES = { 'data-notices': '', 'aria-haspopup': 'dialog' } as const

/** Each kind looks and sounds like one of three. */
export const LOOKS = { waiting: 'waiting', allow: 'waiting', answer: 'waiting', done: 'done', failed: 'failed', look: 'failed', schedule: 'failed' } as const

export const noticeText = ({ kind, tool }: News, t: Texts) =>
  kind === 'schedule' ? t.scheduleMissed : kind === 'waiting' || kind === 'done' || kind === 'failed' ? t.noticeKinds[kind](tool ? t.programs[tool] : '') : t.taskNews[kind]

/** What the agents do now, and what has happened. It lies above the page and moves nothing. */
export function Notices(props: {
  agents: Now[]
  projects: Project[]
  refresh: number
  notices: Notice[]
  /** Until when it is quiet. */
  quiet: Quiet
  onQuiet: (quiet: Quiet) => void
  onAgent: (agent: Now) => void
  onNotice: (notice: Notice) => void
  onClear: () => void
  onClose: () => void
}) {
  const t = useTexts()
  const element = useRef<HTMLDivElement>(null)
  const close = useRef(props.onClose)
  close.current = props.onClose
  useEffect(() => {
    const back = document.activeElement
    element.current!.focus()
    const outside = (e: Event) => {
      const target = e.target as Element
      if (!element.current?.contains(target) && !target.closest('[data-notices]')) close.current()
    }
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      if (document.activeElement === document.body && back instanceof HTMLElement) back.focus()
    }
  }, [])
  return (
    <div
      ref={element}
      className="notices"
      role="dialog"
      aria-label={t.notifications}
      tabIndex={-1}
      onKeyDown={(e) => e.key === 'Escape' && props.onClose()}
    >
      <header>
        <h2>{t.notifications}</h2>
        <button className="ghost" aria-label={t.close} onClick={props.onClose}>
          <Icon name="close" />
        </button>
      </header>
      <QuietChoice quiet={props.quiet} onChange={props.onQuiet} />
      <AgentsPanel agents={props.agents} projects={props.projects} refresh={props.refresh} onOpen={props.onAgent} />
      <section aria-label={t.notices}>
        <h3>
          {t.notices}
          {props.notices.length > 0 && (
            <button className="link" onClick={props.onClear}>
              {t.clearNotices}
            </button>
          )}
        </h3>
        {props.notices.length === 0 && <Empty icon="bell" text={t.noNotices} />}
        <ul className="notice-list">
          {props.notices.map((notice) => {
            const project = props.projects.find((one) => one.id === notice.project_id)
            return (
              <li key={notice.id}>
                <button
                  className={`${LOOKS[notice.kind]} ${notice.read ? '' : 'new'}`}
                  disabled={!project?.exists && notice.kind !== 'schedule'}
                  onClick={() => props.onNotice(notice)}
                >
                  <Icon name={notice.tool ?? (notice.kind === 'schedule' ? 'clock' : 'task')} size={14} />
                  <span>
                    <strong>{noticeText(notice, t)}</strong>
                    <small>{[notice.title, project?.name].filter(Boolean).join(' · ')}</small>
                  </span>
                  <time dateTime={notice.at}>{timeAgo(notice.at, t)}</time>
                </button>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
