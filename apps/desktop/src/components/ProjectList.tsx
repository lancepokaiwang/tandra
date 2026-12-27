import { type FocusEvent, useEffect, useRef, useState } from 'react'
import type { Now } from '../agents'
import type { Project } from '../api'
import { useSlider } from '../hooks'
import { useTexts } from '../i18n'
import { AgentState } from './Agents'
import { Avatar, Icon } from './Icon'
import { marks } from '../names'
import { useMenu } from './Menu'
import { OPENS_NOTICES } from './Notices'
import { useProjectActions } from './ProjectActions'
import { QUICK_KEYS } from './QuickOpen'

/** A project, the overview (`null`), or the statistics and the bill. */
export type Place = number | null | 'report' | 'schedules'

/** Long enough that the way past it does not open it, or the way out of it close it. */
const OPEN_MS = 90
const CLOSE_MS = 180

export function ProjectList(props: {
  projects: Project[]
  /** Where the chats without a project are, once there was one. */
  general: Project | undefined
  onGeneral: () => void
  selected: Place
  waiting: number
  /** How many programs run in the terminals of each project. */
  live: Record<number, number>
  agents: Now[]
  /** Projects with a task that waits for a permission. */
  needy: number[]
  /** Projects where an agent has finished since the user looked. */
  news: number[]
  onSelect: (place: Place) => void
  onAddExisting: () => void
  onCreate: () => void
  /** What the user has not seen yet. */
  unseen: number
  onNotices: () => void
  onQuickOpen: () => void
  onSettings: () => void
  /** The version that waits to be installed. */
  update: string | null
  onUpdate: () => void
  /** Stays wide. Otherwise it is only wide under the mouse, above the page. */
  pinned: boolean
  onPin: (pinned: boolean) => void
}) {
  const t = useTexts()
  const slider = useSlider<HTMLDivElement>()
  const openMenu = useMenu()
  const projectItems = useProjectActions()
  const marked = marks(props.projects)
  const toggle = props.pinned ? t.unpinSidebar : t.pinSidebar
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const later = (next: boolean) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), next ? OPEN_MS : CLOSE_MS)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  // With the keyboard, too. A click gives the focus as well, but needs nothing.
  const focus = (e: FocusEvent) => {
    if (e.target.matches(':focus-visible')) later(true)
  }
  const blur = (e: FocusEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) later(false)
  }
  const wide = props.pinned || open
  /** The most important one. They are in that order. */
  const stateOf = (id: number) => {
    const state = props.agents.find((agent) => agent.project_id === id)?.state
    if (props.needy.includes(id)) return 'waiting'
    if (state && state !== 'idle') return state
    return props.news.includes(id) ? 'idle' : undefined
  }
  const current = (id: Place) =>
    id === props.selected ? ({ 'aria-current': 'page', 'data-current': '' } as const) : {}
  return (
    <nav
      className={`sidebar ${wide ? '' : 'rail'} ${open && !props.pinned ? 'above' : ''}`}
      aria-label={t.projects}
      onPointerEnter={() => later(true)}
      onPointerLeave={() => later(false)}
      onFocus={focus}
      onBlur={blur}
    >
      <h1>
        <svg viewBox="0 0 512 512" width="24" height="24" aria-hidden="true">
          <rect x="24" y="24" width="464" height="464" rx="104" style={{ fill: 'var(--icon-bg)' }} />
          <path
            d="M128 164h256M256 164v196"
            strokeWidth="44"
            strokeLinecap="round"
            style={{ stroke: 'var(--icon-stroke)' }}
          />
          <circle cx="160" cy="300" r="30" style={{ fill: 'var(--icon-dot)' }} />
          <circle cx="352" cy="300" r="30" style={{ fill: 'var(--icon-dot)' }} />
        </svg>
        <span className="name">Tandra</span>
        <button
          className="ghost"
          aria-label={toggle}
          title={toggle}
          aria-pressed={props.pinned}
          onClick={() => props.onPin(!props.pinned)}
        >
          <Icon name="pin" />
        </button>
      </h1>
      <div className="places slide" ref={slider}>
        <button className="place" title={t.overview} onClick={() => props.onSelect(null)} {...current(null)}>
          <span className="place-icon">
            <Icon name="overview" />
          </span>
          <span className="name">{t.overview}</span>
          {props.waiting > 0 && (
            <span className="badge" key={props.waiting} title={t.waitingForYou}>
              {props.waiting}
            </span>
          )}
        </button>
        <button
          className="place"
          title={t.report}
          onClick={() => props.onSelect('report')}
          {...current('report')}
        >
          <span className="place-icon">
            <Icon name="receipt" />
          </span>
          <span className="name">{t.report}</span>
        </button>
        <button
          className="place"
          title={t.schedules}
          onClick={() => props.onSelect('schedules')}
          {...current('schedules')}
        >
          <span className="place-icon">
            <Icon name="clock" />
          </span>
          <span className="name">{t.schedules}</span>
        </button>
        <button
          className="place"
          title={t.generalChatsHint}
          onClick={props.onGeneral}
          {...(props.general && current(props.general.id))}
        >
          <span className="place-icon">
            <Icon name="chat" />
          </span>
          <span className="name">{t.generalChats}</span>
          {props.general && stateOf(props.general.id) && <AgentState state={stateOf(props.general.id)!} />}
        </button>
        <button className="place" title={t.notifications} {...OPENS_NOTICES} onClick={props.onNotices}>
          <span className="place-icon">
            <Icon name="bell" />
          </span>
          <span className="name">{t.notifications}</span>
          {props.unseen > 0 && (
            <span className="badge" key={props.unseen}>
              {props.unseen}
            </span>
          )}
        </button>
        <button className="place" title={`${t.quickOpen} (${QUICK_KEYS})`} aria-keyshortcuts="Control+K Meta+K" onClick={props.onQuickOpen}>
          <span className="place-icon">
            <Icon name="search" />
          </span>
          <span className="name">{t.quickOpen}</span>
        </button>
        <h2>{t.projects}</h2>
        <ul>
          {props.projects.map((p) => (
            <li key={p.id} onContextMenu={(e) => openMenu(e, projectItems(p))}>
              <button
                className={p.exists ? 'place' : 'place missing'}
                title={`${p.name}\n${p.path}`}
                onClick={() => props.onSelect(p.id)}
                {...current(p.id)}
              >
                <Avatar name={p.name} number={marked.get(p.id)?.number} />
                <span className="name">
                  {p.name}
                  {marked.has(p.id) && <> <small className="where">{marked.get(p.id)!.where}</small></>}
                  {!p.exists && <> <small>{t.missingFolder}</small></>}
                </span>
                {stateOf(p.id) && <AgentState state={stateOf(p.id)!} />}
                {!!props.live[p.id] && !stateOf(p.id) && (
                  <span className="live" title={t.live(props.live[p.id]!)}>
                    {props.live[p.id]}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="sidebar-end">
        {props.update !== null && (
          <button
            className="place update"
            title={`${t.updateRestart}\n${t.updateRestartHint(props.update)}`}
            onClick={props.onUpdate}
          >
            <span className="place-icon">
              <Icon name="refresh" />
            </span>
            <span className="name">{t.updateRestart}</span>
          </button>
        )}
        <button
          className="place add"
          title={t.addProject}
          aria-haspopup="menu"
          onClick={(e) =>
            openMenu(e, [
              { label: t.addExisting, icon: 'folder', run: props.onAddExisting },
              { label: t.createNew, icon: 'plus', run: props.onCreate },
            ])
          }
        >
          <span className="place-icon">
            <Icon name="plus" />
          </span>
          <span className="name">{t.addProject}</span>
        </button>
        <button className="place" title={t.settings} onClick={props.onSettings}>
          <span className="place-icon">
            <Icon name="settings" />
          </span>
          <span className="name">{t.settings}</span>
        </button>
      </div>
    </nav>
  )
}
