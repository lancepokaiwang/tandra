import { useState } from 'react'
import { type Entry, listDir } from '../api'
import { useLoaded } from '../hooks'
import { describeError, useTexts } from '../i18n'

type Shared = {
  projectId: number
  refresh: number
  selected: string | undefined
  onOpen: (path: string) => void
}

export function FileTree(props: Shared) {
  return <Folder {...props} path="" />
}

function Folder({ path, ...shared }: Shared & { path: string }) {
  const t = useTexts()
  const { value, error } = useLoaded(path, shared.refresh, () => listDir(shared.projectId, path))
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
          {entry.is_dir ? (
            <FolderRow entry={entry} {...shared} />
          ) : (
            <button
              className="row"
              title={entry.name}
              aria-current={entry.path === shared.selected ? 'true' : undefined}
              onClick={() => shared.onOpen(entry.path)}
            >
              <span className="arrow" />
              {entry.name}
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

function FolderRow({ entry, ...shared }: Shared & { entry: Entry }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        className="row folder"
        title={entry.name}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="arrow" aria-hidden="true" />
        {entry.name}
      </button>
      {open && <Folder {...shared} path={entry.path} />}
    </>
  )
}
