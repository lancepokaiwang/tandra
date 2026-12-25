import { type KeyboardEvent, type PointerEvent, useState } from 'react'
import { type FileChange, openInVscode, type Project, readChanges } from '../api'
import { useLoaded, useRefresh } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { Changes } from './Changes'
import { FileTree } from './FileTree'
import { DiffView, FileView } from './Preview'
import { Terminals } from './Terminals'

type Shown = { type: 'file'; path: string } | { type: 'change'; change: FileChange }

export function ProjectView({ project, active }: { project: Project; active: boolean }) {
  const t = useTexts()
  const [tab, setTab] = useState<'files' | 'changes'>('files')
  const [shown, setShown] = useState<Shown>()
  const [error, setError] = useState<unknown>()
  const [height, setHeight] = useState(300)
  const [refresh, refreshNow] = useRefresh(active)
  const status = useLoaded(`${project.id}`, refresh, () => readChanges(project.id))
  const git = status.value

  const vscode = () => {
    setError(undefined)
    openInVscode(project.id).catch(setError)
  }

  const resize = (next: number) =>
    setHeight(Math.round(Math.max(120, Math.min(next, window.innerHeight - 220))))
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerHeight - e.clientY)
  }
  const arrows = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp') resize(height + 24)
    if (e.key === 'ArrowDown') resize(height - 24)
  }

  return (
    <section
      className="project-view"
      hidden={!active}
      style={{ gridTemplateRows: `auto minmax(0, 1fr) 5px ${height}px` }}
    >
      <header>
        <h2>{project.name}</h2>
        {git && <span className="branch">{git.branch ?? t.noBranch}</span>}
        <span className="path" title={project.path}>
          {project.path}
        </span>
        <button onClick={vscode}>{t.openInVscode}</button>
        {error !== undefined && (
          <p role="alert" className="error">
            {describeError(error, t)}
          </p>
        )}
      </header>
      <div className="work">
        <div className="browse">
          <div className="tabs">
            <button aria-pressed={tab === 'files'} onClick={() => setTab('files')}>
              {t.files}
            </button>
            <button aria-pressed={tab === 'changes'} onClick={() => setTab('changes')}>
              {t.changes}
              {git && git.changes.length > 0 && <span className="count">{git.changes.length}</span>}
            </button>
            <button
              className="refresh"
              aria-label={t.refresh}
              title={t.refresh}
              onClick={refreshNow}
            >
              ↻
            </button>
          </div>
          <div className="scroll" hidden={tab !== 'files'}>
            <FileTree
              projectId={project.id}
              refresh={refresh}
              selected={shown?.type === 'file' ? shown.path : undefined}
              onOpen={(path) => setShown({ type: 'file', path })}
            />
          </div>
          <div className="scroll" hidden={tab !== 'changes'}>
            <Changes
              status={status}
              selected={shown?.type === 'change' ? shown.change.path : undefined}
              onOpen={(change) => setShown({ type: 'change', change })}
            />
          </div>
        </div>
        <div className="preview">
          {!shown && <p className="hint">{t.chooseFile}</p>}
          {shown?.type === 'file' && (
            <FileView projectId={project.id} path={shown.path} refresh={refresh} />
          )}
          {shown?.type === 'change' && shown.change.kind === 'repository' && (
            <p className="hint">{t.nestedRepo}</p>
          )}
          {shown?.type === 'change' && shown.change.kind !== 'repository' && (
            <DiffView projectId={project.id} change={shown.change} refresh={refresh} />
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
      <Terminals projectId={project.id} active={active} />
    </section>
  )
}
