import { useEffect, useId, useRef, useState } from 'react'
import type { Subscription, Task } from '../api'
import { describeError, timeAgo, useTexts } from '../i18n'
import { before, blockers, inOrder, isOver, isPaused, needOf, partsOf, stateName, wholeOf } from '../tasks'
import { Checklist } from './Checklist'
import { Filter } from './Filter'
import { type OpenFile, Decisions, ProgressParts, TaskTimeline } from './History'
import { type DispatchAct, DispatchView, dispatchLabel, isActive } from './Dispatch'
import { Empty } from './Empty'
import { Icon } from './Icon'
import { useMenu } from './Menu'
import { Notes } from './Notes'
import { useTaskActions } from './TaskActions'

/** A conversation that has worked on a task. */
export type ChatOfTask = {
  key: string
  tool: Subscription
  kind: 'work' | 'review' | 'taken'
  /** Whether it is the run that the dispatch part has a button for. */
  live: boolean
  open: () => void
}

export function Tasks(props: {
  projectId: number
  refresh: number
  tasks: { value?: Task[]; error?: unknown }
  selected: number | undefined
  onOpen: (id: number) => void
  /** Newest first. */
  chatsOf: (task: Task) => ChatOfTask[]
  onAct: (task: Task, act: DispatchAct) => void
  /** Without the folder of the project, no agent can start. */
  missing: boolean
}) {
  const t = useTexts()
  const openMenu = useMenu()
  const actions = useTaskActions()
  const [showDone, setShowDone] = useState(false)
  const [showDecisions, setShowDecisions] = useState(false)
  const [showNotes, setShowNotes] = useState(false)
  const [wanted, setWanted] = useState('')
  /** The big tasks whose parts are folded away. */
  const [folded, setFolded] = useState<number[]>([])
  const { value, error } = props.tasks
  /** The row that had the focus. It is a new one when its task moves to another group. */
  const focused = useRef<{ id: number; row: HTMLElement }>(undefined)
  useEffect(() => {
    const last = focused.current
    if (!last || last.row.isConnected || document.activeElement !== document.body) return
    document.querySelector<HTMLElement>(`.project-view:not([hidden]) .task-row [data-task="${last.id}"]`)?.focus()
  })
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  if (!value) return null
  const head = (
    <Filter label={t.filterTasks} value={wanted} onChange={setWanted}>
      <button aria-label={t.newTask} title={t.newTask} onClick={() => actions.add(props.projectId, props.onOpen)}>
        <Icon name="plus" size={14} />
      </button>
    </Filter>
  )
  const decisions = (
    <>
      <Notes projectId={props.projectId} refresh={props.refresh} open={showNotes} onToggle={() => setShowNotes(!showNotes)} />
      <Decisions projectId={props.projectId} refresh={props.refresh} open={showDecisions} onToggle={() => setShowDecisions(!showDecisions)} />
    </>
  )
  if (value.length === 0) {
    return (
      <>
        <Empty icon="task" text={t.noTasks}>
          <button onClick={() => actions.add(props.projectId, props.onOpen)}>
            <Icon name="plus" size={14} />
            {t.newTask}
          </button>
        </Empty>
        {decisions}
      </>
    )
  }

  const row = (task: Task, step?: number) => {
    const need = needOf(task)
    const waitsFor = blockers(task, value)
    const chat = props.chatsOf(task)[0]
    const note = need
      ? t.needs[need]
      : isPaused(task)
        ? task.paused
        : waitsFor.length > 0
          ? t.waitsFor(waitsFor.map((one) => `#${one.id}`).join('、'))
          : task.latest_dispatch && dispatchLabel(task.latest_dispatch, t)
    const list = task.checklist ?? []
    return (
      <div className={`task-row ${task.status} ${isPaused(task) ? 'paused' : ''} ${need ? 'needs' : ''} ${waitsFor.length > 0 ? 'blocked' : ''}`}>
        <button
          className="row"
          title={task.title}
          data-task={task.id}
          onFocus={(e) => (focused.current = { id: task.id, row: e.currentTarget })}
          // React does not report the blur of a button that it removes.
          onBlur={(e) => {
            if (document.activeElement !== e.currentTarget) focused.current = undefined
          }}
          aria-current={task.id === props.selected ? 'true' : undefined}
          onClick={() => props.onOpen(task.id)}
          onContextMenu={(e) => openMenu(e, actions.items(task))}
        >
          {step === undefined ? (
            <span className="dot" />
          ) : (
            <span className="task-step" title={t.stepHint}>
              {task.status === 'done' ? <Icon name="check" size={11} /> : step}
            </span>
          )}
          <span className="what">
            <span className="name">
              <span className="number">#{task.id}</span> {task.title}
            </span>
            {(note || task.assignee || list.length > 0) && (
              <small>
                {note && <span className="note">{note}</span>}
                {list.length > 0 && (
                  <span title={t.checklist}>
                    <Icon name="check" size={10} /> {list.filter((item) => item.done).length}/{list.length}
                  </span>
                )}
                {task.assignee && <span>{t.agents[task.assignee]}</span>}
              </small>
            )}
          </span>
        </button>
        {need === 'allow' && (
          <button className="act" disabled={props.missing} aria-label={t.allowTask(task.id)} onClick={() => props.onAct(task, 'allow')}>
            {t.dispatchActs.allow}
          </button>
        )}
        {chat && (
          <button className="ghost to-chat" aria-label={t.chatOfTask(task.id)} title={t.chatOfTask(task.id)} onClick={chat.open}>
            <Icon name="chat" size={14} />
          </button>
        )}
      </div>
    )
  }
  const steps = (parts: Task[]) => (
    <ol className="task-steps">
      {inOrder(parts).map(({ task, step }) => {
        const inner = partsOf(task, value)
        return (
          <li key={task.id}>
            {row(task, step)}
            {inner.length > 0 && steps(inner)}
          </li>
        )
      })}
    </ol>
  )
  const list = (name: string, status: Task['status'] | 'paused', group: Task[]) =>
    group.length > 0 && (
      <section className={`task-group ${status}`} aria-label={name}>
        <h4>
          {name}
          <span className="count">{group.length}</span>
        </h4>
        <ul>
          {group.map((task) => (
            <li key={task.id}>{row(task)}</li>
          ))}
        </ul>
      </section>
    )

  const query = wanted.trim().toLowerCase()
  if (query) {
    const found = value.filter((task) => `#${task.id} ${task.title}`.toLowerCase().includes(query))
    return (
      <>
        {head}
        {found.length === 0 && <p className="empty">{t.nothingFound}</p>}
        <ul className="task-group">
          {found.map((task) => (
            <li key={task.id}>{row(task)}</li>
          ))}
        </ul>
      </>
    )
  }

  const over = value.filter((task) => {
    let top = task
    for (let whole = wholeOf(top, value); whole; whole = wholeOf(top, value)) top = whole
    return isOver(top, value)
  })
  const open = value.filter((task) => !over.includes(task))
  const wholes = open.filter((task) => !wholeOf(task, value) && partsOf(task, value).length > 0)
  const alone = open.filter((task) => !wholeOf(task, value) && !wholes.includes(task))
  // A review that needs the user belongs to a task that is done.
  const needy = value.filter((task) => needOf(task))
  const quiet = alone.filter((task) => !needy.includes(task))
  const rest = quiet.filter((task) => !isPaused(task))
  const finished = over.filter((task) => !needy.includes(task))
  return (
    <>
      {head}
      {list(t.statuses.waiting, 'waiting', needy)}
      {wholes.map((whole) => {
        const parts = partsOf(whole, value)
        const done = parts.filter((part) => part.status === 'done').length
        const isOpen = !folded.includes(whole.id)
        return (
          <section key={whole.id} className={`task-group whole ${whole.status}`} aria-label={`#${whole.id} ${whole.title}`}>
            <div className="whole-head">
              <button
                className="ghost fold"
                aria-expanded={isOpen}
                aria-label={t.partsOf(whole.id)}
                onClick={() => setFolded(isOpen ? [...folded, whole.id] : folded.filter((id) => id !== whole.id))}
              >
                <Icon name="chevron" size={12} />
              </button>
              {row(whole)}
              <span className="count">{t.partsDone(done, parts.length)}</span>
            </div>
            <progress value={done} max={parts.length} aria-label={t.partsDone(done, parts.length)} />
            {isOpen && steps(parts)}
          </section>
        )
      })}
      {list(t.statuses.in_progress, 'in_progress', rest.filter((task) => task.status === 'in_progress'))}
      {list(t.statuses.todo, 'todo', rest.filter((task) => task.status === 'todo'))}
      {list(t.paused, 'paused', quiet.filter(isPaused))}
      {finished.length > 0 && (
        <section className="task-group done" aria-label={t.statuses.done}>
          <button className="ghost done-fold" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            <Icon name="chevron" size={12} />
            {t.statuses.done}
            <span className="count">{finished.length}</span>
          </button>
          {showDone && (
            <ul>
              {finished.map((task) => (
                <li key={task.id}>{row(task)}</li>
              ))}
            </ul>
          )}
        </section>
      )}
      {decisions}
    </>
  )
}

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

