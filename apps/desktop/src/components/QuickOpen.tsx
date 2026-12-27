import { useEffect, useId, useRef, useState } from 'react'
import { type Conversation, listConversations, listFiles, listTasks, type Project, type Subscription, type Task } from '../api'
import { useLoaded } from '../hooks'
import { useTexts } from '../i18n'
import { rank, search } from '../mentions'
import { nameIn, useSettings } from '../settings'
import { Dialog } from './Dialogs'
import { TOOLS } from './Editor'
import { fileIcon, Icon, type IconName } from './Icon'
import type { Place } from './ProjectList'
import type { Target } from './ProjectView'
import { useTaskActions } from './TaskActions'

const MOST = 40

type Item = { key: string; icon: IconName; label: string; where?: string; at: number; run: () => void }

/** On a Mac, Ctrl+K belongs to the text field. */
const isMac = /Mac/.test(navigator.platform)
export const QUICK_KEYS = isMac ? '⌘K' : 'Ctrl+K'

/** Calls `open` for Ctrl+K, except where a program or a dialog needs the keys. */
export function useQuickKeys(open: () => void) {
  const latest = useRef(open)
  latest.current = open
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      const wanted = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (e.key.toLowerCase() !== 'k' || !wanted || e.shiftKey || e.altKey || e.defaultPrevented) return
      if ((e.target as Element).closest?.('.screen') || document.querySelector('dialog[open]')) return
      e.preventDefault()
      latest.current()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}

/** One field that finds projects, files, tasks, conversations and actions. */
export function QuickOpen(props: {
  projects: Project[]
  /** Its files, tasks and conversations can be found. */
  project: Project | undefined
  /** The open ones of all projects. */
  tasks: Task[]
  onPlace: (place: Place) => void
  onTarget: (project: number, target: Target) => void
  onSettings: () => void
  onClose: () => void
}) {
  const t = useTexts()
  const { project, onTarget } = props
  const actions = useTaskActions()
  const { names } = useSettings()
  const id = useId()
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const found = useLoaded(`${project?.id}`, 0, async () => {
    if (!project) return { files: [], tasks: [], conversations: [] }
    // One that cannot be read does not hide the others.
    const [files, tasks, tools] = await Promise.all([
      project.exists ? listFiles(project.id).catch(() => []) : [],
      listTasks(project.id).catch(() => []),
      listConversations(project.id).catch(() => []),
    ])
    const named = tools.flatMap((tool) => tool.conversations).map((c) => ({ ...c, title: nameIn(names, c) ?? c.title }))
    return { files, tasks, conversations: named }
  })
  const wanted = query.trim().toLowerCase()
  const items = (): Item[] => {
    const all: Item[] = []
    const add = (item: Omit<Item, 'at'>) => {
      const at = wanted ? rank(item.label, wanted) : 0
      // Letters that are only somewhere in a sentence mean nothing.
      if (at !== null && at < 3) all.push({ ...item, at })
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
    if (!wanted) return all
    const mine = found.value?.tasks ?? []
    const others = props.tasks.filter((task) => task.project_id !== project?.id)
    for (const task of [...mine, ...others]) {
      add({
        key: `task ${task.id}`,
        icon: 'task',
        label: `#${task.id} ${task.title}`,
        where: task.project_id === project?.id ? t.statuses[task.status] : props.projects.find((p) => p.id === task.project_id)?.name,
        run: () => onTarget(task.project_id, { task: task.id }),
      })
    }
    for (const conversation of found.value?.conversations ?? []) {
      const { tool, id, title } = conversation as Conversation & { tool: Subscription }
      add({
        key: `conversation ${tool} ${id}`,
        icon: tool,
        label: title ?? t.untitled,
        where: t.conversations,
        run: () => onTarget(project!.id, { conversation }),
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
  const at = Math.min(chosen, shown.length - 1)
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <Dialog title={t.quickOpen} onClose={props.onClose}>
      {(close) => {
        const pick = (item: Item | undefined) => {
          if (!item) return
          // The dialog gives the focus back first, so that the item can take it.
          close()
          item.run()
        }
        return (
          <div className="quick-open">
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
                setChosen(0)
              }}
              onKeyDown={(e) => {
                // The keys of an input method belong to it.
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') pick(shown[at])
                else if (e.key === 'ArrowDown') setChosen((at + 1) % Math.max(1, shown.length))
                else if (e.key === 'ArrowUp') setChosen((at - 1 + shown.length) % Math.max(1, shown.length))
                else return
                e.preventDefault()
              }}
            />
            <ul id={id} role="listbox" aria-label={t.quickOpen} ref={list}>
              {shown.map((item, i) => (
                <li key={item.key} id={`${id}-${i}`} role="option" aria-selected={i === at} onClick={() => pick(item)}>
                  <Icon name={item.icon} size={15} />
                  <span className="name">{item.label}</span>
                  {item.where && <small>{item.where}</small>}
                </li>
              ))}
            </ul>
            {shown.length === 0 && <p className="empty">{found.value ? t.nothingFound : t.searching}</p>}
          </div>
        )
      }}
    </Dialog>
  )
}
