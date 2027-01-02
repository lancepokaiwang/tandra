import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import type { Now } from '../agents'
import type { Project } from '../api'
import { useSlider } from '../hooks'
import { type Texts, useTexts } from '../i18n'
import { marks } from '../names'
import type { Quiet } from '../quiet'
import {
  change,
  dissolve,
  type Entry,
  type Folder,
  intoNew,
  keyOf,
  move,
  moveShown,
  type PlaceId,
  type PlaceSetting,
  type Spot,
  step,
  takeOut,
} from '../sidebar'
import { AgentState } from './Agents'
import { FolderDialog } from './Dialogs'
import { Icon, type IconName } from './Icon'
import { type MenuItem, useMenu } from './Menu'
import { OPENS_NOTICES } from './Notices'
import { ProjectAvatar } from './ProjectIcons'
import { useProjectActions } from './ProjectActions'
import { QUICK_KEYS } from '../shortcuts'
import { quietEnd, quietText } from './QuietChoice'
import { type Usage, UsageRings } from './Usage'
import { useDrag } from './useDrag'

/** A project, the overview (`null`), or the statistics and the bill. */
export type Place = number | null | 'report' | 'schedules' | 'help'

/** Long enough that the way past it does not open it, or the way out of it close it. */
const OPEN_MS = 90
const CLOSE_MS = 180

export const placeNames = (t: Texts): Record<PlaceId, string> => ({
  overview: t.overview,
  report: t.report,
  schedules: t.schedules,
  chats: t.generalChats,
  notices: t.notifications,
  search: t.quickOpen,
})

const WEIGHT = { waiting: 3, busy: 2, idle: 1 }

