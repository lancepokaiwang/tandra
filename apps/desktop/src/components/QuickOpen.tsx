import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Now } from '../agents'
import { type Conversation, listConversations, listFiles, listTasks, type Project, type Task } from '../api'
import { useLoaded } from '../hooks'
import { GUIDE } from '../guide'
import { type Language, useTexts } from '../i18n'
import { rank, search } from '../mentions'
import { isArchived, nameIn, useSettings } from '../settings'
import { stateName } from '../tasks'
import { shortTitle } from '../words'
import { Dialog } from './Dialogs'
import { TOOLS } from './Editor'
import { fileIcon, Icon, type IconName } from './Icon'
import type { Place } from './ProjectList'
import type { Target } from './ProjectView'
import { useTaskActions } from './TaskActions'

const MOST = 40

/** How many projects are read at the same time. */
const AT_ONCE = 3
const RECENT = 8
/** So many chats at work are shown. The others are in the list of notices. */
const MOST_BUSY = 5

type Chat = { project: number; conversation: Conversation }
type Item = { key: string; group?: string; icon: IconName; label: string; where?: string; at: number; run: () => void }

/** On a Mac, Ctrl+K belongs to the text field. */
const isMac = /Mac/.test(navigator.platform)
export const QUICK_KEYS = isMac ? '⌘K' : 'Ctrl+K'

/** Calls `open` for Ctrl+K and `help` for F1, except where a program or a dialog needs the keys. */
export function useQuickKeys(open: () => void, help: () => void) {
  const latest = useRef({ open, help })
  latest.current = { open, help }
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      const wanted = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      const asksHelp = e.key === 'F1' && !e.ctrlKey && !e.metaKey
      const asksQuick = e.key.toLowerCase() === 'k' && wanted
      if (!(asksHelp || asksQuick) || e.shiftKey || e.altKey || e.defaultPrevented) return
      if ((e.target as Element).closest?.('.screen') || document.querySelector('dialog[open]')) return
      // An open menu has the keys.
      if (asksHelp && document.querySelector('[role=menu]')) return
      e.preventDefault()
      if (asksHelp) latest.current.help()
      else latest.current.open()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}

const keyOf = ({ tool, id }: Conversation) => `conversation ${tool} ${id}`

