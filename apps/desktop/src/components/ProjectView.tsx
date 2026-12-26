import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AGENTS, type Local, type Now, takeOver, writeHandoff } from '../agents'
import {
  type Conversation,
  deleteConversation,
  listTasks,
  openInVscode,
  type Project,
  readChanges,
  type Subscription,
  type Task,
} from '../api'
import { Chats } from '../chats'
import { useLoaded, useRefresh, useSlider } from '../hooks'
import { useTexts } from '../i18n'
import { EMPTY, forget, keep, keyOf, open, type Panes, show as front, type Shown } from '../panes'
import { BROWSE_WIDTH, PREVIEW_MIN, type Settings, useSettings } from '../settings'
import { Changes } from './Changes'
import { Conversations, DeleteDialog } from './Conversations'
import { Editor } from './Editor'
import { FileTree } from './FileTree'
import { Icon } from './Icon'
import { useMenu, usePathItems } from './Menu'
import { type AllPulls, PullList } from './Pulls'
import { Tasks } from './Tasks'
import { Terminals } from './Terminals'

/** Enough for the start of a chat with each agent, and to hand a task over. */
const WORK_MIN = 215
const TERMINALS_MIN = 120
const SPLITTER = 8

export function ProjectView(props: {
  project: Project
  active: boolean
  /** A task or an agent to show, chosen outside of this view. */
  target: { task: number } | { agent: Now } | undefined
  /** Of all projects. */
  agents: Now[]
  pulls: AllPulls
  browse: boolean
  onSettings: (change: Partial<Settings>) => void
  onLive: (id: number, count: number) => void
  onLocal: (id: number, now: Local[]) => void
  onError: (error: unknown) => void
  /** Looks again whether the folders of the projects are there. */
  onCheck: () => Promise<void>
}) {
  const { project, active, target, browse, onLive, onLocal, onError, onCheck } = props
  const { exists } = project
  /** For what goes on while the folder disappears. */
  const there = useRef(exists)
  there.current = exists
  const t = useTexts()
  const [tab, setTab] = useState<'files' | 'changes' | 'tasks' | 'conversations' | 'pulls'>('files')
  const [shownIn, setPanes] = useState<Panes>(EMPTY)
  const { groups, focus } = shownIn
  const pulls = props.pulls.answers[project.id]
  const openPulls = pulls?.value?.pulls.length ?? 0
  /** What is in front on the side that is in use. */
  const shown = groups[focus]?.tabs.find((tab) => tab.key === groups[focus]!.current)?.item
  const show = (item: Shown) => setPanes((p) => open(p, item))
  const [chats] = useState(() => new Chats(project.id))
  const working = useSyncExternalStore(chats.subscribe, chats.working)
  const [running, setRunning] = useState(0)
  /** Conversations that go on in a terminal: the tool and the id. */
  const [inTerminals, setInTerminals] = useState<string[]>([])
  const lastChat = useRef(0)
  const newChat = (tool: Subscription, message?: string) => {
    const item: Shown = { type: 'chat', tool, number: ++lastChat.current }
    if (message) {
      chats.open(keyOf(item), tool, null)
      chats.send(keyOf(item), message, 'start')
    }
    setPanes((p) => open(p, item, true))
  }
  const handOver = (task: Task, to: Subscription) => newChat(to, takeOver(task, to, t.languageName))
  /** The agent of a chat writes down where it is, and then the next one starts. */
  const passing = useRef(new Set<string>())
  const passOn = async (key: string, from: Subscription, to: Subscription) => {
    if (passing.current.has(key)) return
    passing.current.add(key)
    const request = crypto.randomUUID()
    const handoffs = async () =>
      (await listTasks(project.id)).filter(({ latest_handoff: last }) => last?.from === AGENTS[from] && last.to === AGENTS[to])
    try {
      const known = (await handoffs()).map((task) => task.latest_handoff!.id)
      chats.send(key, writeHandoff(from, to, request, t.languageName), 'tandra')
      const state = await chats.rest(key)
      if (!state || state.closed || state.stopped || state.error !== undefined) return
      const fresh = (await handoffs()).filter((task) => !known.includes(task.latest_handoff!.id))
      const mine = fresh.find((task) => task.latest_handoff!.request === request)
      if (mine && there.current) handOver(mine, to)
      // It waits there until the folder is back.
      else if (mine) chats.offer(key, { to, tasks: [mine] })
      // Another chat can have written them, so the user has to know.
      else if (fresh.length > 0) chats.offer(key, { to, tasks: fresh })
      else chats.report(key, t.noHandoff(t.programs[from], t.programs[to]))
    } catch (error) {
      chats.report(key, error)
    } finally {
      passing.current.delete(key)
    }
  }
  /** Without a task, nobody takes over. */
  const choose = (key: string, task?: Task) => {
    const offer = chats.takeOffer(key)
    if (offer && task) handOver(task, offer.to)
  }
  const now = useSyncExternalStore(chats.subscribe, chats.now)
  /** The programs in terminals that need an answer, as JSON. */
  const [blocked, setBlocked] = useState('[]')
  const tellBlocked = useCallback((programs: Local[]) => setBlocked(JSON.stringify(programs)), [])
  useEffect(() => {
    onLocal(project.id, [...JSON.parse(now), ...JSON.parse(blocked)] as Local[])
  }, [now, onLocal, project.id, blocked])
  /** Where the conversation is shown: the tab of a chat that began it, too. */
  const itemOf = (c: Conversation): Shown => {
    const key = chats.find(c.tool, c.id)
    const tabs = groups.flatMap((group) => group.tabs)
    return tabs.find((tab) => tab.key === key)?.item ?? { type: 'conversation', conversation: c }
  }
  const chat = shown?.type === 'chat' || shown?.type === 'conversation' ? keyOf(shown) : ''
  const conversation = useSyncExternalStore(
    chats.subscribe,
    () => chats.state(chat)?.conversation ?? undefined,
  )
  useEffect(
    () => chats.keepOnly(shownIn.groups.flatMap((group) => group.tabs.map((tab) => tab.key))),
    [chats, shownIn],
  )
  useEffect(() => () => chats.keepOnly([]), [chats])
  /** The conversation to go on with. A new object for each click. */
  const [resume, setResume] = useState<{ conversation: Conversation }>()
  /** Counts deletions, after which the list is read again. */
  const [removed, setRemoved] = useState(0)
  /** Deleted conversations. A list that was being read may still have them. */
  const [gone, setGone] = useState<string[]>([])
  const [height, setHeight] = useState(300)
  /** The refresh icon turns once for each click. */
  const [turns, setTurns] = useState(0)
  const [refresh, refreshNow] = useRefresh(active)
  /** Files are not read while the folder is missing. */
  const files = useRef(refresh)
  if (exists) files.current = refresh
  const status = useLoaded(`${project.id}`, files.current, () => readChanges(project.id))
  const git = status.value
  // The list of projects is read less often, so this notices it first.
  useEffect(() => {
    if (status.error !== undefined && there.current) onCheck()
  }, [onCheck, status.error])
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    if (!exists) return () => refreshNow()
    setChecked(false)
  }, [exists, refreshNow])
  const tasks = useLoaded(`${project.id}`, refresh, () => listTasks(project.id))
  const openTasks = tasks.value?.filter((task) => task.status !== 'done').length ?? 0

  useEffect(() => {
    if (!target) return
    if ('agent' in target) {
      setTab('conversations')
      const { chat } = target.agent
      setPanes((p) => {
        const at = p.groups.findIndex((group) => group.tabs.some((tab) => tab.key === chat))
        return chat && at >= 0 ? front(p, at, chat) : p
      })
      return
    }
    setTab('tasks')
    setPanes((p) => open(p, { type: 'task', id: target.task }))
  }, [target])

  const live = running + working
  useEffect(() => onLive(project.id, live), [onLive, project.id, live])

  const slider = useSlider<HTMLDivElement>()
  const openMenu = useMenu()
  const pathItems = usePathItems()

  const vscode = () => {
    onError(undefined)
    openInVscode(project.id).catch(onError)
  }

  const work = useRef<HTMLDivElement>(null)
  /** What there is on the screen. 0 until it is known. */
  const [room, setRoom] = useState({ width: 0, terminals: 0 })
  useLayoutEffect(() => {
    const area = work.current!
    const terminals = area.parentElement!.querySelector<HTMLElement>(':scope > .terminals')!
    const measure = () => {
      // A hidden project has no size, and keeps the one it had.
      if (area.offsetWidth === 0) return
      const next = { width: area.offsetWidth, terminals: terminals.offsetHeight }
      setRoom((old) => (old.width === next.width && old.terminals === next.terminals ? old : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    observer.observe(terminals)
    return () => observer.disconnect()
  }, [])

  /** A small window can show less than the height that was chosen. */
  const shownHeight = Math.min(height, room.terminals || height)
  const resize = (next: number) => {
    // There is no more room, and the choice counts again in a larger window.
    if (next > shownHeight && shownHeight < height) return
    setHeight(Math.round(Math.max(TERMINALS_MIN, Math.min(next, window.innerHeight - 220))))
  }
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerHeight - e.clientY - 8)
  }
  const arrows = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp') resize(shownHeight + 24)
    if (e.key === 'ArrowDown') resize(shownHeight - 24)
  }

  const { browseWidth } = useSettings()
  /** The width while the edge is being dragged. It is saved at the end. */
  const [dragged, setDragged] = useState<number>()
  const widest = room.width
    ? Math.max(BROWSE_WIDTH.min, Math.min(BROWSE_WIDTH.max, room.width - SPLITTER - PREVIEW_MIN))
    : BROWSE_WIDTH.max
  const fit = (next: number) => Math.round(Math.max(BROWSE_WIDTH.min, Math.min(next, widest)))
  /** The saved width stays as it is while there is no room for it. */
  const settled = fit(browseWidth)
  const width = dragged === undefined ? settled : fit(dragged)
  const saveWidth = (next: number) => {
    if (next !== settled) props.onSettings({ browseWidth: next })
  }
  const dragWidth = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const { left } = e.currentTarget.parentElement!.getBoundingClientRect()
    setDragged(fit(e.clientX - left - 4))
  }
  const dropWidth = () => {
    if (dragged !== undefined) saveWidth(width)
    setDragged(undefined)
  }
  const widthKeys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') saveWidth(fit(width - 24))
    if (e.key === 'ArrowRight') saveWidth(fit(width + 24))
  }

  /** The conversation that the user may want to delete. */
  const [doomed, setDoomed] = useState<Conversation>()
  const remove = async (c: Conversation) => {
    onError(undefined)
    const item = itemOf(c)
    try {
      await chats.close(keyOf(item))
      await deleteConversation(project.id, c)
      setPanes((p) => forget(p, item))
      setGone((all) => [...all, keyOf({ type: 'conversation', conversation: c })])
    } catch (error) {
      onError(error)
      if (groups.some((group) => group.tabs.some((tab) => tab.key === keyOf(item)))) {
        chats.open(keyOf(item), c.tool, c.id)
      }
    }
    setRemoved((n) => n + 1)
  }

  const toggle = browse ? t.collapseBrowse : t.expandBrowse

  return (
    <section
      className="project-view"
      hidden={!active}
      style={{
        gridTemplateRows: `auto ${exists ? '' : 'auto '}minmax(${WORK_MIN}px, 1fr) ${SPLITTER}px minmax(${TERMINALS_MIN}px, ${height}px)`,
      }}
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
        <div className="open-in">
          <button disabled={!exists} onClick={vscode}>
            <Icon name="vscode" />
            {t.openInVscode}
          </button>
          <button
            aria-label={t.openOther}
            title={t.openOther}
            aria-haspopup="menu"
            onClick={(e) => openMenu(e, pathItems(project))}
          >
            <Icon name="down" size={13} />
          </button>
        </div>
      </header>
      {!exists && (
        <div className="error banner missing-folder">
          <p role="alert">
            {t.folderGone(project.path)} <span>{t.folderGoneHint}</span>
          </p>
          <span role="status">{checked && t.stillGone}</span>
          <button
            onClick={() => {
              setChecked(false)
              onCheck().then(() => setChecked(true))
            }}
          >
            <Icon name="refresh" size={14} />
            {t.retry}
          </button>
        </div>
      )}
      <div
        ref={work}
        className={`work ${browse ? '' : 'folded'} ${dragged === undefined ? '' : 'dragged'}`}
        style={{ '--browse': `${width}px` } as CSSProperties}
      >
        <div
          className="browse panel"
          inert={!browse}
          // The first click has opened it already.
          onDoubleClick={(e) => {
            if (!(e.target as Element).closest('.row[aria-current]')) return
            setPanes((p) => keep(p, p.focus, p.groups[p.focus]?.current ?? ''))
          }}
        >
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
              aria-pressed={tab === 'pulls'}
              data-current={tab === 'pulls' ? '' : undefined}
              onClick={() => setTab('pulls')}
            >
              {t.pulls}
              {openPulls > 0 && (
                <span className="count" key={openPulls}>
                  {openPulls}
                </span>
              )}
            </button>
            <button
              className="refresh"
              aria-label={t.refresh}
              title={t.refresh}
              onClick={() => {
                refreshNow()
                props.pulls.ask(project.id)
                setTurns(turns + 1)
              }}
            >
              <span style={{ rotate: `${turns}turn` }}>
                <Icon name="refresh" />
              </span>
            </button>
          </div>
          <div className="scroll" hidden={tab !== 'files' || !exists}>
            <FileTree
              project={project}
              refresh={files.current}
              selected={shown?.type === 'file' ? shown.path : undefined}
              onOpen={(path) => show({ type: 'file', path })}
            />
          </div>
          <div className="scroll" hidden={tab !== 'changes' || !exists}>
            <Changes
              project={project}
              status={status}
              selected={shown?.type === 'change' ? shown.change.path : undefined}
              onOpen={(change) => show({ type: 'change', change })}
            />
          </div>
          {!exists && (tab === 'files' || tab === 'changes') && <p className="hint">{t.missingFolder}</p>}
          <div className="scroll" hidden={tab !== 'tasks'}>
            <Tasks
              tasks={tasks}
              selected={shown?.type === 'task' ? shown.id : undefined}
              onOpen={(id) => show({ type: 'task', id })}
            />
          </div>
          <div className="scroll" hidden={tab !== 'pulls'}>
            <PullList answer={pulls} />
          </div>
          {tab === 'conversations' && (
            <div className="scroll">
              <Conversations
                gone={gone}
                exists={exists}
                isOpen={(c) =>
                  inTerminals.includes(`${c.tool} ${c.id}`) ||
                  groups.some((group) => group.tabs.some((tab) => tab.key === keyOf(itemOf(c))))
                }
                agents={props.agents.filter((agent) => agent.project_id === project.id)}
                projectId={project.id}
                refresh={refresh}
                asked={turns + removed}
                onResume={(conversation) => {
                  // Two programs in the same conversation would get in each other's way.
                  const item = itemOf(conversation)
                  chats.close(keyOf(item)).then(() => setResume({ conversation }))
                  setPanes((p) => forget(p, item))
                }}
                onDelete={setDoomed}
                onOrder={(conversationOrder) => props.onSettings({ conversationOrder })}
                selected={conversation}
                onOpen={(c) => {
                  // It comes to the front there instead.
                  if (inTerminals.includes(`${c.tool} ${c.id}`)) setResume({ conversation: c })
                  else show(itemOf(c))
                }}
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
          aria-valuemax={widest}
          aria-valuenow={width}
          tabIndex={0}
          hidden={!browse}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={dragWidth}
          onLostPointerCapture={dropWidth}
          onDoubleClick={() => props.onSettings({ browseWidth: BROWSE_WIDTH.normal })}
          onKeyDown={widthKeys}
        />
        <Editor
          project={project}
          panes={shownIn}
          onChange={setPanes}
          refresh={refresh}
          tasks={tasks.value}
          chats={chats}
          onChat={(tool) => newChat(tool)}
          onHandOver={handOver}
          onPassOn={passOn}
          onChoose={choose}
        />
      </div>
      <div
        className="splitter"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t.resizeTerminals}
        aria-valuenow={shownHeight}
        tabIndex={0}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={drag}
        onKeyDown={arrows}
      />
      <Terminals projectId={project.id} missing={!exists} active={active} resume={resume} onLive={setRunning} onConversations={setInTerminals} onBlocked={tellBlocked} />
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
