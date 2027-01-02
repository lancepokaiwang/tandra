import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { Now } from '../agents'
import type { Project, Subscription, Task } from '../api'
import { type Texts, timeAgo, useTexts } from '../i18n'
import type { News, Notice } from '../notices'
import type { Quiet } from '../quiet'
import { needOf } from '../tasks'
import { AgentRow, keyOfAgent, useTitles } from './Agents'
import { Empty } from './Empty'
import { Icon, type IconName } from './Icon'
import { QuietChoice, quietText } from './QuietChoice'

/** Buttons with this open and close the center themselves. */
export const OPENS_NOTICES = { 'data-notices': '', 'aria-haspopup': 'dialog' } as const

/** Each kind looks and sounds like one of three. */
export const LOOKS = { waiting: 'waiting', allow: 'waiting', answer: 'waiting', done: 'done', failed: 'failed', look: 'failed', schedule: 'failed', returned: 'failed' } as const

export const noticeText = ({ kind, tool }: { kind: News['kind']; tool?: Subscription }, t: Texts) => {
  if (kind === 'schedule') return t.scheduleMissed
  if (kind === 'returned') return t.workReturned
  return kind === 'waiting' || kind === 'done' || kind === 'failed' ? t.noticeKinds[kind](tool ? t.programs[tool] : '') : t.taskNews[kind]
}

/** One line of the center, whatever it is about. */
function Row(props: {
  icon: IconName
  look: string
  text: string
  about: (string | null | undefined)[]
  /** What the agent asks, in one line. */
  said?: string
  /** In milliseconds since 1970, or as text. */
  at: number | string | null
  disabled?: boolean
  onClick: () => void
}) {
  const t = useTexts()
  return (
    <button className={props.look} disabled={props.disabled} onClick={props.onClick}>
      <Icon name={props.icon} size={14} />
      <span>
        <strong>{props.text}</strong>
        <small>{props.about.filter(Boolean).join(' · ')}</small>
        {props.said && <q title={props.said}>{props.said}</q>}
      </span>
      {props.at !== null && <time dateTime={typeof props.at === 'string' ? props.at : new Date(props.at).toISOString()}>{timeAgo(props.at, t)}</time>}
    </button>
  )
}

/** A line that shows more below it. */
function Fold(props: { open: boolean; label: ReactNode; onTurn: () => void }) {
  return (
    <button className="row folder" aria-expanded={props.open} onClick={props.onTurn}>
      <span className="arrow">
        <Icon name="chevron" size={12} />
      </span>
      {props.label}
    </button>
  )
}

