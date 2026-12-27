import { useCallback, useEffect, useRef, useState } from 'react'
import { openLink, type Project, type Pull, type Pulls, readPulls } from '../api'
import { describeError, timeAgo, useTexts } from '../i18n'
import { Empty } from './Empty'
import { Icon } from './Icon'

/** Each time asks GitHub, so not often. */
const UPDATE_MS = 5 * 60_000
/** After a failure. */
const RETRY_MS = 60_000

/** What was known stays when a later question fails. */
type Answer = { value?: Pulls | null; error?: unknown }
export type AllPulls = {
  /** By the id of the project. */
  answers: Record<number, Answer>
  ask: (project: number) => void
}

/** The open pull requests of the projects that are on screen. */
export function usePulls(projects: number[], refresh: number): AllPulls {
  const [answers, setAnswers] = useState<Record<number, Answer>>({})
  const asked = useRef<Record<number, number>>({})
  const queue = useRef<number[]>([])
  const running = useRef(false)
  /** The one that the user looks at comes first. */
  const ask = useCallback(async (project: number, first = true) => {
    const others = queue.current.filter((id) => id !== project)
    queue.current = first ? [project, ...others] : [...others, project]
    asked.current[project] = Date.now()
    if (running.current) return
    running.current = true
    // One after the other, because each one starts a program.
    for (let next = queue.current.shift(); next !== undefined; next = queue.current.shift()) {
      const id = next
      const answer = await readPulls(id).then(
        (value): Answer => ({ value }),
        (error): Answer => ({ error }),
      )
      if (answer.error !== undefined) asked.current[id] = Date.now() - UPDATE_MS + RETRY_MS
      setAnswers((all) => ({ ...all, [id]: { ...all[id], error: undefined, ...answer } }))
    }
    running.current = false
  }, [])
  const ids = projects.join()
  useEffect(() => {
    const all = ids.split(',').filter(Boolean).map(Number)
    const alone = all.length === 1
    for (const id of all) {
      const old = Date.now() - (asked.current[id] ?? -Infinity) >= UPDATE_MS
      if (old || (alone && queue.current.includes(id))) ask(id, alone)
    }
  }, [ids, refresh, ask])
  return { answers, ask }
}

/** Those of all projects. Says nothing if none of them is on GitHub. */
export function PullsPanel({ pulls, projects }: { pulls: AllPulls; projects: Project[] }) {
  const t = useTexts()
  const known = projects.filter((project) => pulls.answers[project.id]?.value)
  if (known.length === 0) return null
  const failed = projects.some((project) => pulls.answers[project.id]?.error !== undefined)
  const all = known.flatMap((project) =>
    pulls.answers[project.id]!.value!.pulls.map((pull) => ({ pull, project })),
  )
  all.sort((a, b) => b.pull.updated_at.localeCompare(a.pull.updated_at))
  return (
    <section className="pulls" aria-label={t.openPulls}>
      <h3>
        {t.openPulls}
        <span className="count">{all.length}</span>
      </h3>
      {failed ? (
        <p className="empty">{t.pullsIncomplete}</p>
      ) : (
        all.length === 0 && <p className="empty">{t.noPulls}</p>
      )}
      <ul>
        {all.map(({ pull, project }) => (
          <li key={`${project.id} ${pull.number}`}>
            <Row pull={pull} project={project.name} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Those of one project. */
export function PullList({ answer }: { answer: Answer | undefined }) {
  const t = useTexts()
  if (!answer) return <p className="empty">{t.pullsLoading}</p>
  const { value, error } = answer
  const missing = typeof error === 'object' && error !== null && 'code' in error && error.code === 'not_installed'
  return (
    <>
      {error !== undefined && (
        <p role="alert" className="error">
          {missing ? t.ghMissing : describeError(error, t)}
        </p>
      )}
      {value === null && error === undefined && <Empty icon="pull" text={t.notOnGitHub} />}
      {value?.pulls.length === 0 && error === undefined && <Empty icon="pull" text={t.noPulls} />}
      {value && value.pulls.length > 0 && (
        <div className="pulls narrow">
          <ul>
            {value.pulls.map((pull) => (
              <li key={pull.number}>
                <Row pull={pull} />
              </li>
            ))}
          </ul>
          {value.checks_hidden && <p className="empty">{t.checksHidden}</p>}
        </div>
      )}
    </>
  )
}

function Row({ pull, project }: { pull: Pull; project?: string }) {
  const t = useTexts()
  return (
    <button title={`${pull.branch} · ${pull.author}`} onClick={() => openLink(pull.url)}>
      <Icon name="branch" size={13} />
      <span className="number">#{pull.number}</span>
      <strong>{pull.title}</strong>
      <span className="facts">
        {pull.draft && <span>{t.draft}</span>}
        {pull.review && <span className={pull.review}>{t.reviews[pull.review]}</span>}
        {pull.checks && <span className={pull.checks}>{t.checks[pull.checks]}</span>}
        {project && <span>{project}</span>}
        <time dateTime={pull.updated_at}>{timeAgo(pull.updated_at, t)}</time>
      </span>
    </button>
  )
}
