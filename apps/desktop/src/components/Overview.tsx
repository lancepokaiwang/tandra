import { type Project, readChanges, type Task } from '../api'
import { useLoaded } from '../hooks'
import { describeError, timeAgo, useTexts } from '../i18n'
import { Avatar, Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'

export function Overview(props: {
  projects: Project[]
  tasks: { value?: Task[]; error?: unknown }
  live: Record<number, number>
  refresh: number
  onSelect: (id: number) => void
}) {
  const t = useTexts()
  const tasks = props.tasks.value ?? []
  const lane = (status: Task['status']) => tasks.filter((task) => task.status === status)
  const lanes = [
    { status: 'waiting', title: t.waitingForYou, empty: t.nothingWaiting },
    { status: 'in_progress', title: t.inProgress, empty: t.nothingRunning },
    { status: 'todo', title: t.todo, empty: t.nothingTodo },
  ] as const
  return (
    <section className="overview">
      <header>
        <h2>{t.overview}</h2>
        {props.tasks.value && <p>{t.summary(props.projects.length, lane('waiting').length)}</p>}
      </header>
      {props.tasks.error !== undefined && (
        <p role="alert" className="error">
          {describeError(props.tasks.error, t)}
        </p>
      )}
      <div className="lanes">
        {lanes.map(({ status, title, empty }) => (
          <section key={status} className={`lane ${status}`} aria-label={title}>
            <h3>
              {title}
              <span className="count">{lane(status).length}</span>
            </h3>
            <ul>
              {lane(status).map((task) => (
                <li key={task.id}>
                  <TaskCard
                    task={task}
                    project={props.projects.find((p) => p.id === task.project_id)}
                    onSelect={props.onSelect}
                  />
                </li>
              ))}
            </ul>
            {props.tasks.value && lane(status).length === 0 && <p className="empty">{empty}</p>}
          </section>
        ))}
      </div>
      <section aria-label={t.projects}>
        <h3>{t.projects}</h3>
        <ul className="cards">
          {props.projects.map((p) => (
            <li key={p.id}>
              <ProjectCard
                project={p}
                live={props.live[p.id] ?? 0}
                refresh={props.refresh}
                onSelect={props.onSelect}
              />
            </li>
          ))}
        </ul>
      </section>
    </section>
  )
}

function TaskCard(props: {
  task: Task
  project: Project | undefined
  onSelect: (id: number) => void
}) {
  const t = useTexts()
  const { task, project } = props
  const handoff = task.latest_handoff
  return (
    <button
      className="task"
      disabled={!project?.exists}
      onClick={() => props.onSelect(task.project_id)}
    >
      <strong>{task.title}</strong>
      {handoff?.next && (
        <span className="next">
          <b>{t.nextStep}</b> {handoff.next}
        </span>
      )}
      <span className="facts">
        <span>{project?.name}</span>
        <span className="agents">
          {handoff?.to && (
            <>
              {t.agents[handoff.from]} <Icon name="arrow" size={12} />{' '}
            </>
          )}
          {task.assignee ? t.agents[task.assignee] : t.unassigned}
        </span>
        <time dateTime={task.updated_at}>{timeAgo(task.updated_at, t)}</time>
      </span>
    </button>
  )
}

function ProjectCard(props: {
  project: Project
  live: number
  refresh: number
  onSelect: (id: number) => void
}) {
  const t = useTexts()
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const { project } = props
  // A missing folder has no git state, and asking would only give an error.
  const git = useLoaded(`${project.id} ${project.exists}`, props.refresh, async () =>
    project.exists ? readChanges(project.id) : null,
  ).value
  return (
    <button
      className="card"
      disabled={!project.exists}
      onClick={() => props.onSelect(project.id)}
      onContextMenu={(e) => openMenu(e, pathItems(project))}
    >
      <Avatar name={project.name} />
      <strong>{project.name}</strong>
      <span className="path" title={project.path}>
        {project.path}
      </span>
      <span className="facts">
        {!project.exists && <span className="warn">{t.missingFolder}</span>}
        {project.exists && git === null && <span>{t.notGit}</span>}
        {git && (
          <>
            <span className="branch">
              <Icon name="branch" size={13} />
              {git.branch ?? t.noBranch}
            </span>
            <span className={git.changes.length ? 'warn' : ''}>
              {git.changes.length ? t.changeCount(git.changes.length) : t.clean}
            </span>
          </>
        )}
        {props.live > 0 && <span className="live">{t.live(props.live)}</span>}
      </span>
    </button>
  )
}
