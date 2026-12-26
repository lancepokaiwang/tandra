import { useEffect, useRef } from 'react'
import type { Now } from '../agents'
import type { Project } from '../api'
import { timeAgo, useTexts } from '../i18n'
import type { Notice } from '../notices'
import { AgentsPanel } from './Agents'
import { Icon } from './Icon'

/** Buttons with this open and close the center themselves. */
export const OPENS_NOTICES = { 'data-notices': '', 'aria-haspopup': 'dialog' } as const

/** What the agents do now, and what has happened. It lies above the page and moves nothing. */
export function Notices(props: {
  agents: Now[]
  projects: Project[]
  refresh: number
  notices: Notice[]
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
        {props.notices.length === 0 && <p className="empty">{t.noNotices}</p>}
        <ul className="notice-list">
          {props.notices.map((notice) => {
            const project = props.projects.find((one) => one.id === notice.project_id)
            return (
              <li key={notice.id}>
                <button
                  className={`${notice.kind} ${notice.read ? '' : 'new'}`}
                  disabled={!project?.exists}
                  onClick={() => props.onNotice(notice)}
                >
                  <Icon name={notice.tool} size={14} />
                  <span>
                    <strong>{t.noticeKinds[notice.kind](t.programs[notice.tool])}</strong>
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
