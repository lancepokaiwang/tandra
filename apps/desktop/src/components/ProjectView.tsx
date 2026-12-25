import { type KeyboardEvent, type MouseEvent, type PointerEvent, useCallback, useState } from 'react'
import { copyText, type FileChange, openInVscode, type Project, readChanges } from '../api'
import { useLoaded, useRefresh, useSlider } from '../hooks'
import { useTexts } from '../i18n'
import { Changes } from './Changes'
import { FileTree } from './FileTree'
import { Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'
import { DiffView, FileView } from './Preview'
import { Terminals } from './Terminals'

type Shown = { type: 'file'; path: string } | { type: 'change'; change: FileChange }

export function ProjectView(props: {
  project: Project
  active: boolean
  onLive: (id: number, count: number) => void
  onError: (error: unknown) => void
}) {
  const { project, active, onLive, onError } = props
  const t = useTexts()
  const [tab, setTab] = useState<'files' | 'changes'>('files')
  const [shown, setShown] = useState<Shown>()
  const [height, setHeight] = useState(300)
  /** The refresh icon turns once for each click. */
  const [turns, setTurns] = useState(0)
  const [refresh, refreshNow] = useRefresh(active)
  const status = useLoaded(`${project.id}`, refresh, () => readChanges(project.id))
  const git = status.value
  const live = useCallback((count: number) => onLive(project.id, count), [onLive, project.id])

  const slider = useSlider<HTMLDivElement>()
  const openMenu = useMenu()
  const pathItems = usePathItems()

  const vscode = () => {
    onError(undefined)
    openInVscode(project.id).catch(onError)
  }

  const shownPath = shown?.type === 'file' ? shown.path : shown?.change.path
  const previewMenu = (e: MouseEvent) => {
    if (!shown || shownPath === undefined) return
    const text = getSelection()?.toString() ?? ''
    const exists = shown.type === 'file' || shown.change.kind !== 'deleted'
    openMenu(e, [
      { label: t.copy, icon: 'copy', disabled: !text, run: () => copyText(text) },
      ...pathItems(project, shownPath, exists),
    ])
  }

  const resize = (next: number) =>
    setHeight(Math.round(Math.max(120, Math.min(next, window.innerHeight - 220))))
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerHeight - e.clientY - 8)
  }
  const arrows = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp') resize(height + 24)
    if (e.key === 'ArrowDown') resize(height - 24)
  }

  return (
    <section
      className="project-view"
      hidden={!active}
      style={{ gridTemplateRows: `auto minmax(0, 1fr) 8px ${height}px` }}
    >
      <header>
        <h2>{project.name}</h2>
        {git && (
          <span className="branch">
            <Icon name="branch" size={13} />
            {git.branch ?? t.noBranch}
          </span>
        )}
        <span className="path" title={project.path}>
          {project.path}
        </span>
        <button onClick={vscode}>
          <Icon name="external" />
          {t.openInVscode}
        </button>
      </header>
      <div className="work">
        <div className="browse panel">
          <div className="tabs slide" ref={slider}>
            <button
              aria-pressed={tab === 'files'}
              data-current={tab === 'files' ? '' : undefined}
              onClick={() => setTab('files')}
            >
              {t.files}
            </button>
            <button
              aria-pressed={tab === 'changes'}
              data-current={tab === 'changes' ? '' : undefined}
              onClick={() => setTab('changes')}
            >
              {t.changes}
              {git && git.changes.length > 0 && (
                <span className="count" key={git.changes.length}>
                  {git.changes.length}
                </span>
              )}
            </button>
            <button
              className="refresh"
              aria-label={t.refresh}
              title={t.refresh}
              onClick={() => {
                refreshNow()
                setTurns(turns + 1)
              }}
            >
              <span style={{ rotate: `${turns}turn` }}>
                <Icon name="refresh" />
              </span>
            </button>
          </div>
          <div className="scroll" hidden={tab !== 'files'}>
            <FileTree
              project={project}
              refresh={refresh}
              selected={shown?.type === 'file' ? shown.path : undefined}
              onOpen={(path) => setShown({ type: 'file', path })}
            />
          </div>
          <div className="scroll" hidden={tab !== 'changes'}>
            <Changes
              project={project}
              status={status}
              selected={shown?.type === 'change' ? shown.change.path : undefined}
              onOpen={(change) => setShown({ type: 'change', change })}
            />
          </div>
        </div>
        <div className="preview panel" onContextMenu={previewMenu}>
          {!shown && (
            <div className="blank">
              <Icon name="file" size={40} />
              <p>{t.chooseFile}</p>
            </div>
          )}
          {shown?.type === 'file' && (
            <FileView key={shown.path} projectId={project.id} path={shown.path} refresh={refresh} />
          )}
          {shown?.type === 'change' && shown.change.kind === 'repository' && (
            <p className="hint">{t.nestedRepo}</p>
          )}
          {shown?.type === 'change' && shown.change.kind !== 'repository' && (
            <DiffView key={shown.change.path} projectId={project.id} change={shown.change} refresh={refresh} />
          )}
        </div>
      </div>
      <div
        className="splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t.resizeTerminals}
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={drag}
        onKeyDown={arrows}
      />
      <Terminals projectId={project.id} active={active} onLive={live} />
    </section>
  )
}