export function ProjectList(props: {
  projects: Project[]
  /** All of them, each once. */
  tree: Entry[]
  onTree: (change: (tree: Entry[]) => Entry[]) => void
  places: PlaceSetting[]
  onPlaces: (places: PlaceSetting[]) => void
  /** `null` if the user does not want to see it. */
  usage: Usage | null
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
  /** Until when it is quiet. */
  quiet: Quiet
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
  /** The most important one. They are in that order. */
  const stateOf = (id: number) => {
    const state = props.agents.find((agent) => agent.project_id === id)?.state
    if (props.needy.includes(id)) return 'waiting'
    if (state && state !== 'idle') return state
    return props.news.includes(id) ? 'idle' : undefined
  }
  const names = placeNames(t)
  const { places, tree, onTree } = props
  const shown = places.filter((place) => !place.hidden)
  const drag = useDrag((key, spot) => {
    const place = shown.find(({ id }) => `place ${id}` === key)
    if (place) props.onPlaces(moveShown(places, place.id, spot))
    else onTree((tree) => move(tree, key, spot))
  })
  // It must not fold away under what is dragged.
  const wide = props.pinned || open || drag.dragging
  /** What is asked for: a new folder, with a project if there is one, or another name. */
  const [asked, setAsked] = useState<{ project?: number } | { folder: Folder }>()
  const hide = (id: PlaceId, hidden: boolean) => props.onPlaces(places.map((place) => (place.id === id ? { id, hidden } : place)))
  const hiddenItems = places
    .filter((place) => place.hidden)
    .map(({ id }): MenuItem => ({ label: t.showPlace(names[id]), icon: 'plus', run: () => hide(id, false) }))
  const placeItems = (id: PlaceId): MenuItem[] => {
    const at = shown.findIndex((place) => place.id === id)
    const to = (next: PlaceSetting | undefined, where: Spot['where']) => ({
      disabled: !next,
      run: () => next && props.onPlaces(moveShown(places, id, { key: `place ${next.id}`, where })),
    })
    return [
      { label: t.moveUp, icon: 'up', ...to(shown[at - 1], 'before') },
      { label: t.moveDown, icon: 'down', ...to(shown[at + 1], 'after') },
      { label: t.hidePlace, icon: 'close', run: () => hide(id, true) },
      ...hiddenItems,
    ]
  }
  const stepItems = (key: string): MenuItem[] =>
    ([-1, 1] as const).map((by) => ({
      label: by < 0 ? t.moveUp : t.moveDown,
      icon: by < 0 ? 'up' : 'down',
      disabled: !step(tree, key, by),
      run: () => onTree((tree) => step(tree, key, by) ?? tree),
    }))
  const folders = tree.filter((entry) => typeof entry !== 'number')
  const orderItems = (project: Project, inside: Folder | undefined): MenuItem[] => [
    ...stepItems(keyOf(project.id)),
    ...folders
      .filter((folder) => folder !== inside)
      .map((folder): MenuItem => ({
        label: t.moveTo(folder.name),
        icon: 'folder',
        run: () => onTree((tree) => move(tree, keyOf(project.id), { key: keyOf(folder), where: 'into' })),
      })),
    ...(inside ? [{ label: t.moveOut, icon: 'back' as const, run: () => onTree((tree) => takeOut(tree, project.id)) }] : []),
    { label: t.moveToNew, icon: 'plus', run: () => setAsked({ project: project.id }) },
  ]
  const folderItems = (folder: Folder): MenuItem[] => [
    { label: t.rename, icon: 'edit', run: () => setAsked({ folder }) },
    ...stepItems(keyOf(folder)),
    { label: t.dissolve, icon: 'clear', run: () => onTree((tree) => dissolve(tree, folder.id)) },
  ]
  /** What must not be missed while a folder is closed. */
  const worstOf = ({ projects }: Folder) =>
    projects.map(stateOf).reduce((worst, state) => ((state ? WEIGHT[state] : 0) > (worst ? WEIGHT[worst] : 0) ? state : worst), undefined)
  const current = (id: Place) =>
    id === props.selected ? ({ 'aria-current': 'page', 'data-current': '' } as const) : {}
  const badge = (count: number, title?: string) =>
    count > 0 && (
      <span className="badge" key={count} title={title}>
        {count}
      </span>
    )
  type PlaceButton = { icon: IconName; title?: string; end?: ReactNode; onClick: () => void; 'aria-keyshortcuts'?: string }
  const generalState = props.general && stateOf(props.general.id)
  const placeOf: Record<PlaceId, PlaceButton> = {
    overview: { icon: 'overview', onClick: () => props.onSelect(null), ...current(null), end: badge(props.waiting, t.waitingForYou) },
    report: { icon: 'receipt', onClick: () => props.onSelect('report'), ...current('report') },
    schedules: { icon: 'clock', onClick: () => props.onSelect('schedules'), ...current('schedules') },
    chats: {
      icon: 'chat',
      title: t.generalChatsHint,
      onClick: props.onGeneral,
      ...(props.general && current(props.general.id)),
      end: generalState && <AgentState state={generalState} />,
    },
    notices: {
      icon: props.quiet === null ? 'bell' : 'moon',
      ...(props.quiet !== null && { title: quietText(props.quiet, t) }),
      ...OPENS_NOTICES,
      onClick: props.onNotices,
      end: (
        <>
          {typeof props.quiet === 'number' && <small className="until">{quietEnd(props.quiet, t)}</small>}
          {badge(props.unseen)}
        </>
      ),
    },
    search: {
      icon: 'search',
      title: `${t.quickOpen} (${QUICK_KEYS})`,
      'aria-keyshortcuts': 'Control+K Meta+K',
      onClick: props.onQuickOpen,
    },
  }
  const row = (id: number, inside?: Folder) => {
    const p = props.projects.find((project) => project.id === id)
    if (!p) return null
    const state = stateOf(id)
    return (
      <div
        {...drag.item(keyOf(id))}
        data-in={inside?.id}
        onContextMenu={(e) => openMenu(e, [...projectItems(p), ...orderItems(p, inside)])}
      >
        <button
          className={p.exists ? 'place' : 'place missing'}
          title={`${p.name}\n${p.path}`}
          onClick={() => props.onSelect(id)}
          {...current(id)}
        >
          <ProjectAvatar project={p} number={marked.get(id)?.number} />
          <span className="name">
            {p.name}
            {marked.has(id) && <> <small className="where">{marked.get(id)!.where}</small></>}
            {!p.exists && <> <small>{t.missingFolder}</small></>}
          </span>
          {state && <AgentState state={state} />}
          {!!props.live[id] && !state && (
            <span className="live" title={t.live(props.live[id]!)}>
              {props.live[id]}
            </span>
          )}
        </button>
      </div>
    )
  }
  return (
    <nav
      className={`sidebar ${wide ? '' : 'rail'} ${wide && !props.pinned ? 'above' : ''}`}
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
      <div
        className={drag.dragging ? 'places slide dragging' : 'places slide'}
        ref={slider}
        onContextMenu={(e) => openMenu(e, [{ label: t.newFolder, icon: 'folder', run: () => setAsked({}) }, ...hiddenItems])}
      >
        {shown.map(({ id }) => {
          const { icon, title = names[id], end, ...button } = placeOf[id]
          return (
            <div key={id} {...drag.item(`place ${id}`)} onContextMenu={(e) => openMenu(e, placeItems(id))}>
              <button className={id === 'notices' && props.quiet !== null ? 'place is-quiet' : 'place'} title={title} {...button}>
                <span className="place-icon">
                  <Icon name={icon} />
                </span>
                <span className="name">{names[id]}</span>
                {end}
              </button>
            </div>
          )
        })}
        <h2>{t.projects}</h2>
        <ul className="projects">
          {tree.map((entry) => {
            if (typeof entry === 'number') return <li key={keyOf(entry)}>{row(entry)}</li>
            const state = entry.open ? undefined : worstOf(entry)
            return (
              <li key={keyOf(entry)}>
                <div
                  {...drag.item(keyOf(entry))}
                  data-open={entry.open ? '' : undefined}
                  onContextMenu={(e) => openMenu(e, folderItems(entry))}
                >
                  <button
                    className="place folder"
                    title={entry.name}
                    aria-expanded={entry.open}
                    onClick={() => onTree((tree) => change(tree, entry.id, { open: !entry.open }))}
                  >
                    <span className="place-icon">
                      <Icon name="folder" />
                    </span>
                    <span className="name">{entry.name}</span>
                    {state && <AgentState state={state} />}
                    <span className="arrow">
                      <Icon name="chevron" size={12} />
                    </span>
                  </button>
                </div>
                {entry.open && entry.projects.length > 0 && (
                  <ul className="inside" aria-label={entry.name}>
                    {entry.projects.map((id) => (
                      <li key={id}>{row(id, entry)}</li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
        <div className="below" {...drag.end} />
      </div>
      <div className="sidebar-end">
        {props.usage && <UsageRings usage={props.usage} onOpen={() => props.onSelect(null)} />}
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
              { label: t.newFolder, icon: 'folder', run: () => setAsked({}) },
            ])
          }
        >
          <span className="place-icon">
            <Icon name="plus" />
          </span>
          <span className="name">{t.addProject}</span>
        </button>
        <button
          className="place help"
          title={`${t.help} (F1)`}
          aria-keyshortcuts="F1"
          onClick={() => props.onSelect('help')}
          {...current('help')}
        >
          <span className="place-icon">
            <Icon name="help" />
          </span>
          <span className="name">{t.help}</span>
        </button>
        <button className="place" title={t.settings} onClick={props.onSettings}>
          <span className="place-icon">
            <Icon name="settings" />
          </span>
          <span className="name">{t.settings}</span>
        </button>
      </div>
      {asked && (
        <FolderDialog
          title={'folder' in asked ? t.renameFolder : t.newFolderTitle}
          name={'folder' in asked ? asked.folder.name : undefined}
          act={t.save}
          onName={(name) =>
            onTree((tree) => ('folder' in asked ? change(tree, asked.folder.id, { name }) : intoNew(tree, name, asked.project)))
          }
          onClose={() => setAsked(undefined)}
        />
      )}
    </nav>
  )
}
