import type { FileChange, GitStatus, Project } from '../api'
import { describeError, useTexts } from '../i18n'
import { fileIcon, Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'

export function Changes(props: {
  project: Project
  status: { value?: GitStatus | null; error?: unknown }
  selected: string | undefined
  onOpen: (change: FileChange) => void
}) {
  const t = useTexts()
  const { value, error } = props.status
  const openMenu = useMenu()
  const pathItems = usePathItems()
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  if (value === undefined) return null
  if (value === null) return <p className="hint">{t.noRepo}</p>
  if (value.changes.length === 0) return <p className="hint">{t.noChanges}</p>
  return (
    <ul className="changes">
      {value.changes.map((change) => {
        const slash = change.path.lastIndexOf('/')
        return (
          <li key={`${change.kind} ${change.path}`}>
            <button
              className="row"
              title={change.old_path ? `${change.old_path} → ${change.path}` : change.path}
              aria-current={change.path === props.selected ? 'true' : undefined}
              onClick={() => props.onOpen(change)}
              onContextMenu={(e) =>
                openMenu(e, pathItems(props.project, change.path, change.kind !== 'deleted'))
              }
            >
              <Icon name={change.kind === 'repository' ? 'folder' : fileIcon(change.path)} />
              <span className="name">{change.path.slice(slash + 1)}</span>
              <small>{change.path.slice(0, Math.max(slash, 0))}</small>
              <span className={`kind ${change.kind}`}>{t.kinds[change.kind]}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
