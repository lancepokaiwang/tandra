import { type CSSProperties, type MouseEvent, useEffect, useRef, useState } from 'react'
import type { Now } from '../agents'
import { type Conversation, copyText, listConversations, listDispatchLinks, resumeCommand, type Subscription } from '../api'
import { useLoaded } from '../hooks'
import { describeError, timeAgo, useTexts } from '../i18n'
import { keyOf } from '../panes'
import { type ConversationOrder, isArchived, nameIn, useSettings } from '../settings'
import { type Progress, progressOf } from '../progress'
import { buildTree, type Node } from '../tree'
import { shortTitle } from '../words'
import { AgentState } from './Agents'
import { Filter } from './Filter'
import { Empty } from './Empty'
import { Icon } from './Icon'
import { useMenu } from './Menu'
import { SpokenWords, useWordSearch } from './WordSearch'

const ORDERS: ConversationOrder[] = ['time', 'tool']

/** Files of three tools are read for this, so not at every refresh. */
const EVERY = 5

/** Below this, the names would have no room left. */
const DEEPEST = 3

/** A task stands with its newest conversation. */
const toolOf = (node: Node): Subscription | undefined =>
  node.type === 'conversation' ? node.conversation.tool : node.children[0] && toolOf(node.children[0])

/** A conversation that the user may want to delete, and how the list calls it. */
export type Doomed = { conversation: Conversation; name: string }

/** The conversations of a group. Those that were dispatched come before their dispatcher. */
const within = (node: Node): (Node & { type: 'conversation' })[] => [
  ...node.children.flatMap(within),
  ...(node.type === 'conversation' ? [node] : []),
]

/** One that stands alone, whoever has dispatched it. */
const nodeOf = (c: Conversation): Node & { type: 'conversation' } => ({
  type: 'conversation',
  key: `${c.tool} ${c.id}`,
  at: c.at,
  conversation: c,
  link: null,
  children: [],
})

/** The keys from the top of the list down to a node. */
function pathTo(nodes: Node[], key: string): string[] | undefined {
  for (const node of nodes) {
    if (node.key === key) return [key]
    const below = pathTo(node.children, key)
    if (below) return [node.key, ...below]
  }
}

/** What is left of the work, or nothing. */
function Left({ progress }: { progress: Progress | null }) {
  const t = useTexts()
  if (!progress) return null
  const { done, total } = progress
  const label = t.doneOf(done, total)
  return (
    <span className="left" role="img" aria-label={label} title={label}>
      <i style={{ '--part': done / total } as CSSProperties} />
      {done}/{total}
    </span>
  )
}

/** `onlyOpen` leaves out those whose work is done. */
export type ChatFilter = { text: string; onlyOpen: boolean }
export const NO_FILTER: ChatFilter = { text: '', onlyOpen: false }

