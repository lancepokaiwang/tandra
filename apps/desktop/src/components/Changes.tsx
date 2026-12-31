import { useRef } from 'react'
import type { Commit, FileChange, Project, Repository } from '../api'
import { describeError, useTexts } from '../i18n'
import { CommitHistory, type CommitKey, type HistoryChoice } from './Commits'
import { fileIcon, Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'

export function Changes(props: {
  project: Project
  status: { value?: Repository[]; error?: unknown }
  /** The path of the change that is open. */
  selected: string | undefined
  onOpen: (change: FileChange) => void
  visible: boolean
  refresh: number
  /** The commit that is open. */
  commit: CommitKey | undefined
  onCommit: (repo: string, commit: Commit) => void
}) {
  const t = useTexts()
  const { value, error } = props.status
  const chosen = useRef(new Map<string, HistoryChoice>())
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  if (value === undefined) return null
  if (value.length === 0) return <p className="hint">{t.noRepo}</p>
  const [only] = value
  const single = value.length === 1
  const history = ({ path }: Repository, label: string) => (
    <CommitHistory
      project={props.project}
      repo={path}
      label={label}
      open={single}
      chosen={chosen.current}
      visible={props.visible}
      refresh={props.refresh}
      selected={props.commit}
      onOpen={(commit) => props.onCommit(path, commit)}
    />
  )
  if (single && only!.path === '' && !only!.error) {
    return (
      <>
        <List {...props} repo={only!} />
        {history(only!, t.commitHistory)}
      </>
    )
  }
  return value.map((repo) => {
    const name = repo.path || t.thisProject
    return (
      <section key={repo.path} className="repository" aria-label={t.repoChanges(name)}>
        <h4 title={repo.path || props.project.path}>
          <span className="name">{name}</span>
          <span className="branch">
            <Icon name="branch" size={12} />
            {repo.branch ?? t.noBranch}
          </span>
          <span className="count">{repo.changes.length}</span>
        </h4>
        {repo.error ? (
          <p role="alert" className="error">
            {t.errors.git(repo.error)}
          </p>
        ) : (
          <>
            <List {...props} repo={repo} />
            {history(repo, t.historyOf(name))}
          </>
        )}
      </section>
    )
  })
}

function List(props: { project: Project; repo: Repository; selected: string | undefined; onOpen: (change: FileChange) => void }) {
  const t = useTexts()
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const { repo } = props
  if (repo.changes.length === 0) return <p className="hint">{t.noChanges}</p>
  return (
    <ul className="changes">
      {repo.changes.map((change) => {
        const { path } = change
        const slash = path.lastIndexOf('/')
        // The heading names the repository already.
        const start = repo.path === '' ? 0 : repo.path.length + 1
        return (
          <li key={`${change.kind} ${path}`}>
            <button
              className="row"
              title={change.old_path ? `${change.old_path} → ${path}` : path}
              aria-current={path === props.selected ? 'true' : undefined}
              onClick={() => props.onOpen(change)}
              onContextMenu={(e) => openMenu(e, pathItems(props.project, path, change.kind !== 'deleted'))}
            >
              <Icon name={change.kind === 'repository' ? 'folder' : fileIcon(path)} />
              <span className="name">{path.slice(slash + 1)}</span>
              <small>{path.slice(start, Math.max(slash, start))}</small>
              <span className={`kind ${change.kind}`}>{t.kinds[change.kind]}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
