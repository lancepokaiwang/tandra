import { memo, useMemo, useRef, useState } from 'react'
import { type Commit, type CommitLog, type Project, readHistory } from '../api'
import { layOut, type Line, type Row } from '../graph'
import { useLoaded } from '../hooks'
import { describeError, fullTime, type Texts, useTexts } from '../i18n'
import { Icon } from './Icon'

const STEP = 50
/** How wide one place in the graph is, in pixels. */
const PLACE = 12

/** What is needed to open a commit in a tab. */
export type CommitKey = { repo: string; hash: string }

/** What the user has chosen for a history. */
export type HistoryChoice = { open: boolean; all: boolean; limit: number }

/** The commits of one repository, with lines from each one to its parents. */
export function CommitHistory(props: {
  project: Project
  repo: string
  label: string
  /** Whether it is open, until the user chooses. */
  open: boolean
  /** What was chosen before, because git can fail for a moment. */
  chosen: Map<string, HistoryChoice>
  /** Whether the user can see it. Otherwise nothing is read. */
  visible: boolean
  refresh: number
  selected: CommitKey | undefined
  onOpen: (commit: Commit) => void
}) {
  const t = useTexts()
  const { project, repo } = props
  const [choice, setChoice] = useState<HistoryChoice>(
    () => props.chosen.get(repo) ?? { open: props.open, all: true, limit: STEP },
  )
  const { open, all, limit } = choice
  const choose = (change: Partial<HistoryChoice>) => {
    const next = { ...choice, ...change }
    props.chosen.set(repo, next)
    setChoice(next)
  }
  const last = useRef<{ asked: string; log: CommitLog }>(undefined)
  const { value, error } = useLoaded(
    `${repo} ${all}`,
    props.refresh,
    async () => {
      const asked = `${all} ${limit}`
      const before = last.current?.asked === asked ? last.current.log : undefined
      const log = (await readHistory(project.id, repo, all, limit, before?.state ?? null)) ?? before
      if (log) last.current = { asked, log }
      return log
    },
    limit,
    !open || !props.visible,
  )
  const waiting = !!value?.more && value.commits.length < limit
  return (
    <section className="history" aria-label={props.label}>
      <header>
        <button className="ghost done-fold" aria-expanded={open} onClick={() => choose({ open: !open })}>
          <Icon name="chevron" size={12} />
          {t.commitHistory}
        </button>
        {open && (
          <select
            aria-label={t.historyScope}
            value={all ? 'all' : 'current'}
            onChange={(e) => choose({ all: e.target.value === 'all', limit: STEP })}
          >
            <option value="all">{t.allBranches}</option>
            <option value="current">{t.currentBranch}</option>
          </select>
        )}
      </header>
      {open && error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      {open && value?.commits.length === 0 && <p className="hint">{t.noCommits}</p>}
      {open && value && value.commits.length > 0 && (
        <List
          commits={value.commits}
          selected={props.selected?.repo === repo ? props.selected.hash : undefined}
          onOpen={props.onOpen}
        />
      )}
      {open && value?.more && (
        <button className="ghost more" aria-busy={waiting} onClick={() => !waiting && choose({ limit: limit + STEP })}>
          {t.moreCommits}
        </button>
      )}
    </section>
  )
}

const tip = ({ subject, author, at, refs, head }: Commit, t: Texts) =>
  [subject, `${author} · ${fullTime(at, t)}`, refs.join(', '), head && t.checkedOut].filter(Boolean).join('\n')

/** The project asks every second, but the list is seldom a new one. */
const List = memo(
  (props: { commits: Commit[]; selected: string | undefined; onOpen: (commit: Commit) => void }) => {
    const t = useTexts()
    const { commits } = props
    const rows = useMemo(() => layOut(commits), [commits])
    return (
      <ul className="commits">
        {commits.map((commit, i) => (
          <li key={commit.hash}>
            <button
              className="row"
              title={tip(commit, t)}
              aria-current={commit.hash === props.selected ? 'true' : undefined}
              onClick={() => props.onOpen(commit)}
            >
              <Graph row={rows[i]!} head={commit.head} />
              <span className="name">{titleOfCommit(commit)}</span>
              {commit.head && <span className="unseen">{t.checkedOut}</span>}
              {commit.refs.length > 0 && <span className="ref">{commit.refs[0]}</span>}
              {commit.refs.length > 1 && <span className="ref others">+{commit.refs.length - 1}</span>}
            </button>
          </li>
        ))}
      </ul>
    )
  },
  // What opens a commit is a new function in every render, and does the same.
  (a, b) => a.commits === b.commits && a.selected === b.selected,
)

/** Git allows a commit without a message. */
export const titleOfCommit = ({ subject, hash }: Pick<Commit, 'subject' | 'hash'>) => subject || hash.slice(0, 8)

const middle = (place: number) => place * PLACE + PLACE / 2

/** The lines take the height of the row, which depends on the size of the text. */
function Graph({ row, head }: { row: Row; head: boolean }) {
  const width = row.width * PLACE
  const draw = (lines: Line[], from: number, to: number) =>
    lines.map((line) => {
      const [a, b, half] = [middle(line.from), middle(line.to), (from + to) / 2]
      return (
        <path
          key={`${from} ${line.from} ${line.to}`}
          className={`lane-${line.color}`}
          d={a === b ? `M${a} ${from}V${to}` : `M${a} ${from}C${a} ${half} ${b} ${half} ${b} ${to}`}
        />
      )
    })
  return (
    <span className="graph" style={{ width }} aria-hidden="true">
      <svg viewBox={`0 0 ${width} 2`} width={width} preserveAspectRatio="none">
        {draw(row.through, 0, 2)}
        {draw(row.top, 0, 1)}
        {draw(row.bottom, 1, 2)}
      </svg>
      <i className={`lane-${row.color}${head ? ' head' : ''}`} style={{ left: middle(row.column) }} />
    </span>
  )
}
