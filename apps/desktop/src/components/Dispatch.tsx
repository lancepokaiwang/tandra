import { useId, useState } from 'react'
import type { Dispatch, Project, Task } from '../api'
import { type Texts, useTexts } from '../i18n'

export type DispatchAct = 'allow' | 'cancel' | 'stop' | 'retry' | 'accept' | 'open'

/** An agent is at work on it, or waits for the user. */
export const isActive = (d: Dispatch) => d.status === 'running' || d.status === 'waiting'
export const isUnstarted = (d: Dispatch) => d.status === 'pending' || d.status === 'queued'

/** A few words on where the dispatch is, for the list of tasks. */
export function dispatchLabel(d: Dispatch, t: Texts): string {
  const state =
    d.accepted === null || d.status !== 'finished'
      ? t.dispatchStatuses[d.status]
      : d.accepted
        ? t.passed
        : t.returned
  return d.kind === 'review' ? t.reviewing(state) : state
}

/** The result of the work is there, and the user can accept it. */
const canAccept = (task: Task, d: Dispatch) =>
  task.status === 'done' &&
  d.accepted !== true &&
  (d.kind === 'review' || (d.attempts > 0 && !isUnstarted(d) && !isActive(d)))

function actsFor(task: Task, d: Dispatch, here: boolean): DispatchAct[] {
  const acts: DispatchAct[] = []
  if (d.status === 'pending') acts.push('allow', 'cancel')
  if (d.status === 'queued') acts.push('cancel')
  if (isActive(d) && here) acts.push('stop', 'open')
  if (d.status === 'failed' || d.status === 'interrupted') {
    // Work that is done cannot run again.
    if (d.kind === 'review' || task.status !== 'done') acts.push('retry')
    acts.push('cancel')
  }
  if (canAccept(task, d)) acts.push('accept')
  return acts
}

export function DispatchView(props: {
  task: Task
  /** All of the project, to name the dependencies. */
  tasks: Task[]
  /** Whether this window runs the dispatch. */
  here: boolean
  onAct: (act: DispatchAct) => void
}) {
  const { task, tasks } = props
  const t = useTexts()
  /** What was acted on. It stays locked until the tasks are loaded again. */
  const [acted, setActed] = useState<Dispatch>()
  const d = task.latest_dispatch
  if (!d) return null
  // A review goes the other way: from the one who did the work to the one who asked for it.
  const review = d.kind === 'review'
  const dependencies = d.depends_on.map((id) => {
    const other = tasks.find((one) => one.id === id)
    const last = other?.latest_dispatch
    const met = other?.status === 'done' && (!last || last.accepted === true)
    const name = other ? `#${id} ${other.title}` : `#${id}`
    return { id, text: met ? name : t.unmet(name) }
  })
  const reason = d.reason === 'stopped' || d.reason === 'closed' ? t.reasons[d.reason] : d.reason
  const result =
    d.accepted === true
      ? t.passed
      : d.accepted === false
        ? t.returned
        : canAccept(task, d) && t.notReviewed
  const acts = actsFor(task, d, props.here)
  return (
    <section aria-label={t.dispatch}>
      <h4>
        {t.dispatch}
        <small>{dispatchLabel(d, t)}</small>
      </h4>
      <dl>
        <dt>{t.dispatchedBy}</dt>
        <dd>{t.agents[review ? d.to : d.from]}</dd>
        <dt>{t.runBy}</dt>
        <dd>{t.agents[review ? d.from : d.to]}</dd>
        {review && (
          <>
            <dt>{t.reviewedBy}</dt>
            <dd>{t.agents[d.to]}</dd>
          </>
        )}
        {dependencies.length > 0 && (
          <>
            <dt>{t.dependsOn}</dt>
            {dependencies.map(({ id, text }) => (
              <dd key={id}>{text}</dd>
            ))}
          </>
        )}
        {reason && (
          <>
            <dt>{t.reason}</dt>
            <dd className="prose">{reason}</dd>
          </>
        )}
        {d.attempts > 0 && (
          <>
            <dt>{t.attempts}</dt>
            <dd>{t.attempt(d.attempts)}</dd>
          </>
        )}
        {result && (
          <>
            <dt>{t.reviewResult}</dt>
            <dd>{result}</dd>
          </>
        )}
      </dl>
      {acts.length > 0 && (
        <div className="dispatch-acts">
          {acts.map((act) => (
            <button
              key={act}
              disabled={acted === d}
              onClick={() => {
                // Opening the chat changes nothing, so nothing would unlock it.
                if (act !== 'open') setActed(d)
                props.onAct(act)
              }}
            >
              {t.dispatchActs[act]}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

export function AutoDispatchSwitch(props: { project: Project; onChange: (on: boolean) => void }) {
  const t = useTexts()
  const id = useId()
  return (
    <div className="setting auto-dispatch">
      <span>
        <label htmlFor={id}>{t.autoDispatch}</label>
        <small id={`${id}hint`}>{t.autoDispatchHint}</small>
      </span>
      <input
        id={id}
        className="switch"
        type="checkbox"
        aria-describedby={`${id}hint`}
        checked={props.project.auto_dispatch}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </div>
  )
}