/** One field that finds projects, files, tasks, conversations and actions. */
export function QuickOpen(props: {
  projects: Project[]
  /** Also the one of the chats without a project. */
  places: Project[]
  /** Its files and all of its tasks can be found. */
  project: Project | undefined
  /** The open ones of all projects. */
  tasks: Task[]
  /** Those of them that need the user, without those whose chat asks itself. */
  needy: Task[]
  agents: Now[]
  /** What the window calls an agent, if it knows more than the records of the tools. */
  nameOf: (agent: Now) => string | undefined
  onPlace: (place: Place) => void
  onTarget: (project: number, target: Target) => void
  onSettings: () => void
  onHelp: (part: string) => void
  language: Language
  onClose: () => void
}) {
  const t = useTexts()
  const { project, onTarget } = props
  const actions = useTaskActions()
  const { names, archived } = useSettings()
  const id = useId()
  const [query, setQuery] = useState('')
  /** By its key, because more can come in above it. */
  const [chosen, setChosen] = useState<string>()
  const list = useRef<HTMLUListElement>(null)
  const found = useLoaded(`${project?.id}`, 0, async () => {
    if (!project) return { files: [], tasks: [] }
    // One that cannot be read does not hide the others.
    const [files, tasks] = await Promise.all([
      project.exists ? listFiles(project.id).catch(() => []) : [],
      listTasks(project.id).catch(() => []),
    ])
    return { files, tasks }
  })
  const [read, setRead] = useState<Chat[]>([])
  /** How many projects are still to be read. */
  const [unread, setUnread] = useState(props.places.length)
  useEffect(() => {
    let gone = false
    // What the user looks at comes first.
    const waiting = props.places.toSorted((a, b) => Number(b.id === project?.id) - Number(a.id === project?.id))
    const readNext = async () => {
      for (let one = waiting.shift(); one && !gone; one = waiting.shift()) {
        const { id } = one
        const tools = await listConversations(id).catch(() => [])
        if (gone) return
        setRead((all) => [...all, ...tools.flatMap((tool) => tool.conversations).map((conversation) => ({ project: id, conversation }))])
        setUnread((count) => count - 1)
      }
    }
    // The records of three tools are read for each, so not all at once.
    for (let i = 0; i < AT_ONCE; i++) readNext()
    return () => void (gone = true)
  }, [])
  /** A project inside another one shares its conversations with it. They belong to the inner one, with the longer path. */
  const chats = useMemo(() => {
    const depth = (chat: Chat) => props.places.find((p) => p.id === chat.project)?.path.length ?? 0
    const all = new Map<string, Chat>()
    for (const chat of read) {
      const key = keyOf(chat.conversation)
      const other = all.get(key)
      if (!other || depth(chat) > depth(other)) all.set(key, chat)
    }
    return [...all.values()]
  }, [read, props.places])
  const titleOf = (c: Conversation) => nameIn(names, c) ?? (c.title ? shortTitle(c.title) : t.untitled)
  const projectName = (id: number) => props.places.find((p) => p.id === id)?.name
  const wanted = query.trim().toLowerCase()
  const items = (): Item[] => {
    const all: Item[] = []
    const add = (item: Omit<Item, 'at'>) => {
      const at = wanted ? rank(item.label, wanted) : 0
      // Letters that are only somewhere in a sentence mean nothing.
      if (at !== null && at < 3) all.push({ ...item, at, group: wanted ? undefined : t.searchGo })
    }
    if (!wanted) {
      const group = t.searchWaiting
      const addAgents = (agents: Now[], group: string) =>
        agents.forEach((agent, i) => {
          const { tool, id, project_id } = agent
          const conversation = chats.find(({ conversation: c }) => c.tool === tool && c.id === id)?.conversation
          all.push({
            key: `agent ${tool} ${id ?? agent.chat ?? `${group} ${i}`}`,
            group,
            icon: tool,
            label: props.nameOf(agent) || (conversation ? titleOf(conversation) : t.programs[tool]),
            where: projectName(project_id),
            at: 0,
            run: () => onTarget(project_id, { agent }),
          })
        })
      const waiting = props.agents.filter((agent) => agent.state === 'waiting')
      const busy = props.agents.filter((agent) => agent.state === 'busy').slice(0, MOST_BUSY)
      addAgents(waiting, group)
      for (const task of props.needy) {
        all.push({
          key: `task ${task.id}`,
          group,
          icon: 'task',
          label: `#${task.id} ${task.title}`,
          where: projectName(task.project_id),
          at: 0,
          run: () => onTarget(task.project_id, { task: task.id }),
        })
      }
      addAgents(busy, t.agentStates.busy)
      const recent = chats
        .filter(({ conversation: c }) => !isArchived(archived, c) && ![...waiting, ...busy].some((agent) => agent.tool === c.tool && agent.id === c.id))
        .sort((a, b) => b.conversation.at - a.conversation.at)
      // The chosen one stays when newer ones push it down.
      for (const { project, conversation } of recent.filter((chat, i) => i < RECENT || keyOf(chat.conversation) === chosen)) {
        all.push({
          key: keyOf(conversation),
          group: t.searchRecent,
          icon: conversation.tool,
          label: titleOf(conversation),
          where: projectName(project),
          at: 0,
          run: () => onTarget(project, { conversation }),
        })
      }
    }
    for (const one of props.projects) {
      if (one.exists) add({ key: `project ${one.id}`, icon: 'folder', label: one.name, where: t.project, run: () => props.onPlace(one.id) })
    }
    if (project?.exists) {
      for (const tool of TOOLS) {
        add({ key: `new ${tool}`, icon: tool, label: t.newChatWith(t.programs[tool]), run: () => onTarget(project.id, { begin: { tool } }) })
      }
    }
    add({ key: 'task', icon: 'plus', label: t.newTask, run: () => actions.add() })
    add({ key: 'overview', icon: 'overview', label: t.overview, run: () => props.onPlace(null) })
    add({ key: 'schedules', icon: 'clock', label: t.schedules, run: () => props.onPlace('schedules') })
    add({ key: 'report', icon: 'receipt', label: t.report, run: () => props.onPlace('report') })
    add({ key: 'settings', icon: 'settings', label: t.settings, run: props.onSettings })
    add({ key: 'help', icon: 'help', label: t.help, run: () => props.onPlace('help') })
    if (!wanted) return all
    for (const topic of GUIDE[props.language]) {
      for (const part of topic.parts) {
        add({ key: `help ${part.id}`, icon: 'help', label: part.title, where: t.help, run: () => props.onHelp(part.id) })
      }
    }
    const mine = found.value?.tasks ?? []
    const others = props.tasks.filter((task) => task.project_id !== project?.id)
    for (const task of [...mine, ...others]) {
      add({
        key: `task ${task.id}`,
        icon: 'task',
        label: `#${task.id} ${task.title}`,
        where: task.project_id === project?.id ? stateName(task, t) : props.projects.find((p) => p.id === task.project_id)?.name,
        run: () => onTarget(task.project_id, { task: task.id }),
      })
    }
    for (const { project: id, conversation } of chats) {
      add({
        key: keyOf(conversation),
        icon: conversation.tool,
        label: titleOf(conversation),
        where: id === project?.id ? t.conversations : `${t.conversations} · ${projectName(id)}`,
        run: () => onTarget(id, { conversation }),
      })
    }
    for (const path of search(found.value?.files ?? [], wanted, MOST)) {
      const name = path.slice(path.lastIndexOf('/') + 1)
      all.push({
        key: `file ${path}`,
        icon: fileIcon(name),
        label: name,
        where: path.slice(0, -name.length - 1),
        at: rank(path, wanted) ?? 3,
        run: () => onTarget(project!.id, { file: path }),
      })
    }
    return all.sort((a, b) => a.at - b.at).slice(0, MOST)
  }
  const shown = items()
  const at = Math.max(0, shown.findIndex((item) => item.key === chosen))
  const go = (by: number) => setChosen(shown[(at + by + shown.length) % Math.max(1, shown.length)]?.key)
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <Dialog title={t.quickOpen} look="spotlight" onClose={props.onClose}>
      {(close) => {
        const pick = (item: Item | undefined) => {
          if (!item) return
          // The dialog gives the focus back first, so that the item can take it.
          close()
          item.run()
        }
        return (
          <div className="quick-open">
            <div className="field-line">
            <Icon name="search" size={22} />
            <input
              autoFocus
              role="combobox"
              aria-label={t.quickOpen}
              aria-expanded
              aria-controls={id}
              aria-activedescendant={shown[at] && `${id}-${at}`}
              placeholder={project ? t.quickOpenHint(project.name) : t.quickOpenAll}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setChosen(undefined)
              }}
              onKeyDown={(e) => {
                // The keys of an input method belong to it.
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') pick(shown[at])
                else if (e.key === 'ArrowDown') go(1)
                else if (e.key === 'ArrowUp') go(-1)
                else return
                e.preventDefault()
              }}
            />
            </div>
            <ul id={id} role="listbox" aria-label={t.quickOpen} ref={list}>
              {shown.map((item, i) => (
                <Fragment key={item.key}>
                  {item.group && item.group !== shown[i - 1]?.group && (
                    <li role="presentation" className="group-name">
                      {item.group}
                    </li>
                  )}
                  <li id={`${id}-${i}`} role="option" aria-selected={i === at} onClick={() => pick(item)}>
                    <Icon name={item.icon} size={18} />
                    <span className="name">{item.label}</span>
                    {item.where && <small>{item.where}</small>}
                  </li>
                </Fragment>
              ))}
            </ul>
            {shown.length === 0 && <p className="empty">{found.value && unread === 0 ? t.nothingFound : t.searching}</p>}
            <footer aria-hidden="true">
              {t.quickOpenKeys.map(([key, does]) => (
                <span key={key}>
                  <kbd>{key}</kbd> {does}
                </span>
              ))}
            </footer>
          </div>
        )
      }}
    </Dialog>
  )
}
