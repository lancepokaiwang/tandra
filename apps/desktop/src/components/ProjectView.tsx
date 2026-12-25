import { type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, useCallback, useEffect, useState } from 'react'
import { type Conversation, copyText, deleteConversation, type FileChange, listTasks, openInVscode, type Project, readChanges } from '../api'
import { useLoaded, useRefresh, useSlider } from '../hooks'
import { useTexts } from '../i18n'
import { BROWSE_WIDTH, type Settings, useSettings } from '../settings'
import { Changes } from './Changes'
import { Conversations, ConversationView, DeleteDialog } from './Conversations'
import { FileTree } from './FileTree'
import { Icon } from './Icon'
import { type MenuItem, useMenu, usePathItems } from './Menu'
import { DiffView, FileView } from './Preview'
import { Tasks, TaskView } from './Tasks'
import { Terminals } from './Terminals'

type Shown =
  | { type: 'file'; path: string }
  | { type: 'change'; change: FileChange }
  | { type: 'task'; id: number }
  | { type: 'conversation'; conversation: Conversation }

export function ProjectView(props: {
  project: Project
  active: boolean
  /** A task to show, chosen outside of this view. */
  target: { task: number } | undefined
  browse: boolean
  onSettings: (change: Partial<Settings>) => void
  onLive: (id: number, count: number) => void
  onError: (error: unknown) => void
}) {
  const { project, active, target, browse, onLive, onError } = props
  const t = useTexts()
  const [tab, setTab] = useState<'files' | 'changes' | 'tasks' | 'conversations'>('files')
  const [shown, setShown] = useState<Shown>()
  /** The conversation to go on with. A new object for each click. */
  const [resume, setResume] = useState<{ conversation: Conversation }>()
  /** Counts deletions, after which the list is read again. */
  const [removed, setRemoved] = useState(0)
  const [height, setHeight] = useState(300)
  /** The refresh icon turns once for each click. */
  const [turns, setTurns] = useState(0)
  const [refresh, refreshNow] = useRefresh(active)
  const status = useLoaded(`${project.id}`, refresh, () => readChanges(project.id))
  const git = status.value
  const tasks = useLoaded(`${project.id}`, refresh, () => listTasks(project.id))
  const openTasks = tasks.value?.filter((task) => task.status !== 'done').length ?? 0
  const shownTask = shown?.type === 'task' && tasks.value?.find((task) => task.id === shown.id)

  useEffect(() => {
    if (!target) return
    setTab('tasks')
    setShown({ type: 'task', id: target.task })
  }, [target])

  const live = useCallback((count: number) => onLive(project.id, count), [onLive, project.id])

  const slider = useSlider<HTMLDivElement>()
  const openMenu = useMenu()
  const pathItems = usePathItems()

  const vscode = () => {
    onError(undefined)
    openInVscode(project.id).catch(onError)
  }

  const previewMenu = (e: MouseEvent) => {
    if (!shown) return
    const text = getSelection()?.toString() ?? ''
    const copy: MenuItem = {
      label: t.copy,
      icon: 'copy',
      disabled: !text,
      run: () => copyText(text),
    }
    if (shown.type === 'task' || shown.type === 'conversation') return openMenu(e, [copy])
    const { path } = shown.type === 'file' ? shown : shown.change
    const exists = shown.type === 'file' || shown.change.kind !== 'deleted'
    openMenu(e, [copy, ...pathItems(project, path, exists)])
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

  const { browseWidth } = useSettings()
  /** The width while the edge is being dragged. It is saved at the end. */
  const [dragged, setDragged] = useState<number>()
  const width = dragged ?? browseWidth
  const fit = (next: number) =>
    Math.round(
      Math.max(BROWSE_WIDTH.min, Math.min(next, BROWSE_WIDTH.max, window.innerWidth * 0.6)),
    )
  const dragWidth = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const { left } = e.currentTarget.parentElement!.getBoundingClientRect()
    setDragged(fit(e.clientX - left - 4))
  }
  const dropWidth = () => {
    if (dragged !== undefined) props.onSettings({ browseWidth: dragged })
    setDragged(undefined)
  }
  const widthKeys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') props.onSettings({ browseWidth: fit(width - 24) })
    if (e.key === 'ArrowRight') props.onSettings({ browseWidth: fit(width + 24) })
  }

  /** The conversation that the user may want to delete. */
  const [doomed, setDoomed] = useState<Conversation>()
  const remove = async (c: Conversation) => {
    onError(undefined)
    try {
      await deleteConversation(project.id, c)
      setShown((now) =>
        now?.type === 'conversation' && now.conversation.id === c.id ? undefined : now,
      )
    } catch (error) {
      onError(error)
    }
    setRemoved((n) => n + 1)
  }

  const toggle = browse ? t.collapseBrowse : t.expandBrowse

  return (
    <section
      className="project-view"
      hidden={!active}
      style={{ gridTemplateRows: `auto minmax(0, 1fr) 8px ${height}px` }}
    >
      <header>
        <button
          className="ghost"
          aria-label={toggle}
          title={toggle}
          onClick={() => props.onSettings({ browse: !browse })}
        >
          <Icon name="panel" />
        </button>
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
      <div
        className={`work ${browse ? '' : 'folded'} ${dragged === undefined ? '' : 'dragged'}`}
        style={{ '--browse': `${width}px` } as CSSProperties}
      >
        <div className="browse panel" inert={!browse}>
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
              aria-pressed={tab === 'tasks'}
              data-current={tab === 'tasks' ? '' : undefined}
              onClick={() => setTab('tasks')}
            >
              {t.tasks}
              {openTasks > 0 && (
                <span className="count" key={openTasks}>
                  {openTasks}
                </span>
              )}
            </button>
            <button
              aria-pressed={tab === 'conversations'}
              data-current={tab === 'conversations' ? '' : undefined}
              onClick={() => setTab('conversations')}
            >
              {t.conversations}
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
          <div className="scroll" hidden={tab !== 'tasks'}>
            <Tasks
              tasks={tasks}
              selected={shown?.type === 'task' ? shown.id : undefined}
              onOpen={(id) => setShown({ type: 'task', id })}
            />
          </div>
          {tab === 'conversations' && (
            <div className="scroll">
              <Conversations
                projectId={project.id}
                refresh={refresh}
                asked={turns + removed}
                onResume={(conversation) => setResume({ conversation })}
                onDelete={setDoomed}
                onOrder={(conversationOrder) => props.onSettings({ conversationOrder })}
                selected={shown?.type === 'conversation' ? shown.conversation : undefined}
                onOpen={(conversation) => setShown({ type: 'conversation', conversation })}
              />
            </div>
          )}
        </div>
        <div
          className="splitter upright"
          role="separator"
          aria-orientation="vertical"
          aria-label={t.resizeBrowse}
          aria-valuemin={BROWSE_WIDTH.min}
          aria-valuemax={BROWSE_WIDTH.max}
          aria-valuenow={width}
          tabIndex={0}
          hidden={!browse}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={dragWidth}
          onLostPointerCapture={dropWidth}
          onDoubleClick={() => props.onSettings({ browseWidth: BROWSE_WIDTH.normal })}
          onKeyDown={widthKeys}
        />
        <div className="preview panel" onContextMenu={previewMenu}>
          {!shown && (
            <div className="blank">
              <Icon name="file" size={40} />
              <p>{t.chooseFile}</p>
            </div>
          )}
          {shownTask && <TaskView key={shownTask.id} task={shownTask} />}
          {shown?.type === 'conversation' && (
            <ConversationView
              key={shown.conversation.id}
              conversation={shown.conversation}
              onResume={(conversation) => setResume({ conversation })}
            />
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
      <Terminals projectId={project.id} active={active} resume={resume} onLive={live} />
      {doomed && (
        <DeleteDialog
          conversation={doomed}
          onDelete={() => remove(doomed)}
          onClose={() => setDoomed(undefined)}
        />
      )}
    </section>
  )
}