/** What waits for the user, what the agents do now, and what has happened. It lies above the page and moves nothing. */
export function Notices(props: {
  agents: Now[]
  /** Those that need the user, unless one of the agents already says so. */
  tasks: Task[]
  /** What the window calls an agent, if it knows more than the records of the tools. */
  nameOf: (agent: Now) => string | undefined
  /** What a chat of this window asks. It is only shown and never kept, because it can be private. */
  saidOf: (agent: Now) => string | undefined
  /** Whether the agents at work are shown from the start. */
  unfolded: boolean
  projects: Project[]
  refresh: number
  notices: Notice[]
  /** Until when it is quiet. */
  quiet: Quiet
  onQuiet: (quiet: Quiet) => void
  onAgent: (agent: Now) => void
  onNotice: (notice: News) => void
  onTask: (project: number, task: number) => void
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
    const press = (e: globalThis.KeyboardEvent) => {
      // What lies above has the keys.
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open], [role=menu]')) return
      if (e.key === 'Escape') return close.current()
      if (e.key !== 'Tab') return
      const all = [...element.current!.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, a[href]')]
      const now = all.indexOf(document.activeElement as HTMLElement)
      const inside = element.current!.contains(document.activeElement)
      if (inside && (e.shiftKey ? now > 0 : now < all.length - 1)) return
      e.preventDefault()
      all.at(e.shiftKey ? -1 : 0)?.focus()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', press)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', press)
      if (document.activeElement === document.body && back instanceof HTMLElement) back.focus()
    }
  }, [])
  const [choosing, setChoosing] = useState(false)
  const bell = useRef<HTMLButtonElement>(null)
  const [running, setRunning] = useState(props.unfolded)
  /** The projects whose finished dispatches are shown. */
  const [listed, setListed] = useState<number[]>([])
  const waiting = props.agents.filter((agent) => agent.state === 'waiting')
  const busy = props.agents.filter((agent) => agent.state === 'busy')
  const titleFor = useTitles([...waiting, ...busy], props.projects, props.refresh)
  const nameOf = (agent: Now) => props.nameOf(agent) || titleFor(agent)
  const projectOf = (id: number) => props.projects.find((one) => one.id === id)
  const needs = waiting.length + props.tasks.length
  // What a task needs is at the top for as long as it does.
  const recent = props.notices.filter(({ kind }) => kind !== 'answer' && kind !== 'look')
  return (
    <div
      ref={element}
      className="notices"
      role="dialog"
      aria-modal="true"
      aria-label={t.notifications}
      tabIndex={-1}
    >
      <header>
        <h2>{t.notifications}</h2>
        <button
          ref={bell}
          className={props.quiet === null ? 'ghost quiet-button' : 'ghost quiet-button is-quiet'}
          aria-expanded={choosing}
          onClick={() => setChoosing(!choosing)}
        >
          <Icon name="moon" size={14} />
          {props.quiet === null ? t.quiet : quietText(props.quiet, t)}
        </button>
        <button className="ghost" aria-label={t.close} onClick={props.onClose}>
          <Icon name="close" />
        </button>
      </header>
      {choosing && (
        <QuietChoice
          quiet={props.quiet}
          onChange={(quiet) => {
            props.onQuiet(quiet)
            setChoosing(false)
            // The button that was used is gone.
            bell.current?.focus()
          }}
        />
      )}
      {needs > 0 && (
        <section aria-label={t.waitingForYou}>
          <h3>
            {t.waitingForYou}
            <span className="count needs">{needs}</span>
          </h3>
          <ul className="notice-list">
            {waiting.map((agent, i) => {
              const project = projectOf(agent.project_id)
              return (
                <li key={keyOfAgent(agent, i)}>
                  <Row
                    icon={agent.tool}
                    look="waiting"
                    text={noticeText({ kind: 'waiting', tool: agent.tool }, t)}
                    about={[nameOf(agent), project?.name]}
                    said={props.saidOf(agent)}
                    at={agent.since}
                    disabled={!project?.exists}
                    onClick={() => props.onAgent(agent)}
                  />
                </li>
              )
            })}
            {props.tasks.map((task) => {
              const project = projectOf(task.project_id)
              const need = needOf(task)!
              return (
                <li key={`task ${task.id}`}>
                  <Row
                    icon="task"
                    look={LOOKS[need]}
                    text={noticeText({ kind: need }, t)}
                    about={[`#${task.id} ${task.title}`, project?.name]}
                    at={task.updated_at}
                    disabled={!project?.exists}
                    onClick={() => props.onTask(task.project_id, task.id)}
                  />
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {busy.length > 0 && (
        <section className="agents-now" aria-label={t.agentStates.busy}>
          <h3>
            <Fold
              open={running}
              label={
                <>
                  {t.agentStates.busy}
                  <span className="count">{busy.length}</span>
                </>
              }
              onTurn={() => setRunning(!running)}
            />
          </h3>
          {running && (
            <ul>
              {busy.map((agent, i) => (
                <li key={keyOfAgent(agent, i)}>
                  <AgentRow agent={agent} project={projectOf(agent.project_id)} title={nameOf(agent)} onOpen={props.onAgent} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {recent.length > 0 && (
        <section aria-label={t.notices}>
          <h3>
            {t.notices}
            <button className="link" onClick={props.onClear}>
              {t.clearNotices}
            </button>
          </h3>
          <ul className="notice-list">
            {recent.map((notice) => {
              const project = projectOf(notice.project_id)
              const { id, kind, runs = [], ...about } = notice
              if (kind === 'dispatched') {
                const open = listed.includes(notice.project_id)
                return (
                  <li key={`dispatched ${notice.project_id}`} className="dispatched">
                    <Fold
                      open={open}
                      label={
                        <>
                          <span className="name">{[t.dispatchesDone(runs.length), project?.name].filter(Boolean).join(' · ')}</span>
                          <time dateTime={notice.at}>{timeAgo(notice.at, t)}</time>
                        </>
                      }
                      onTurn={() => setListed((all) => (open ? all.filter((one) => one !== notice.project_id) : [...all, notice.project_id]))}
                    />
                    {open && (
                      <ul className="notice-list">
                        {runs.map((run) => (
                          <li key={run.task}>
                            <Row
                              icon="check"
                              look="done"
                              text={`#${run.task} ${run.title}`}
                              about={[t.dispatchesOver[run.kind]]}
                              at={run.at}
                              disabled={!project?.exists}
                              onClick={() => props.onTask(notice.project_id, run.task)}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )
              }
              return (
                <li key={id}>
                  <Row
                    icon={notice.tool ?? (kind === 'schedule' ? 'clock' : 'task')}
                    look={`${LOOKS[kind]} ${notice.read ? '' : 'new'}`}
                    text={noticeText({ kind, tool: notice.tool }, t)}
                    about={[notice.title, project?.name]}
                    at={notice.at}
                    disabled={!project?.exists && kind !== 'schedule'}
                    onClick={() => props.onNotice({ ...about, kind })}
                  />
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {needs + busy.length + recent.length === 0 && <Empty icon="bell" text={t.noNotices} />}
    </div>
  )
}
