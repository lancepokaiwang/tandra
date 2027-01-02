import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { Local } from '../agents'
import {
  type Claimed,
  copyText,
  type FileChange,
  type Project,
  type Subscription,
  type Task,
} from '../api'
import { type Chats, type From, goesOn, isWorking, titleOf } from '../chats'
import type { Drafts } from '../drafts'
import { type Texts, useTexts } from '../i18n'
import * as panes from '../panes'
import { nameIn, type Settings, useSettings } from '../settings'
import type { Panes, Shown, Tab } from '../panes'
import { AgentState } from './Agents'
import { Broken } from './Broken'
import { ChatView, type Restart } from './Chat'
import { CommitView } from './CommitView'
import { ImportFirst } from './Conversations'
import { LeaveChatDialog, UnsavedDialog } from './Dialogs'
import { fileIcon, Icon, type IconName } from './Icon'
import { type MenuItem, useMenu, usePathItems } from './Menu'
import { NewChatButton } from './NewChat'
import { DiffView, FileView, type Step } from './Preview'
import type { DispatchAct } from './Dispatch'
import { closesTab, nextTab, tabIds } from './tablist'
import { type ChatOfTask, TaskView } from './Tasks'

type Props = {
  project: Project
  panes: Panes
  onChange: (change: (panes: Panes) => Panes) => void
  refresh: number
  /** The same for the changes, which are read less often. */
  changesRefresh: number
  tasks: Task[] | undefined
  /** The files with changes, in the order of the list. */
  changes: FileChange[]
  /** The dispatches that this window runs in the project. */
  runs: Claimed[]
  /** The chat of a run, once it is started. */
  chatOf: (dispatch: number) => string | undefined
  chats: Chats
  /** The files that were changed but not saved. */
  drafts: Drafts
  /** Lets the chats go on after their tabs are closed. */
  onBehind: (items: Shown[]) => void
  /** Starts a new chat. */
  onChat: (tool: Subscription) => void
  /** Starts another agent with a task. */
  onHandOver: (task: Task, to: Subscription) => void
  onAct: (task: Task, act: DispatchAct) => void
  chatsOfTask: (task: Task) => ChatOfTask[]
  /** The number of the task that a chat works on. */
  taskOfChat: (item: Shown) => number | undefined
  onTask: (id: number) => void
  /** The agent of a chat writes a handoff first. */
  onPassOn: (chat: string, from: Subscription, to: Subscription) => void
  onChoose: (chat: string, task?: Task) => void
  onRestart: (chat: string, tool: Subscription, start: Restart) => void
  /** Goes on with a copy of the conversation. */
  onFork: (tool: Subscription, conversation: string, title: string) => void
}

export const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

/** The name of a side in the ids of its tabs and panels. */
const listOf = (project: Project, group: { id: number | string }) => `editor-${project.id}-${group.id}`

