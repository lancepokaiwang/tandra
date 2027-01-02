import { useEffect, useId, useRef } from 'react'
import type { Agent, Dispatch, Project, Task } from '../api'
import { type Texts, useTexts } from '../i18n'

import { isPaused } from '../tasks'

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

/** Another agent works on it, or waits for the user, and a retry would take it away. */
const hasOther = (task: Task, d: Dispatch) =>
  (task.status === 'in_progress' || task.status === 'waiting') && task.assignee !== null && task.assignee !== d.to

function actsFor(task: Task, d: Dispatch, here: boolean, hasChat: boolean): DispatchAct[] {
  const acts: DispatchAct[] = []
  if (d.status === 'pending') acts.push('allow', 'cancel')
  if (d.status === 'queued') acts.push('cancel')
  if (isActive(d) && here) acts.push('stop')
  if (isActive(d) && here && hasChat) acts.push('open')
  if (d.status === 'failed' || d.status === 'interrupted') {
    // Work that is done cannot run again.
    if (d.kind === 'review' || (task.status !== 'done' && !hasOther(task, d))) acts.push('retry')
    acts.push('cancel')
  }
  if (canAccept(task, d)) acts.push('accept')
  return acts
}

/** A run that was cancelled before it began. The core does not count it. */
const neverRan = (d: Dispatch) => d.kind === 'work' && d.status === 'cancelled' && d.attempts === 0

/** The codes are translated. Other reasons are in the words of the tool or the core. */
function reasonText(reason: string, t: Texts): string {
  if (Object.hasOwn(t.reasons, reason)) return t.reasons[reason as keyof Texts['reasons']]
  const to = reason.startsWith('handed_to:') ? reason.slice('handed_to:'.length) : ''
  return Object.hasOwn(t.agents, to) ? t.handedTo(t.agents[to as Agent]) : reason
}

/**
 * Gives the focus to the part when the button that was used is gone, unless
 * the user has moved on. It waits for the new status, which is read out then:
 * a button of a run can go before the tasks are loaded again.
 */
function useFocusAfterAct(d: Dispatch | null) {
  const part = useRef<HTMLElement>(null)
  const used = useRef<{ button: HTMLElement; before: Dispatch | null }>(undefined)
  useEffect(() => {
    if (!used.current || used.current.button.isConnected) return
    const { before } = used.current
    if (d?.id === before?.id && d?.status === before?.status && d?.accepted === before?.accepted) return
    used.current = undefined
    if (document.activeElement === document.body) part.current?.focus()
  })
  return {
    part,
    onUse: (button: HTMLElement) => (used.current = { button, before: d }),
    // The button still has the focus in the page when only the window loses it.
    // React does not report the blur of a button that it removes.
    onLeave: (button: HTMLElement) => {
      if (document.activeElement !== button) used.current = undefined
    },
  }
}

export function DispatchView(props: {
  task: Task
  /** All of the project, to name the dependencies. */
  tasks: Task[]
  /** Without the folder of the project, a run could only fail. */
  missing: boolean
  /** Whether this window runs the dispatch. */
  here: boolean
  /** An attempt has none while the tool of the one before is still ending. */
  hasChat: boolean
  onAct: (act: DispatchAct) => void
}) {
  const { task, tasks } = props
  const t = useTexts()
  const statusId = useId()
  const d = task.latest_dispatch
  const { part, onUse, onLeave } = useFocusAfterAct(d)
  if (!d) return null
  // A review goes the other way: from the one who did the work to the one who asked for it.
  const review = d.kind === 'review'
  const dependencies = d.depends_on.map((id) => {
    const other = tasks.find((one) => one.id === id)
    const last = other?.latest_dispatch
    const met = other?.status === 'done' && (!last || neverRan(last) || last.accepted === true)
    const name = other ? `#${id} ${other.title}` : `#${id}`
    const unmet = other?.status === 'done' ? t.unaccepted : t.unmet
    return { id, text: met ? name : unmet(name) }
  })
  const reason = d.reason && reasonText(d.reason, t)
  const result =
    d.accepted === true
      ? t.passed
      : d.accepted === false
        ? t.returned
        : canAccept(task, d) && t.notReviewed
  const acts = actsFor(task, d, props.here, props.hasChat)
  // The core leaves it in the queue until the task is to do again.
  const taken = !review && isUnstarted(d) && (task.status === 'in_progress' || task.status === 'waiting')
  const reviewWaits = review && isUnstarted(d) && task.status !== 'done'
  return (
    <section ref={part} tabIndex={-1} aria-label={t.dispatch} aria-describedby={statusId}>
      <h4>
        {t.dispatch}
        <small id={statusId}>{dispatchLabel(d, t)}</small>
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
      {taken && <p>{t.dispatchTaken}</p>}
      {reviewWaits && <p>{t.reviewWaits}</p>}
      {acts.length > 0 && (
        <div className="dispatch-acts">
          {acts.map((act) => (
            <button
              key={act}
              disabled={(props.missing || isPaused(task)) && (act === 'allow' || act === 'retry')}
              onClick={(e) => {
                onUse(e.currentTarget)
                props.onAct(act)
              }}
              onBlur={(e) => onLeave(e.currentTarget)}
            >
              {t.dispatchActs[act]}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

export function AutoDispatchSwitch(props: { project: Project; saving: boolean; onChange: (on: boolean) => void }) {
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
        // A button that is really off would lose the focus.
        aria-disabled={props.saving}
        checked={props.project.auto_dispatch}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </div>
  )
}
