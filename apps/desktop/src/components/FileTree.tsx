import { type ReactNode, useEffect, useState } from 'react'
import { type Entry, listDir, type Project } from '../api'
import { useLoaded } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { fileIcon, Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'

type Shared = {
  project: Project
  refresh: number
  selected: string | undefined
  onOpen: (path: string) => void
}

/** How long a folder takes to close. The same as in the styles. */
const CLOSE_MS = 180

export function FileTree(props: Shared) {
  return <Folder {...props} path="" />
}

function Folder({ path, ...shared }: Shared & { path: string }) {
  const t = useTexts()
  const { value, error } = useLoaded(path, shared.refresh, () => listDir(shared.project.id, path))
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  if (value?.length === 0) return <p className="empty">{t.emptyFolder}</p>
  return (
    <ul className="tree">
      {value?.map((entry) => (
        <li key={entry.path}>
          <EntryRow entry={entry} {...shared} />
        </li>
      ))}
    </ul>
  )
}

function EntryRow({ entry, ...shared }: Shared & { entry: Entry }) {
  const [open, setOpen] = useState(false)
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const menu = (e: React.MouseEvent) => openMenu(e, pathItems(shared.project, entry.path, true, entry.is_dir))
  if (!entry.is_dir) {
    return (
      <button
        className="row"
        title={entry.name}
        aria-current={entry.path === shared.selected ? 'true' : undefined}
        onClick={() => shared.onOpen(entry.path)}
        onContextMenu={menu}
      >
        <span className="arrow" />
        <Icon name={fileIcon(entry.name)} />
        <span className="name">{entry.name}</span>
      </button>
    )
  }
  return (
    <>
      <button
        className="row folder"
        title={entry.name}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onContextMenu={menu}
      >
        <span className="arrow">
          <Icon name="chevron" size={12} />
        </span>
        <Icon name={open ? 'folderOpen' : 'folder'} />
        <span className="name">{entry.name}</span>
      </button>
      <Collapse open={open}>
        <Folder {...shared} path={entry.path} />
      </Collapse>
    </>
  )
}

/** Keeps the content for a moment after closing, so that it can fold up. */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [present, setPresent] = useState(open)
  useEffect(() => {
    if (open) return setPresent(true)
    const timer = setTimeout(() => setPresent(false), CLOSE_MS)
    return () => clearTimeout(timer)
  }, [open])
  if (!open && !present) return null
  return (
    <div className={open ? 'collapse' : 'collapse closing'} inert={!open}>
      <div>{children}</div>
    </div>
  )
}