export function TaskView(props: {
  task: Task
  tasks: Task[]
  refresh: number
  /** Without the folder of the project, no agent can start. */
  missing: boolean
  /** Whether this window runs its dispatch. */
  here: boolean
  /** Whether that run has started its chat. */
  hasChat: boolean
  /** Newest first. */
  chats: ChatOfTask[]
  onHandOver: (task: Task, to: Subscription) => void
  onAct: (task: Task, act: DispatchAct) => void
  onTask: (id: number) => void
  files: OpenFile
}) {
  const { task, tasks } = props
  const t = useTexts()
  const actions = useTaskActions()
  const hintId = useId()
  const article = useRef<HTMLElement>(null)
  // A second agent would get in the way of the one that runs the dispatch.
  const paused = isPaused(task)
  const [error, setError] = useState<unknown>()
  const busy = !!task.latest_dispatch && isActive(task.latest_dispatch)
  const blocked = busy || paused || props.missing
  const handoff = task.latest_handoff
  const progress = task.latest_progress
  const need = needOf(task)
  const whole = wholeOf(task, tasks)
  const parts = inOrder(partsOf(task, tasks))
  const earlier = tasks.filter((one) => before(task).includes(one.id)).reverse()
  const later = tasks.filter((one) => before(one).includes(task.id)).reverse()
  const chats = props.chats.filter((chat) => !chat.live)
  const link = (one: Task, step?: number) => (
    <li key={one.id} className={one.status}>
      <button className="row" onClick={() => props.onTask(one.id)}>
        {step === undefined ? <span className="dot" /> : <span className="task-step">{step}</span>}
        <span className="name">
          <span className="number">#{one.id}</span> {one.title}
        </span>
        <small>{stateName(one, t)}</small>
      </button>
    </li>
  )
  return (
    <article ref={article} className={`task-view ${task.status}`} tabIndex={0}>
      {whole && (
        <button className="ghost up" onClick={() => props.onTask(whole.id)}>
          <Icon name="back" size={13} />
          {t.partOf} #{whole.id} {whole.title}
        </button>
      )}
      <h3>
        <span className="number">#{task.id}</span> {task.title}
      </h3>
      <p className="facts">
        <span className="kind">{stateName(task, t)}</span>
        <span>{task.assignee ? t.agents[task.assignee] : t.unassigned}</span>
        <span>
          {t.updated} {timeAgo(task.updated_at, t)}
        </span>
        <button onClick={() => actions.edit(task)}>
          <Icon name="edit" size={13} />
          {t.editTask}
        </button>
        {!paused && task.status !== 'done' && (
          <button onClick={() => actions.pause(task)}>
            <Icon name="stop" size={13} />
            {t.pauseTask}
          </button>
        )}
        <button onClick={() => actions.remove(task)}>
          <Icon name="clear" size={13} />
          {t.deleteItem}
        </button>
      </p>
      {need && <p className="need">{t.needHints[need]}</p>}
      {paused && (
        <div className="paused-task">
          <p className="prose">{t.pausedBecause(task.paused!)}</p>
          <button
            className="primary"
            onClick={() => {
              setError(undefined)
              // The button goes away, and the focus would go with it.
              actions.resume(task).then(() => article.current?.focus(), setError)
            }}
          >
            {t.goOn}
          </button>
        </div>
      )}
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      {chats.length > 0 && (
        <div className="task-chats" role="group" aria-label={t.chatsOfTask}>
          {chats.map((chat) => (
            <button key={chat.key} onClick={chat.open}>
              <Icon name={chat.tool} size={14} />
              {t.openChatOf(t.programs[chat.tool], chat.kind)}
            </button>
          ))}
        </div>
      )}
      {task.status !== 'done' && (
        <div className="hand-over" role="group" aria-label={t.handOverTo} aria-describedby={blocked ? hintId : undefined}>
          <span>{t.handOverTo}</span>
          {TOOLS.map((tool) => (
            <button key={tool} disabled={blocked} aria-describedby={hintId} onClick={() => props.onHandOver(task, tool)}>
              <Icon name={tool} size={14} />
              {t.programs[tool]}
            </button>
          ))}
          <small id={hintId}>{busy ? t.dispatchBusy : paused ? t.pausedHint : props.missing ? t.missingFolder : t.handOverHint}</small>
        </div>
      )}
      {task.description && <p className="prose">{task.description}</p>}
      <Checklist task={task} />
      {parts.length > 0 && (
        <section aria-label={t.parts}>
          <h4>
            {t.parts}
            <small>{t.partsDone(parts.filter((part) => part.task.status === 'done').length, parts.length)}</small>
          </h4>
          <ol className="links">{parts.map(({ task, step }) => link(task, step))}</ol>
        </section>
      )}
      {(earlier.length > 0 || later.length > 0) && (
        <section aria-label={t.taskOrder}>
          {earlier.length > 0 && (
            <>
              <h4>{t.comesAfter}</h4>
              <ul className="links">{earlier.map((one) => link(one))}</ul>
            </>
          )}
          {later.length > 0 && (
            <>
              <h4>{t.comesBefore}</h4>
              <ul className="links">{later.map((one) => link(one))}</ul>
            </>
          )}
        </section>
      )}
      <DispatchView
        task={task}
        tasks={tasks}
        missing={props.missing}
        here={props.here}
        hasChat={props.hasChat}
        onAct={(act) => props.onAct(task, act)}
      />
      {progress && (
        <section aria-label={t.latestProgress}>
          <h4>
            <Icon name="save" size={14} />
            {t.savedProgress(t.agents[progress.from])}
            <small>{timeAgo(progress.at, t)}</small>
          </h4>
          <ProgressParts progress={progress} files={props.files} />
        </section>
      )}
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
      <TaskTimeline task={task} refresh={props.refresh} files={props.files} />
    </article>
  )
}
