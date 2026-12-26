import { useState } from 'react'
import { listFiles, type Project } from '../api'
import { useLoaded } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { search } from '../mentions'
import { FileTree } from './FileTree'
import { Filter } from './Filter'
import { fileIcon, Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'

/** Reading all names takes longer than reading one folder. */
const EVERY = 10

/** The tree of the files, or those that have the name that the user looks for. */
export function FileSearch(props: { project: Project; refresh: number; selected: string | undefined; onOpen: (path: string) => void }) {
  const t = useTexts()
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const [wanted, setWanted] = useState('')
  const query = wanted.trim()
  const { project } = props
  const files = useLoaded(`${project.id}`, Math.floor(props.refresh / EVERY), () => listFiles(project.id), 0, !query)
  const found = query && files.value ? search(files.value, query, 100) : []
  return (
    <>
      <Filter label={t.filterFiles} value={wanted} onChange={setWanted} />
      <div hidden={!!query}>
        <FileTree {...props} />
      </div>
      {query && files.error !== undefined && (
        <p role="alert" className="error">
          {describeError(files.error, t)}
        </p>
      )}
      {query && files.value && found.length === 0 && <p className="empty">{t.nothingFound}</p>}
      {found.length > 0 && (
        <ul className="tree found">
          {found.map((path) => {
            const name = path.slice(path.lastIndexOf('/') + 1)
            return (
              <li key={path}>
                <button
                  className="row"
                  title={path}
                  aria-current={path === props.selected ? 'true' : undefined}
                  onClick={() => props.onOpen(path)}
                  onContextMenu={(e) => openMenu(e, pathItems(project, path, true, false))}
                >
                  <Icon name={fileIcon(name)} />
                  <span className="name">{name}</span>
                  <small className="where">{path.slice(0, -name.length - 1)}</small>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
