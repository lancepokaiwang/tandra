import type { Now } from '../agents'
import { type Activity, type Project, readChanges, type Task } from '../api'
import { useLoaded } from '../hooks'
import { describeError, timeAgo, type Texts, useTexts } from '../i18n'
import { DEFAULT_WIDGETS, useSettings, type Widget } from '../settings'
import { isPaused, needOf } from '../tasks'
import { AgentRow, keyOfAgent, useTitles } from './Agents'
import { Empty } from './Empty'
import { Icon, type IconName } from './Icon'
import { useMenu } from './Menu'
import { OPENS_NOTICES } from './Notices'
import { ProjectAvatar } from './ProjectIcons'
import { useProjectActions } from './ProjectActions'
import { type AllPulls, PullsPanel } from './Pulls'
import { useTaskActions } from './TaskActions'
import { type Usage, UsagePanel } from './Usage'
import { Widgets } from './Widgets'

export function Overview(props: {
  projects: Project[]
  tasks: { value?: Task[]; error?: unknown }
  live: Record<number, number>
  refresh: number
  agents: Now[]
  /** The chats that wait for the user and are not in the tasks. */
  asking: Now[]
  /** All projects, also the one for chats without a project. */
  places: Project[]
  onAgent: (agent: Now) => void
  /** Shows what the agents do. */
  onNotices: () => void
  activity: Activity[] | undefined
  usage: Usage
  pulls: AllPulls
  onSelect: (id: number) => void
  onTask: (project: number, task: number) => void
  onWidgets: (widgets: Widget[]) => void
}) {
  const t = useTexts()
  const { widgets } = useSettings()
  const tasks = props.tasks.value ?? []
  const titleFor = useTitles(props.asking, props.places, props.refresh)
  const lane = (status: 'waiting' | 'in_progress' | 'todo', title: string, empty: string) => {
    // What needs the user is shown there, whatever the task is called.
    const mine = tasks.filter((task) => (needOf(task) ? 'waiting' : task.status) === status)
    const asking = status === 'waiting' ? props.asking : []
    const count = mine.length + asking.length
    return {
      title,
      empty: !!props.tasks.value && count === 0,
      view: (
        <section className={`lane ${status}`} aria-label={title}>
          <h3>
            {title}
            <span className="count">{count}</span>
          </h3>
          <ul>
            {asking.map((agent, i) => (
              <li key={keyOfAgent(agent, i)} className="agents-now">
                <AgentRow
                  agent={agent}
                  project={props.places.find((p) => p.id === agent.project_id)}
                  title={titleFor(agent)}
                  onOpen={props.onAgent}
                />
              </li>
            ))}
            {mine.map((task) => (
              <li key={task.id}>
                <TaskCard
                  task={task}
                  project={props.projects.find((p) => p.id === task.project_id)}
                  onTask={props.onTask}
                />
              </li>
            ))}
          </ul>
          {props.tasks.value && count === 0 && <p className="empty">{empty}</p>}
        </section>
      ),
    }
  }
  const actions = useTaskActions()
  const states = (['waiting', 'busy'] as const).flatMap((state) => {
    const count = props.agents.filter((agent) => agent.state === state).length
    return count > 0 ? [{ state, count }] : []
  })
  return (
    <section className="overview">
      <header>
        <div>
          <h2>{t.overview}</h2>
          {props.tasks.value && (
            <p>{t.summary(props.projects.length, tasks.filter((task) => needOf(task)).length + props.asking.length)}</p>
          )}
        </div>
        {states.length > 0 && (
          <button className="agents-chip" aria-label={t.agentsNow} {...OPENS_NOTICES} onClick={props.onNotices}>
            {states.map(({ state, count }) => (
              <span key={state} className={`agent-state ${state}`}>
                {t.agentsSummary(count, t.agentStates[state])}
              </span>
            ))}
          </button>
        )}
        <button onClick={() => actions.add()}>
          <Icon name="plus" size={14} />
          {t.newTask}
        </button>
        {JSON.stringify(widgets) !== JSON.stringify(DEFAULT_WIDGETS) && (
          <button onClick={() => props.onWidgets(DEFAULT_WIDGETS)}>
            <Icon name="refresh" size={14} />
            {t.resetWidgets}
          </button>
        )}
      </header>
      {props.tasks.error !== undefined && (
        <p role="alert" className="error">
          {describeError(props.tasks.error, t)}
        </p>
      )}
      <Widgets
        widgets={widgets}
        onChange={props.onWidgets}
        content={{
          waiting: lane('waiting', t.waitingForYou, t.nothingWaiting),
          in_progress: lane('in_progress', t.inProgress, t.nothingRunning),
          todo: lane('todo', t.todo, t.nothingTodo),
          // Without a project on GitHub, there is nothing to say about it.
          ...(props.projects.some((project) => props.pulls.answers[project.id]?.value) && {
            pulls: { title: t.openPulls, view: <PullsPanel pulls={props.pulls} projects={props.projects} /> },
          }),
          usage: { title: t.usage, view: <UsagePanel usage={props.usage} /> },
          projects: {
            title: t.projects,
            view: (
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
            ),
          },
          activity: {
            title: t.recentActivity,
            view: (
              <section aria-label={t.recentActivity}>
                <h3>{t.recentActivity}</h3>
                {props.activity?.length === 0 && <Empty icon="clock" text={t.noActivity} />}
                <ol className="activity">
                  {props.activity?.map((item, i) => (
                    <ActivityRow
                      key={`${item.at} ${item.kind} ${item.task_id} ${i}`}
                      item={item}
                      project={props.projects.find((p) => p.id === item.project_id)}
                      onTask={props.onTask}
                    />
                  ))}
                </ol>
              </section>
            ),
          },
        }}
      />
    </section>
  )
}