/** What was opened from the lists: tabs, on one or two sides. */
export function Editor(props: Props) {
  const t = useTexts()
  const { groups, focus } = props.panes
  const missing = !props.project.exists
  /** The part of the width that the left side gets. */
  const [ratio, setRatio] = useState(0.5)
  const element = useRef<HTMLDivElement>(null)
  /** Where the focus belongs after the next change of the tabs. */
  const goal = useRef<Goal>(undefined)
  // Runs after the effects of the content, where a chat may take the focus.
  useEffect(() => {
    const wanted = goal.current
    goal.current = undefined
    if (!wanted || (wanted === 'if lost' && document.activeElement !== document.body)) return
    const group = element.current!.querySelectorAll('.group')[focus]
    const button = typeof wanted === 'object' && group?.querySelector<HTMLElement>(`.content:not([hidden]) > h3 [data-step='${wanted.step}']`)
    if (button) button.focus()
    else group?.querySelector<HTMLElement>('[data-current] [role=tab], :scope > .blank')?.focus()
  }, [groups, focus])
  const limit = (next: number) => Math.max(0.2, Math.min(next, 0.8))
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const { left, width } = e.currentTarget.parentElement!.getBoundingClientRect()
    setRatio(limit((e.clientX - left) / width))
  }
  const arrows = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') setRatio(limit(ratio - 0.05))
    if (e.key === 'ArrowRight') setRatio(limit(ratio + 0.05))
  }
  if (groups.length === 0) {
    return (
      <div className="preview starting" ref={element}>
        <div className="group panel">
          <div className="blank" tabIndex={-1}>
            <Icon name="file" size={40} />
            <p>{t.chooseFile}</p>
            <div className="launchers" role="group" aria-label={t.newChat}>
              {TOOLS.map((tool) => (
                <button
                  key={tool}
                  className={`launcher ${tool}`}
                  aria-label={t.newChatWith(t.programs[tool])}
                  disabled={missing}
                  onClick={() => props.onChat(tool)}
                >
                  <span className="tool">
                    <Icon name={tool} size={22} />
                  </span>
                  {t.programs[tool]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div
      ref={element}
      className={`preview ${groups.length > 1 ? 'two' : ''}`}
      style={{ '--left': `${ratio}fr`, '--right': `${1 - ratio}fr` } as CSSProperties}
    >
      {groups.map((group, at) => (
        <section
          key={group.id}
          className={`group panel ${groups.length > 1 && at === focus ? 'focused' : ''}`}
          aria-label={t.editor(at + 1)}
          onPointerDownCapture={() => props.onChange((p) => panes.focus(p, at))}
          onFocusCapture={() => props.onChange((p) => panes.focus(p, at))}
        >
          <Broken>
            <Tabs {...props} at={at} onGoal={(next) => (goal.current = next)} />
          </Broken>
          {group.tabs.map((tab) => (
            <Content
              key={tab.key}
              {...props}
              at={at}
              tab={tab}
              visible={tab.key === group.current}
              onGoal={(next) => (goal.current = next)}
            />
          ))}
        </section>
      ))}
      {groups.length > 1 && (
        <div
          className="splitter upright"
          role="separator"
          aria-orientation="vertical"
          aria-label={t.resizeSides}
          aria-valuemin={20}
          aria-valuemax={80}
          aria-valuenow={Math.round(ratio * 100)}
          tabIndex={0}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={drag}
          onDoubleClick={() => setRatio(0.5)}
          onKeyDown={arrows}
        />
      )}
    </div>
  )
}

/** `if lost` leaves the focus where it is, unless what had it is gone. `step` is the button that led to this file. */
type Goal = 'tab' | 'if lost' | { step: Step } | undefined

function Tabs(props: Props & { at: number; onGoal: (goal: Goal) => void }) {
  const t = useTexts()
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const { names } = useSettings()
  const { at, onChange } = props
  const group = props.panes.groups[at]!
  const chats: Local[] = JSON.parse(useSyncExternalStore(props.chats.subscribe, props.chats.now))
  const stateOf = (key: string) => chats.find((chat) => chat.chat === key)?.state
  const { drafts } = props
  const unsaved = useSyncExternalStore(drafts.subscribe, drafts.dirty)
  const dirty = ({ item }: Tab) => item.type === 'file' && unsaved.includes(item.path)
  /** The file whose tab the user wants to close without having saved it. */
  const [leaving, setLeaving] = useState<{ key: string; path: string }>()
  const leave = (key: string, goal: Goal = 'if lost') => {
    props.onGoal(goal)
    onChange((p) => panes.close(p, at, key))
  }
  /** The chats that the user wants to close while they do something, and what closes them. */
  const [busy, setBusy] = useState<{ items: Shown[]; close: () => void }>()
  const isBeside = (key: string) =>
    props.panes.groups.some((other) => other !== group && other.tabs.some((tab) => tab.key === key))
  /** Asks first if that would end the work of an AI. */
  const closeAll = (tabs: Tab[], close: () => void) => {
    const working = tabs.filter(({ key }) => {
      const state = props.chats.state(key)
      const isRun = props.runs.some((run) => props.chatOf(run.id) === key)
      return state && !state.closed && !isBeside(key) && (goesOn(state) || isRun)
    })
    if (working.length > 0) setBusy({ items: working.map((tab) => tab.item), close })
    else close()
  }
  const close = (key: string, goal?: Goal) => {
    const tab = group.tabs.find((tab) => tab.key === key)
    // It can go on on the other side.
    if (tab?.item.type === 'file' && dirty(tab) && !isBeside(key)) setLeaving({ key, path: tab.item.path })
    else if (tab) closeAll([tab], () => leave(key, goal))
  }
  /** Those that are not saved stay. */
  const closeOthers = (key: string) => {
    const saved = group.tabs.filter((tab) => tab.key !== key && !dirty(tab))
    closeAll(saved, () =>
      onChange((p) => saved.reduce((rest, tab) => panes.close(rest, at, tab.key), panes.show(p, at, key))),
    )
  }
  const keys = (e: KeyboardEvent) => {
    const { tabs } = group
    if (closesTab(e)) {
      e.preventDefault()
      return close(group.current, 'tab')
    }
    const next = nextTab(e, tabs.findIndex((tab) => tab.key === group.current), tabs.length)
    if (next === undefined) return
    const { key } = tabs[next]!
    if (key === group.current) return
    props.onGoal('tab')
    onChange((p) => panes.show(p, at, key))
  }
  const menu = (e: MouseEvent, { key, item }: Tab) => {
    const items: MenuItem[] = [
      { label: t.close, icon: 'close', run: () => close(key) },
      {
        label: t.closeOthers,
        icon: 'close',
        disabled: group.tabs.length < 2,
        run: () => closeOthers(key),
      },
      { label: t.openBeside, icon: 'beside', run: () => onChange((p) => panes.split(p, at, key)) },
    ]
    const state = props.chats.state(key)
    const from = state?.conversation
    if ((item.type === 'chat' || item.type === 'conversation') && from) {
      const tool = item.type === 'chat' ? item.tool : item.conversation.tool
      const title = describe(item, props.tasks, t, props.chats, names)[1]
      items.push({
        label: t.forkChat,
        icon: 'branch',
        disabled: isWorking(state) || !props.project.exists,
        run: () => props.onFork(tool, from, title),
      })
    }
    openMenu(e, [...items, ...itemsOf(props.project, item, pathItems)])
  }
  return (
    <div className="editor-bar">
      <div className="tabs" role="tablist" onKeyDown={keys}>
        {group.tabs.map((tab) => {
          const { key, item, kept } = tab
          const [icon, name, title] = describe(item, props.tasks, t, props.chats, names)
          const current = key === group.current
          const live = stateOf(key) === 'busy'
          const waits = stateOf(key) === 'waiting'
          const changed = dirty(tab)
          return (
            <span
              key={key}
              role="presentation"
              className={`tab ${kept ? '' : 'passing'}`}
              data-live={live ? '' : undefined}
              data-waits={waits ? '' : undefined}
              data-current={current ? '' : undefined}
              // The middle button closes, like in a browser.
              // Without this, it would start to scroll if there are many tabs.
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && close(key)}
              onContextMenu={(e) => menu(e, tab)}
            >
              <button
                role="tab"
                id={tabIds(listOf(props.project, group), key).tab}
                aria-selected={current}
                aria-controls={tabIds(listOf(props.project, group), key).panel}
                aria-keyshortcuts="Delete"
                tabIndex={current ? 0 : -1}
                title={title}
                onClick={() => onChange((p) => panes.show(p, at, key))}
                onDoubleClick={() => onChange((p) => panes.keep(p, at, key))}
              >
                {live ? <span className="spinner" /> : <Icon name={icon} size={14} />}
                <span className="name">{name}</span>
                {live && <span className="unseen">{t.agentStates.busy}</span>}
                {waits && <AgentState state="waiting" />}
                {changed && (
                  <span className="unsaved" title={t.unsaved}>
                    <span className="unseen">{t.unsaved}</span>
                  </span>
                )}
              </button>
              <button
                className="close"
                tabIndex={-1}
                aria-label={t.closeTerminal(name)}
                onClick={() => close(key)}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          )
        })}
      </div>
      <NewChatButton className="ghost" disabled={!props.project.exists} onChat={props.onChat}>
        <Icon name="plus" />
      </NewChatButton>
      <button
        className="ghost"
        aria-label={t.openBeside}
        title={t.openBeside}
        onClick={() => onChange((p) => panes.split(p, at, group.current))}
      >
        <Icon name="beside" />
      </button>
      {busy && (
        <LeaveChatDialog
          count={busy.items.length}
          onStop={busy.close}
          onBehind={() => {
            props.onBehind(busy.items)
            busy.close()
          }}
          onClose={() => setBusy(undefined)}
        />
      )}
      {leaving && (
        <UnsavedDialog
          name={leaving.path}
          onSave={() => drafts.save(leaving.path)}
          onLeave={() => {
            drafts.drop(leaving.path)
            leave(leaving.key)
          }}
          onClose={() => setLeaving(undefined)}
        />
      )}
    </div>
  )
}

const Content = (props: Props & { at: number; tab: Tab; visible: boolean; onGoal: (goal: Goal) => void }) => {
  const { item } = props.tab
  const { project, visible, tasks } = props
  const openMenu = useMenu()
  const pathItems = usePathItems()
  const t = useTexts()
  // A tab in the back stays as it is, and catches up when it is shown.
  const refresh = useRef(props.refresh)
  if (visible) refresh.current = props.refresh
  const changesRefresh = useRef(props.changesRefresh)
  if (visible) changesRefresh.current = props.changesRefresh
  /** The page that leads to it stays open. */
  const openFile = (path: string, preview = true) =>
    props.onChange((p) => {
      const kept = panes.keep(p, p.focus, p.groups[p.focus]!.current)
      return panes.open(kept, { type: 'file', path, preview })
    })
  // A chat is drawn again only for what it shows, so these stay the same.
  const latest = useRef(props)
  latest.current = props
  /** Next to this page, which then stays in sight. */
  const openBeside = useCallback((path: string) => {
    const { onChange, tab } = latest.current
    onChange((p) => panes.openBeside(p, tab.key, { type: 'file', path, preview: true }))
  }, [])
  const [forChat] = useState(() => {
    const now = () => latest.current
    const key = () => now().tab.key
    return {
      onPassOn: (to: Subscription) => now().onPassOn(key(), toolOf(now().tab.item), to),
      onChoose: (task?: Task) => now().onChoose(key(), task),
      onUse: () => now().onChange((p) => panes.keep(p, p.focus, key())),
      onRestart: (start: Restart) => now().onRestart(key(), toolOf(now().tab.item), start),
    }
  })
  const menu = (e: MouseEvent) => {
    const text = getSelection()?.toString() ?? ''
    const copy: MenuItem = { label: t.copy, icon: 'copy', disabled: !text, run: () => copyText(text) }
    openMenu(e, [copy, ...itemsOf(project, item, pathItems)])
  }
  const chat = (tool: Subscription, resume: string | null, more: { quiet?: boolean; from?: From; mode?: string } = {}) => props.tab.asleep ? (
    <div className="blank asleep">
      <Icon name={tool} size={36} />
      <p>{t.chatAsleep(t.programs[tool])}</p>
      <button
        className="primary"
        disabled={!project.exists}
        onClick={() => props.onChange((p) => panes.show(p, props.at, props.tab.key))}
      >
        {t.wakeChat}
      </button>
    </div>
  ) : (
    <ChatView
      project={project}
      chats={props.chats}
      id={props.tab.key}
      tool={tool}
      resume={resume}
      visible={visible}
      quiet={more.quiet}
      from={more.from}
      mode={more.mode}
      onOpenFile={openBeside}
      {...forChat}
    />
  )
  let view: ReactNode
  switch (item.type) {
    case 'file':
      view = (
        <FileView
          projectId={project.id}
          path={item.path}
          request={item}
          refresh={refresh.current}
          missing={!project.exists}
          drafts={props.drafts}
          onOpen={openFile}
          onUse={() => props.onChange((p) => panes.keep(p, p.focus, props.tab.key))}
          onOpenIn={(e) => openMenu(e, pathItems(project, item.path))}
        />
      )
      break
    case 'change': {
      // A repository has no changes to show here.
      const all = props.changes.filter((one) => one.kind !== 'repository')
      // The file can have become another kind of change since it was opened.
      const same = all.filter((one) => one.path === item.change.path)
      const at = all.indexOf(same.find((one) => one.kind === item.change.kind) ?? same[0]!)
      const now = all[at] ?? item.change
      const others = all.length > (at < 0 ? 0 : 1)
      const step = (by: Step) => {
        // What is not in the list any more has the first and the last one beside it.
        const next = all[((at < 0 && by === -1 ? 0 : at) + by + all.length) % all.length]!
        props.onGoal({ step: by })
        props.onChange((p) => panes.open(p, { type: 'change', change: next }))
      }
      view =
        item.change.kind === 'repository' ? (
          <p className="hint">{t.nestedRepo}</p>
        ) : (
          <DiffView
            projectId={project.id}
            change={now}
            refresh={changesRefresh.current}
            missing={!project.exists}
            onStep={others ? step : undefined}
            onEdit={() => openFile(item.change.path, false)}
          />
        )
      break
    }
    case 'commit':
      view = <CommitView projectId={project.id} commit={item} title={item.title} refresh={refresh.current} missing={!project.exists} />
      break
    case 'task': {
      const task = tasks?.find((task) => task.id === item.id)
      const latest = task?.latest_dispatch
      const here = props.runs.some((run) => run.id === latest?.id && run.attempts === latest.attempts)
      view = task && (
        <TaskView
          task={task}
          tasks={tasks!}
          refresh={refresh.current}
          missing={!project.exists}
          here={here}
          hasChat={here && props.chatOf(latest!.id) !== undefined}
          onHandOver={props.onHandOver}
          onAct={props.onAct}
          chats={props.chatsOfTask(task)}
          onTask={props.onTask}
          files={{ root: project.path, open: project.exists ? openBeside : undefined }}
        />
      )
      break
    }
    case 'conversation':
      view = item.conversation.resumable ? (
        chat(item.conversation.tool, item.conversation.id)
      ) : (
        <ImportFirst conversation={item.conversation} />
      )
      break
    case 'chat':
      view = chat(item.tool, null, item)
  }
  const ids = tabIds(listOf(project, props.panes.groups[props.at]!), props.tab.key)
  const taskId = item.type === 'chat' || item.type === 'conversation' ? props.taskOfChat(item) : undefined
  const job = tasks?.find((task) => task.id === taskId)
  return (
    <div className="content" role="tabpanel" id={ids.panel} aria-labelledby={ids.tab} hidden={!visible} onContextMenu={menu}>
      {job && (
        <button className="to-task" onClick={() => props.onTask(job.id)}>
          <Icon name="back" size={13} />
          {t.backToTask}
          <span className="name">
            <span className="number">#{job.id}</span> {job.title}
          </span>
          <small>{t.statuses[job.status]}</small>
        </button>
      )}
      <Broken>{view}</Broken>
    </div>
  )
}

/** The agent of a tab with a chat. */
const toolOf = (item: Shown) => (item.type === 'conversation' ? item.conversation.tool : (item as Extract<Shown, { type: 'chat' }>).tool)

/** What else can be done with the file behind a tab. */
function itemsOf(project: Project, item: Shown, pathItems: ReturnType<typeof usePathItems>) {
  if (item.type === 'file') return pathItems(project, item.path, true)
  if (item.type === 'change') return pathItems(project, item.change.path, item.change.kind !== 'deleted')
  return []
}

/** Icon, short name and full name. */
function describe(
  item: Shown,
  tasks: Task[] | undefined,
  t: Texts,
  chats: Chats,
  names: Settings['names'],
): [IconName, string, string] {
  const last = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path
  switch (item.type) {
    case 'file':
      return [fileIcon(item.path), last(item.path), item.path]
    case 'change':
      return ['source', t.changesOf(last(item.change.path)), t.changesOf(item.change.path)]
    case 'commit':
      return ['commit', item.title, item.title]
    case 'task': {
      const title = `#${item.id} ${tasks?.find((task) => task.id === item.id)?.title ?? ''}`.trim()
      return ['task', title, title]
    }
    case 'conversation': {
      const { conversation: c } = item
      const title = nameIn(names, c) ?? chats.state(panes.keyOf(item))?.title ?? c.title ?? t.untitled
      return [item.conversation.tool, title, title]
    }
    case 'chat': {
      const title = titleOf(chats.state(panes.keyOf(item))) || item.from?.title || t.newChatWith(t.programs[item.tool])
      return [item.tool, title, title]
    }
  }
}
