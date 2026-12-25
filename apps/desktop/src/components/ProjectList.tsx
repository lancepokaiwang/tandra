import type { Project } from '../api'
import { useSlider } from '../hooks'
import { useTexts } from '../i18n'
import { Avatar, Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'

export function ProjectList(props: {
  projects: Project[]
  selected: number | null
  waiting: number
  /** How many programs run in the terminals of each project. */
  live: Record<number, number>
  onSelect: (id: number | null) => void
  onAdd: () => void
  onSettings: () => void
}) {
  const t = useTexts()
  const slider = useSlider<HTMLDivElement>()
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const current = (id: number | null) =>
    id === props.selected ? ({ 'aria-current': 'page', 'data-current': '' } as const) : {}
  return (
    <nav className="sidebar" aria-label={t.projects}>
      <h1>
        <svg viewBox="0 0 512 512" width="24" height="24" aria-hidden="true">
          <rect x="24" y="24" width="464" height="464" rx="104" fill="#1f5145" />
          <path d="M128 164h256M256 164v196" stroke="#f2ede1" strokeWidth="44" strokeLinecap="round" />
          <circle cx="160" cy="300" r="30" fill="#e8a33d" />
          <circle cx="352" cy="300" r="30" fill="#e8a33d" />
        </svg>
        Tandra
      </h1>
      <div className="places slide" ref={slider}>
        <button className="place" onClick={() => props.onSelect(null)} {...current(null)}>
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
        <h2>{t.projects}</h2>
        <ul>
          {props.projects.map((p) => (
            <li key={p.id} onContextMenu={(e) => openMenu(e, pathItems(p))}>
              <button
                className="place"
                title={p.path}
                disabled={!p.exists}
                onClick={() => props.onSelect(p.id)}
                {...current(p.id)}
              >
                <Avatar name={p.name} />
                <span className="name">
                  {p.name}
                  {!p.exists && <small>{t.missingFolder}</small>}
                </span>
                {!!props.live[p.id] && (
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
        <button className="add" onClick={props.onAdd}>
          <Icon name="plus" />
          {t.addProject}
        </button>
        <button className="place" onClick={props.onSettings}>
          <span className="place-icon">
            <Icon name="settings" />
          </span>
          <span className="name">{t.settings}</span>
        </button>
      </div>
    </nav>
  )
}
