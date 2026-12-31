import { useRef, useState } from 'react'
import { type CommitDetails, type FileChange, readCommit, readCommitDiff, readCommitPicture } from '../api'
import { isPicture } from '../attachments'
import { CommentsContext } from '../comments'
import { useLoaded } from '../hooks'
import { describeError, fullTime, useTexts } from '../i18n'
import type { CommitKey } from './Commits'
import { CopyButton } from './CopyButton'
import { fileIcon, Icon } from './Icon'
import { DiffContent, Pictures } from './Preview'

type Props = { projectId: number; commit: CommitKey; title: string; refresh: number; missing: boolean }

/** What a commit says, and what it has changed. It never becomes another one. */
export function CommitView({ projectId, commit, title, refresh, missing }: Props) {
  const t = useTexts()
  const { repo, hash } = commit
  /** Read once, but tried again as long as it fails. */
  const read = useRef<CommitDetails>(undefined)
  const { value, error } = useLoaded(
    `${repo} ${hash}`,
    refresh,
    async () => (read.current ??= await readCommit(projectId, repo, hash)),
    0,
    missing,
  )
  return (
    <>
      {missing && !value && <p className="hint">{t.missingFolder}</p>}
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      {value && <Details projectId={projectId} repo={repo} title={title} details={value} missing={missing} />}
    </>
  )
}

function Details(props: { projectId: number; repo: string; title: string; details: CommitDetails; missing: boolean }) {
  const t = useTexts()
  const { details } = props
  const { hash, changes, total } = details
  /** The files whose changes are shown. */
  const [open, setOpen] = useState<string[]>([])
  const [subject, ...rest] = details.message.split('\n')
  const body = rest.join('\n').trim()
  return (
    <div className="commit-view">
      <h3>{subject || props.title}</h3>
      <div className="facts">
        <span>{details.author}</span>
        <span>{fullTime(details.at, t)}</span>
        <span className="hash">
          <code title={hash}>{hash.slice(0, 8)}</code>
          <CopyButton className="" label={t.copyHash} text={() => hash} />
        </span>
      </div>
      {body && <p className="prose">{body}</p>}
      <h4>
        {t.changedFiles} <span className="count">{total}</span>
      </h4>
      {details.parents.length > 1 && <p className="hint">{t.mergeCompared}</p>}
      {total > changes.length && <p className="hint">{t.filesCut(changes.length)}</p>}
      {total === 0 && <p className="hint">{t.commitEmpty}</p>}
      <ul className="changes">
        {changes.map((change) => {
          const { path, old_path, kind } = change
          const slash = path.lastIndexOf('/')
          const shown = open.includes(path)
          return (
            <li key={path}>
              <button
                className="row folder"
                title={old_path ? `${old_path} → ${path}` : path}
                aria-expanded={shown}
                onClick={() => setOpen(shown ? open.filter((one) => one !== path) : [...open, path])}
              >
                <span className="arrow">
                  <Icon name="chevron" size={12} />
                </span>
                <Icon name={fileIcon(path)} />
                <span className="name">{path.slice(slash + 1)}</span>
                <small>{path.slice(0, Math.max(slash, 0))}</small>
                <span className={`kind ${kind}`}>{t.kinds[kind]}</span>
              </button>
              {shown && <Change {...props} hash={hash} change={change} />}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

type ChangeProps = { projectId: number; repo: string; hash: string; change: FileChange; missing: boolean }

function Change({ projectId, repo, hash, change, missing }: ChangeProps) {
  const t = useTexts()
  const { path, old_path, kind } = change
  const { value, error } = useLoaded(
    path,
    0,
    async () => {
      if (!isPicture(path)) return { diff: await readCommitDiff(projectId, repo, hash, change) }
      return {
        before: kind === 'added' ? null : await readCommitPicture(projectId, repo, hash, old_path ?? path, true),
        after: kind === 'deleted' ? null : await readCommitPicture(projectId, repo, hash, path, false),
      }
    },
    0,
    missing,
  )
  return (
    <div className="commit-change">
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      {/* The lines are not those of today, so comments would end up in the wrong place. */}
      <CommentsContext value={null}>
        {value &&
          (value.diff ? (
            <DiffContent path={path} text={value.diff.text} truncated={value.diff.truncated} />
          ) : (
            <Pictures name={path} deleted={kind === 'deleted'} before={value.before} after={value.after} />
          ))}
      </CommentsContext>
    </div>
  )
}
