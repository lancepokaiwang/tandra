import type { Subscription, Task } from '../api'
import { describeError, timeAgo, useTexts } from '../i18n'
import { Icon } from './Icon'

/** What needs the user comes first, and what is finished comes last. */
const ORDER: Task['status'][] = ['waiting', 'in_progress', 'todo', 'done']

export function Tasks(props: {
  tasks: { value?: Task[]; error?: unknown }
  selected: number | undefined
  onOpen: (id: number) => void
}) {
  const t = useTexts()
  const { value, error } = props.tasks
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  if (value?.length === 0) return <p className="hint">{t.noTasks}</p>
  return ORDER.map((status) => {
    const group = value?.filter((task) => task.status === status) ?? []
    if (group.length === 0) return null
    return (
      <section key={status} className={`task-group ${status}`} aria-label={t.statuses[status]}>
        <h4>{t.statuses[status]}</h4>
        <ul>
          {group.map((task) => (
            <li key={task.id}>
              <button
                className="row"
                title={task.title}
                aria-current={task.id === props.selected ? 'true' : undefined}
                onClick={() => props.onOpen(task.id)}
              >
                <span className="dot" />
                <span className="name">{task.title}</span>
                <small>{task.assignee && t.agents[task.assignee]}</small>
              </button>
            </li>
          ))}
        </ul>
      </section>
    )
  })
}

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

export function TaskView(props: {
  task: Task
  /** Without the folder of the project, no agent can start. */
  missing: boolean
  onHandOver: (task: Task, to: Subscription) => void
}) {
  const { task } = props
  const t = useTexts()
  const handoff = task.latest_handoff
  return (
    <article className={`task-view ${task.status}`} tabIndex={0}>
      <h3>{task.title}</h3>
      <p className="facts">
        <span className="kind">{t.statuses[task.status]}</span>
        <span>{task.assignee ? t.agents[task.assignee] : t.unassigned}</span>
        <span>
          {t.updated} {timeAgo(task.updated_at, t)}
        </span>
      </p>
      {task.status !== 'done' && (
        <div className="hand-over" role="group" aria-label={t.handOverTo} title={t.handOverHint}>
          <span>{t.handOverTo}</span>
          {TOOLS.map((tool) => (
            <button key={tool} disabled={props.missing} onClick={() => props.onHandOver(task, tool)}>
              <Icon name={tool} size={14} />
              {t.programs[tool]}
            </button>
          ))}
        </div>
      )}
      {task.description && <p className="prose">{task.description}</p>}
      {handoff && (
        <section aria-label={t.latestHandoff}>
          <h4>
            <Icon name="arrow" size={14} />
            {t.handedOver(t.agents[handoff.from], handoff.to && t.agents[handoff.to])}
            <small>{timeAgo(handoff.at, t)}</small>
          </h4>
          <dl>
            <dt>{t.finishedPart}</dt>
            <dd className="prose">{handoff.done}</dd>
            <dt>{t.nextStep}</dt>
            <dd className="prose">{handoff.next}</dd>
          </dl>
        </section>
      )}
    </article>
  )
}