/** Past conversations of one project. Reads them only while it is on screen. */
export function Conversations(props: {
  projectId: number
  refresh: number
  /** Changes when the user asks for a refresh, which happens at once. */
  asked: number
  /** What the agents do now in this project. */
  agents: Now[]
  /** How far the open ones are, by the tool and the id. */
  todos: Record<string, Progress>
  /** The id of the one that is shown. */
  selected: string | undefined
  /** The keys of those that were deleted here. */
  gone: string[]
  /** The keys of the nodes whose conversations are shown. */
  unfolded: string[]
  onFold: (key: string) => void
  onUnfold: (keys: string[]) => void
  /** One that should be found in the list. A new object for each request. */
  reveal?: { tool: Subscription; id: string }
  /** Says whether it is in the list. */
  onRevealed: (found: boolean) => void
  /** Whether the folder of the project is there, which an agent needs. */
  exists: boolean
  /** Those that are open already can always be shown. */
  isOpen: (conversation: Conversation) => boolean
  onOpen: (conversation: Conversation) => void
  onResume: (conversation: Conversation) => void
  /** Asks first. They are deleted in this order. `kept` counts those of the group that only their own app can delete. */
  onDelete: (doomed: Doomed[], kept: number) => void
  onOrder: (order: ConversationOrder) => void
  onRename: (conversation: Conversation) => void
  onFork: (conversation: Conversation) => void
  onArchive: (conversations: Conversation[], on: boolean) => void
  /** Kept outside, because the list goes away with its tab. */
  filter: ChatFilter
  onFilter: (change: Partial<ChatFilter>) => void
}) {
  const t = useTexts()
  const { conversationOrder: order, names, archived } = useSettings()
  const [archiveOpen, setArchiveOpen] = useState(false)
  const titleOf = (c: Conversation) => nameIn(names, c) ?? (c.title === null ? null : shortTitle(c.title))
  const openMenu = useMenu()
  const { value, error } = useLoaded(
    `${props.projectId}`,
    Math.floor(props.refresh / EVERY) + props.asked * 1e9,
    // Without the links, the list is only less clear.
    () => Promise.all([listConversations(props.projectId), listDispatchLinks(props.projectId).catch(() => [])]),
  )
  const { text: wanted, onlyOpen } = props.filter
  const spoken = useWordSearch(props.projectId, wanted)
  /** The one that was asked for last. A new object for each request. */
  const [asked, setAsked] = useState<{ key: string }>()
  const lit = asked?.key
  const list = useRef<HTMLDivElement>(null)
  const { reveal } = props
  /** An old list may not have it yet, so a second one has to miss it, too. */
  const missed = useRef<{ reveal: object; value: object }>(undefined)
  useEffect(() => {
    if (!reveal || !value) return
    const path = pathTo(treeOf(value), `${reveal.tool} ${reveal.id}`)
    const stored = readable(value).some((c) => isArchived(archived, c) && c.tool === reveal.tool && c.id === reveal.id)
    if (stored) {
      props.onFilter(NO_FILTER)
      setArchiveOpen(true)
      setAsked({ key: `${reveal.tool} ${reveal.id}` })
      props.onRevealed(true)
    } else if (path) {
      props.onFilter(NO_FILTER)
      setAsked({ key: path.at(-1)! })
      props.onUnfold(path.slice(0, -1))
      props.onRevealed(true)
    } else if (missed.current?.reveal !== reveal) missed.current = { reveal, value }
    else if (missed.current.value !== value) props.onRevealed(false)
  }, [reveal, value])
  useEffect(() => {
    if (!lit) return
    const row = [...list.current!.querySelectorAll<HTMLElement>('[data-conversation]')].find((one) => one.dataset.conversation === lit)
    row?.scrollIntoView({ block: 'nearest' })
    row?.focus()
  }, [asked])
  const readable = ([tools]: NonNullable<typeof value>) =>
    tools.flatMap((tool) => tool.conversations).filter((c) => !props.gone.includes(keyOf({ type: 'conversation', conversation: c })))
  const treeOf = (all: NonNullable<typeof value>) => buildTree(readable(all).filter((c) => !isArchived(archived, c)), all[1])
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  const [tools] = value ?? []
  const tree = value ? treeOf(value) : []
  const stored = value ? readable(value).filter((c) => isArchived(archived, c)).sort((a, b) => b.at - a.at) : []
  const failed = tools?.filter((tool) => tool.error !== null) ?? []
  const canOpen = (c: Conversation) => props.exists || !c.resumable || props.isOpen(c)
  const nameOf = ({ conversation: c, link }: Node & { type: 'conversation' }) =>
    link && !nameIn(names, c) ? `${t.jobs[link.kind](link.task_id)} ${link.title}` : (titleOf(c) ?? t.untitled)
  const deleteGroup = (node: Node) => {
    const group = within(node)
    const doomed = group.filter(({ conversation: c }) => c.resumable)
    // Nobody should end the work of an agent without a look at it.
    const busy = group.some(({ conversation: c }) => (stateOf(c) ?? 'idle') !== 'idle')
    return {
      label: busy ? t.deleteGroupBusy : t.deleteGroup(doomed.length),
      icon: 'clear' as const,
      disabled: busy || doomed.length === 0,
      run: () =>
        props.onDelete(
          doomed.map((one) => ({ conversation: one.conversation, name: nameOf(one) })),
          group.length - doomed.length,
        ),
    }
  }
  const menu = (e: MouseEvent, node: Node & { type: 'conversation' }) => {
    const c = node.conversation
    openMenu(e, [
      { label: t.openChat, icon: 'chat', disabled: !canOpen(c), run: () => props.onOpen(c) },
      { label: t.resume, icon: c.tool, disabled: !c.resumable || !props.exists, run: () => props.onResume(c) },
      { label: t.copyTitle, icon: 'copy', disabled: !titleOf(c), run: () => copyText(titleOf(c) ?? '') },
      { label: t.renameChat, icon: 'edit', run: () => props.onRename(c) },
      { label: t.forkChat, icon: 'branch', disabled: !c.resumable || !props.exists || (stateOf(c) ?? 'idle') !== 'idle', run: () => props.onFork(c) },
      isArchived(archived, c)
        ? { label: t.unarchive, icon: 'clear', run: () => props.onArchive([c], false) }
        : { label: t.archive, icon: 'clear', run: () => props.onArchive(within(node).map((one) => one.conversation), true) },
      {
        label: t.copyResume,
        icon: 'code',
        disabled: !c.resumable,
        run: () => copyText(resumeCommand(c)),
      },
      { label: t.deleteItem, icon: 'clear', disabled: !c.resumable, run: () => props.onDelete([{ conversation: c, name: titleOf(c) ?? t.untitled }], 0) },
      ...(node.children.length > 0 ? [deleteGroup(node)] : []),
    ])
  }
  const stateOf = (c: Conversation) => props.agents.find((a) => a.tool === c.tool && a.id === c.id)?.state
  /** Whether something below it waits for the user. */
  const waits = (node: Node): boolean =>
    node.children.some(
      (child) => (child.type === 'conversation' && stateOf(child.conversation) === 'waiting') || waits(child),
    )
  const query = wanted.trim().toLowerCase()
  const leftOf = (node: Node) => progressOf(node, value?.[1] ?? [], props.todos[node.key])
  const found = [...tree.flatMap(within), ...(onlyOpen ? [] : stored.map(nodeOf))].filter(
    (node) =>
      (!onlyOpen || leftOf(node)) && `${nameOf(node)} ${node.conversation.title ?? ''}`.toLowerCase().includes(query),
  )
  const away = lit && props.agents.find((a) => `${a.tool} ${a.id}` === lit && a.state !== 'idle' && !a.chat)
  const open = (c: Conversation) => {
    setAsked(undefined)
    props.onOpen(c)
  }
  /** As it stands in the list, where a dispatch gives it another name. */
  const nodeIn = (c: Conversation) => tree.flatMap(within).find((node) => node.key === `${c.tool} ${c.id}`) ?? nodeOf(c)
  const row = (node: Node, depth = 0) => {
    const open = props.unfolded.includes(node.key)
    /** What is folded away must not be missed. */
    const hides = !open && waits(node)
    const label =
      node.type === 'task'
        ? `#${node.id} ${node.title}`
        : t.chatsFrom(nameIn(names, node.conversation) ?? node.link?.title ?? titleOf(node.conversation) ?? t.untitled)
    const fold = { 'aria-expanded': open, onClick: () => props.onFold(node.key) }
    const arrow = (
      <span className="arrow">
        <Icon name="chevron" size={12} />
      </span>
    )
    return (
      <li key={node.key}>
        {node.type === 'task' ? (
          <button className="row folder" title={label} {...fold} onContextMenu={(e) => openMenu(e, [deleteGroup(node)])}>
            {arrow}
            <Icon name="task" size={13} />
            <span className="name">{label}</span>
            <Left progress={leftOf(node)} />
            {hides && <AgentState state="waiting" />}
          </button>
        ) : (
          <div className="twig" onContextMenu={(e) => menu(e, node)}>
            {node.children.length > 0 && (
              <button className="folder ghost" aria-label={label} title={label} {...fold}>
                {arrow}
              </button>
            )}
            {conversation(node, hides)}
          </div>
        )}
        {open && node.children.length > 0 && (
          <ul className={depth < DEEPEST ? 'below' : 'below deep'} aria-label={label}>
            {node.children.map((child) => row(child, depth + 1))}
          </ul>
        )}
      </li>
    )
  }
  const conversation = (node: Node & { type: 'conversation' }, hides: boolean) => {
    const { conversation: c, link } = node
    const current = props.selected === c.id
    const state = hides ? 'waiting' : stateOf(c)
    return (
      <button
        className={lit === `${c.tool} ${c.id}` ? 'row lit' : 'row'}
        data-conversation={`${c.tool} ${c.id}`}
        title={titleOf(c) ?? t.untitled}
        aria-current={current ? 'true' : undefined}
        disabled={!canOpen(c)}
        onClick={() => open(c)}
      >
        <span className={`by ${c.tool}`} role="img" aria-label={t.programs[c.tool]}>
          <Icon name={c.tool} size={13} />
        </span>
        {/* Its own title is what Tandra has told the agent. */}
        {link && <span className="job">{t.jobs[link.kind](link.task_id)}</span>}
        <span className="name">{nameIn(names, c) ?? link?.title ?? titleOf(c) ?? t.untitled}</span>
        <Left progress={leftOf(node)} />
        {state && state !== 'idle' ? <AgentState state={state} /> : <small>{timeAgo(c.at, t)}</small>}
      </button>
    )
  }
  return (
    <div className="conversations" ref={list}>
      {tree.length + stored.length > 0 && (
        <Filter label={t.filterConversations} value={wanted} onChange={(text) => props.onFilter({ text })} onEnter={spoken.start}>
          <button disabled={!spoken.canStart} title={t.searchSpokenHint} onClick={spoken.start}>
            {t.searchSpoken}
          </button>
        </Filter>
      )}
      {spoken.search && (
        <SpokenWords
          search={spoken.search}
          onStop={spoken.stop}
          isGone={(c) => props.gone.includes(keyOf({ type: 'conversation', conversation: c }))}
          row={(c) => (
            <div onContextMenu={(e) => menu(e, nodeIn(c))}>{conversation(nodeIn(c), false)}</div>
          )}
          onOpen={(c) => canOpen(c) && open(c)}
        />
      )}
      {away && (
        <p role="status" className="hint">
          {t.answerThere(t.programs[away.tool])}
        </p>
      )}
      {failed.map(({ tool, error }) => (
        <p key={tool} role="alert" className="error">
          {t.historyFailed(t.programs[tool], error ?? '')}
        </p>
      ))}
      {value && tree.length + stored.length === 0 && failed.length === 0 && (
        <Empty icon="chat" text={t.noConversations} />
      )}
      {tree.length > 0 && (
        <div className="order">
          {!query && !onlyOpen && (
            <div role="group" aria-label={t.order}>
              {ORDERS.map((o) => (
                <button key={o} aria-pressed={o === order} onClick={() => props.onOrder(o)}>
                  {t.orders[o]}
                </button>
              ))}
            </div>
          )}
          <button className="only" aria-pressed={onlyOpen} onClick={() => props.onFilter({ onlyOpen: !onlyOpen })}>
            {t.unfinished}
          </button>
        </div>
      )}
      {query || onlyOpen ? (
        found.length > 0 ? (
          <ul aria-label={t.conversations}>
            {found.map((node) => (
              <li key={node.key} onContextMenu={(e) => menu(e, node)}>
                {conversation(node, false)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">{onlyOpen && !query ? t.noUnfinished : t.nothingFound}</p>
        )
      ) : order === 'time' ? (
        <ul aria-label={t.conversations}>{tree.map((node) => row(node))}</ul>
      ) : (
        tools?.map(({ tool }) => {
          const group = tree.filter((node) => toolOf(node) === tool)
          if (group.length === 0) return null
          return (
            <section key={tool} className="task-group">
              <h4>{t.programs[tool]}</h4>
              <ul aria-label={t.programs[tool]}>{group.map((node) => row(node))}</ul>
            </section>
          )
        })
      )}
      {!query && !onlyOpen && stored.length > 0 && (
        <section className="task-group archive">
          <button className="row folder" aria-expanded={archiveOpen} onClick={() => setArchiveOpen(!archiveOpen)}>
            <span className="arrow">
              <Icon name="chevron" size={12} />
            </span>
            <span className="name">{t.archived(stored.length)}</span>
            {!archiveOpen && stored.some((c) => stateOf(c) === 'waiting') && <AgentState state="waiting" />}
          </button>
          {archiveOpen && (
            <ul aria-label={t.archived(stored.length)}>
              {stored.map((c) => (
                <li key={`${c.tool} ${c.id}`} onContextMenu={(e) => menu(e, nodeOf(c))}>
                  {conversation(nodeOf(c), false)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}

/** For a conversation that only its own app can open. */
export function ImportFirst({ conversation: c }: { conversation: Conversation }) {
  const t = useTexts()
  return (
    <article className="task-view" tabIndex={0}>
      <h3>{c.title ?? t.untitled}</h3>
      <p className="facts">
        <span className="kind">{t.programs[c.tool]}</span>
        {t.origins[c.origin] && <span>{t.origins[c.origin]}</span>}
        <span>{t.lastActive(timeAgo(c.at, t))}</span>
      </p>
      <p className="prose">{t.importFirst}</p>
    </article>
  )
}

export function DeleteDialog(props: {
  doomed: Doomed[]
  /** How many more of the group stay. */
  kept: number
  onDelete: () => void
  onClose: () => void
}) {
  const t = useTexts()
  const dialog = useRef<HTMLDialogElement>(null)
  const { doomed, kept } = props
  const many = doomed.length > 1
  const tools = [...new Set(doomed.map(({ conversation }) => conversation.tool))]
  // The browser gives the focus back only when the dialog itself closes.
  const close = () => dialog.current?.close()
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog
      ref={dialog}
      className="settings confirm"
      aria-labelledby="delete-title"
      onClose={props.onClose}
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div className="settings-body">
        <h2 id="delete-title">{many ? t.deleteManyTitle(doomed.length) : t.deleteTitle}</h2>
        <ul className="all-that-goes">
          {/* The dispatcher is the last to go, but the first in the list on the screen. */}
          {[...doomed].reverse().map(({ conversation: c, name }) => (
            <li key={`${c.tool} ${c.id}`} className="what-goes">
              <Icon name={c.tool} />
              {name}
            </li>
          ))}
        </ul>
        {tools.map((tool) => (
          <p key={tool}>
            {tool !== 'claude'
              ? t.deleteForGood(t.programs[tool])
              : tools.length > 1
                ? t.deleteToBinOf(t.programs[tool])
                : t.deleteToBin}
          </p>
        ))}
        {kept > 0 && <p>{t.deleteKept(kept)}</p>}
        <p>{t.deleteClosed}</p>
        <footer>
          <button autoFocus onClick={close}>
            {t.cancel}
          </button>
          <button
            className="danger"
            onClick={() => {
              props.onDelete()
              close()
            }}
          >
            {t.delete}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