function describeActivity(item: Activity, t: Texts): [IconName, string] {
  switch (item.kind) {
    case 'handoff':
      return ['arrow', t.handedOver(t.agents[item.from], item.to && t.agents[item.to])]
    case 'decision':
      return ['decision', t.decided]
    case 'status':
      if (item.from === null) return ['plus', t.created]
      return [item.to === 'done' ? 'check' : 'task', t.statusChanged[item.to]]
  }
}

function ActivityRow(props: {
  item: Activity
  project: Project | undefined
  onTask: (project: number, task: number) => void
}) {
  const t = useTexts()
  const { item, project } = props
  const [icon, what] = describeActivity(item, t)
  const { task_id } = item
  const kind = item.kind === 'status' ? item.to : item.kind
  return (
    <li className={kind}>
      <span className="mark">
        <Icon name={icon} size={13} />
      </span>
      <div>
        <span className="what">
          {what}
          <time dateTime={item.at}>{timeAgo(item.at, t)}</time>
        </span>
        {task_id === null || !project?.exists ? (
          <strong>{item.title}</strong>
        ) : (
          <button className="link" onClick={() => props.onTask(item.project_id, task_id)}>
            {item.title}
          </button>
        )}
        <small>{project?.name}</small>
      </div>
    </li>
  )
}

function TaskCard(props: {
  task: Task
  project: Project | undefined
  onTask: (project: number, task: number) => void
}) {
  const t = useTexts()
  const openMenu = useMenu()
  const actions = useTaskActions()
  const { task, project } = props
  const handoff = task.latest_handoff
  const need = needOf(task)
  return (
    <button
      className={need ? 'task needs' : 'task'}
      disabled={!project?.exists}
      onClick={() => props.onTask(task.project_id, task.id)}
      onContextMenu={(e) => openMenu(e, actions.items(task))}
    >
      <strong>
        <span className="number">#{task.id}</span> {task.title}
      </strong>
      {isPaused(task) && !need && <span className="paused">{t.pausedBecause(task.paused!)}</span>}
      {need && need !== 'answer' && <span className="need">{t.needs[need]}</span>}
      {handoff?.next && (
        <span className="next">
          <b>{t.nextStep}</b> {handoff.next}
        </span>
      )}
      <span className="facts">
        <span>{project?.name}</span>
        <span className="agents">
          {handoff?.to && handoff.to === task.assignee && (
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
  const projectItems = useProjectActions()
  const { project } = props
  // A missing folder has no git state, and asking would only give an error.
  const { value: git, error } = useLoaded(`${project.id} ${project.exists}`, props.refresh, async () =>
    project.exists ? readChanges(project.id) : null,
  )
  const root = git?.find((repo) => repo.path === '')
  const changes = git?.reduce((sum, repo) => sum + repo.changes.length, 0) ?? 0
  return (
    <button
      className="card"
      disabled={!project.exists}
      onClick={() => props.onSelect(project.id)}
      onContextMenu={(e) => openMenu(e, projectItems(project))}
    >
      <ProjectAvatar project={project} />
      <strong>{project.name}</strong>
      <span className="path" title={project.path}>
        {project.path}
      </span>
      <span className="facts">
        {!project.exists && <span className="warn">{t.missingFolder}</span>}
        {error !== undefined && (
          <span className="warn" title={describeError(error, t)}>
            {t.gitFailed}
          </span>
        )}
        {project.exists && git?.length === 0 && <span>{t.notGit}</span>}
        {git && git.length > 0 && (
          <>
            <span className="branch">
              <Icon name="branch" size={13} />
              {root ? (root.branch ?? t.noBranch) : git.map((repo) => repo.path).join(', ')}
            </span>
            <span className={changes ? 'warn' : ''}>{changes ? t.changeCount(changes) : t.clean}</span>
          </>
        )}
        {props.live > 0 && <span className="live">{t.live(props.live)}</span>}
      </span>
    </button>
  )
}
