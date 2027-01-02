import type { ReactNode } from 'react'
import { type Checkpoint, listDecisions, readTaskHistory, type Task } from '../api'
import { useLoaded } from '../hooks'
import { describeError, timeAgo, useTexts } from '../i18n'
import { pathInProject } from '../markdown'
import { dispatchLabel } from './Dispatch'
import { Icon, type IconName } from './Icon'

/** They change seldom, so they are not read at every refresh. */
const EVERY = 5

/** Opens a file of the project, if its folder is there. */
export type OpenFile = { root: string; open: ((path: string) => void) | undefined }

export function ProgressParts({ progress, files }: { progress: Checkpoint; files: OpenFile }) {
  const t = useTexts()
  return (
    <dl>
      <dt>{t.finishedPart}</dt>
      <dd className="prose">{progress.done}</dd>
      {progress.next && (
        <>
          <dt>{t.nextStep}</dt>
          <dd className="prose">{progress.next}</dd>
        </>
      )}
      {progress.files.length > 0 && (
        <>
          <dt>{t.changedFiles}</dt>
          {progress.files.map((file) => {
            const path = files.open && pathInProject(files.root, file)
            return (
              <dd key={file} className="path">
                {path ? (
                  <button className="ghost" title={file} onClick={() => files.open!(path)}>
                    {file}
                  </button>
                ) : (
                  file
                )}
              </dd>
            )
          })}
        </>
      )}
    </dl>
  )
}

/** What has happened to a task: each change, handoff and dispatch, newest first. */
export function TaskTimeline({ task, refresh, files }: { task: Task; refresh: number; files: OpenFile }) {
  const t = useTexts()
  const { value, error } = useLoaded(`${task.project_id} ${task.id}`, Math.floor(refresh / EVERY), () =>
    readTaskHistory(task.project_id, task.id),
  )
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  if (!value) return null
  const rows: { at: string; icon: IconName; kind: string; what: ReactNode }[] = [
    ...value.events.map(({ from, to, at }) => ({
      at,
      icon: from === null ? ('plus' as const) : to === 'done' ? ('check' as const) : ('task' as const),
      kind: to,
      what: from === null ? t.created : t.statusChanged[to],
    })),
    ...value.handoffs.map(({ from, to, done, next, at }) => ({
      at,
      icon: 'arrow' as const,
      kind: 'handoff',
      what: (
        <details>
          <summary>{t.handedOver(t.agents[from], to && t.agents[to])}</summary>
          <dl>
            <dt>{t.finishedPart}</dt>
            <dd className="prose">{done}</dd>
            <dt>{t.nextStep}</dt>
            <dd className="prose">{next}</dd>
          </dl>
        </details>
      ),
    })),
    ...value.progress.map((one) => ({
      at: one.at,
      icon: 'save' as const,
      kind: 'progress',
      what: (
        <details>
          <summary>{t.savedProgress(t.agents[one.from])}</summary>
          <ProgressParts progress={one} files={files} />
        </details>
      ),
    })),
    ...value.pauses.map(({ reason, at }) => ({
      at,
      icon: reason === null ? ('send' as const) : ('stop' as const),
      kind: 'pause',
      what: reason === null ? t.wentOn : t.pausedBecause(reason),
    })),
    ...value.dispatches.map((dispatch) => ({
      at: dispatch.created_at,
      icon: 'send' as const,
      kind: 'dispatch',
      what: `${t.dispatchedTo[dispatch.kind](t.agents[dispatch.from], t.agents[dispatch.to])} · ${dispatchLabel(dispatch, t)}`,
    })),
  ]
  // Later ones first, also among those of the same moment.
  rows.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  if (rows.length < 2) return null
  return (
    <section aria-label={t.timeline}>
      <h4>{t.timeline}</h4>
      <ol className="activity">
        {rows.map((row, i) => (
          <li key={`${row.at} ${i}`} className={row.kind}>
            <span className="mark">
              <Icon name={row.icon} size={13} />
            </span>
            <div>
              <div className="what">
                {row.what}
                <time dateTime={row.at}>{timeAgo(row.at, t)}</time>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** What the agents and the user have decided in this project. */
export function Decisions(props: { projectId: number; refresh: number; open: boolean; onToggle: () => void }) {
  const t = useTexts()
  const { value } = useLoaded(`${props.projectId}`, Math.floor(props.refresh / EVERY), () => listDecisions(props.projectId))
  if (!value || value.length === 0) return null
  return (
    <section className="task-group decisions" aria-label={t.decisions}>
      <button className="ghost done-fold" aria-expanded={props.open} onClick={props.onToggle}>
        <Icon name="chevron" size={12} />
        {t.decisions}
        <span className="count">{value.length}</span>
      </button>
      {props.open && (
        <ul>
          {value.map((one) => (
            <li key={one.id}>
              <strong>{one.content}</strong>
              <p>{one.reason}</p>
              <time dateTime={one.at}>{timeAgo(one.at, t)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
