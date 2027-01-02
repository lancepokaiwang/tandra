import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { beginProject, ended, type Local, merge, type Now, tasksBeside, TOOL_OF, waitingBeside } from './agents'
import {
  addProject,
  closeWindow,
  countBusyTerminals,
  createProject,
  keepDrawing,
  generalProject,
  listActivity,
  listAgents,
  listDispatchLinks,
  listOpenTasks,
  listProjects,
  notify,
  onCloseRequested,
  type Project,
  readSetup,
  removeProject,
  renameProject,
  restartToUpdate,
  type Subscription,
  type Task,
} from './api'
import { Broken } from './components/Broken'
import { Empty } from './components/Empty'
import { QuietBar } from './components/QuietChoice'
import { ConfirmDialog, Dialog, type NewProject, NewProjectDialog } from './components/Dialogs'
import { FirstSteps } from './components/FirstSteps'
import { Guide, type HelpAt, type Wanted } from './components/Guide'
import { Tour } from './components/Tour'
import type { Go, SettingsPage } from './guide'
import { MenuProvider } from './components/Menu'
import { LOOKS, Notices, noticeText } from './components/Notices'
import { Overview } from './components/Overview'
import { ProjectActionsProvider } from './components/ProjectActions'
import { ProjectIconsProvider } from './components/ProjectIcons'
import { type Place, ProjectList } from './components/ProjectList'
import { ProjectView, type Target, type Visible } from './components/ProjectView'
import { usePulls } from './components/Pulls'
import { QuickOpen, type RecentChats } from './components/QuickOpen'
import { Report } from './components/Report'
import { SchedulesPage } from './components/SchedulesPage'
import { SettingsDialog } from './components/SettingsDialog'
import { TaskActionsProvider } from './components/TaskActions'
import { useUsage } from './components/Usage'
import { useDispatches } from './dispatch'
import { forgetChatDrafts } from './chatDrafts'
import { forgetSent } from './cloud'
import { forgetComments } from './comments'
import { forgetDrafts } from './drafts'
import { useLoaded, useRefresh } from './hooks'
import { write } from './keeping'
import { useShortcuts } from './shortcuts'
import { Icon } from './components/Icon'
import { describeError, detectLanguage, texts, TextsContext } from './i18n'
import { addFinished, collect, needKey, type News, newsOf, type Notice, readNotices, saveNotices, settle, taskNews } from './notices'
import { type Schedule, SchedulesProvider, useSchedules } from './schedules'
import { hasFailed, needOf } from './tasks'
import { currentOutput, volumeFor } from './output'
import { isQuiet, useQuiet } from './quiet'
import { SettingsContext, useSettingsStore } from './settings'
import { arrange, type Entry } from './sidebar'
import { chime } from './sound'
import { forgetTabs } from './tabs'
import { readTaskChats } from './taskChats'
import { useUpdates } from './updates'

/** The overview asks git about every project, so it does that less often. */
const OVERVIEW_MS = 5000
/** Without the focus three times as long, which is still less than 10 s. */
const AGENTS_MS = 2500
/** The window must not wait longer for an answer before it closes. */
const ASK_MS = 2000

const PLACE = 'tandra.place'
/** What was selected when Tandra was closed. */
function readPlace(): Place {
  try {
    const place: unknown = JSON.parse(localStorage.getItem(PLACE) ?? 'null')
    return typeof place === 'number' || place === 'schedules' || place === 'report' || place === 'help' ? place : null
  } catch {
    return null
  }
}

/** Always the same one, so that nothing is done again for it. */
const NONE: Project[] = []

/** What is enough to find the task that a chat works on. */
type Chatting = Pick<Now, 'project_id' | 'id' | 'chat'> & { tool?: Subscription }

export function App() {
  const [settings, changeSettings] = useSettingsStore()
  const [settingsOpen, setSettingsOpen] = useState<{ page?: SettingsPage }>()
  const quiet = useQuiet(settings.quiet)
  const updates = useUpdates(settings.autoUpdate)
  const [projects, setProjects] = useState<Project[]>()
  const [selected, setSelected] = useState<Place>(readPlace)
  // Projects that were opened once stay mounted, so their terminals go on.
  const [visited, setVisited] = useState<number[]>(typeof selected === 'number' ? [selected] : [])
  const [live, setLive] = useState<Record<number, number>>({})
  const [listError, setListError] = useState<unknown>()
  const [actionError, setActionError] = useState<unknown>()
  // An answer counts only if nothing newer has happened since the question.
  const version = useRef(0)
  const [refresh] = useRefresh(true, OVERVIEW_MS)
  /** Counts the changes of tasks that the user has made by hand. */
  const [edits, setEdits] = useState(0)
  const [deleted, setDeleted] = useState<number[]>([])
  const tasks = useLoaded('tasks', refresh, listOpenTasks, edits)
  const activity = useLoaded('activity', refresh, listActivity, 0, selected !== null)
  const usage = useUsage((selected === null || settings.usageRings) && !!projects?.length, refresh)
  const shown = projects?.filter((p) => p.exists && !p.general && (selected === null || p.id === selected)) ?? []
  const pulls = usePulls(shown.map((p) => p.id), refresh)
  const [look] = useRefresh(true, AGENTS_MS)
  const sessions = useLoaded('agents', look, listAgents)
  const [local, setLocal] = useState<Record<number, Local[]>>({})
  const agents = useMemo(() => merge(sessions.value ?? [], local), [sessions.value, local])
  const before = useRef<Now[]>([])
  /** Where the user was when the tour began. */
  const [touring, setTouring] = useState<{ from: Place }>()
  /** The tour opens a project by itself, so that is no look at what is new there. */
  const looked = touring ? null : selected
  const [news, setNews] = useState<number[]>([])
  useEffect(() => {
    const over = ended(before.current, agents).map((agent) => agent.project_id)
    before.current = agents
    const unseen = over.filter((id) => id !== selected || !document.hasFocus())
    if (unseen.length > 0) setNews((ids) => [...new Set([...ids, ...unseen])])
  }, [agents])
  useEffect(() => {
    const seen = () => setNews((ids) => (ids.some((id) => id === looked) ? ids.filter((id) => id !== looked) : ids))
    seen()
    window.addEventListener('focus', seen)
    return () => window.removeEventListener('focus', seen)
  }, [looked])
  const load = useCallback(async () => {
    const asked = ++version.current
    try {
      const list = await listProjects()
      if (asked !== version.current) return
      // The same objects as before, unless something has changed.
      setProjects((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list))
      setListError(undefined)
    } catch (e) {
      if (asked === version.current) setListError(e)
    }
  }, [])
  const [runs, runner] = useDispatches(projects, load, setActionError, ({ id: run, project_id, task_id: task, kind, title }, { status, accepted }) => {
    // The task tells it, so it is read at once.
    if (status !== 'finished') return setEdits((n) => n + 1)
    // Nobody goes on with work that was sent back, so the user has to know.
    if (kind === 'review' && accepted === false) {
      announce([{ project_id, kind: 'returned', title: `#${task} ${title}`, session: null, task, chat: chatted.current.get(run) }])
      return
    }
    const id = ++lastNotice.current
    setNotices((all) => addFinished(all, project_id, { task, kind, title, at: new Date().toISOString() }, id))
  })
  // Their projects are opened in the back, and stay open for the chats.
  useEffect(() => setVisited((ids) => [...new Set([...ids, ...runs.map((run) => run.project_id)])]), [runs])
  /** The task that was clicked in the overview. A new object for each click. */
  const [target, setTarget] = useState<{ project: number } & Target>()

  const language =
    settings.language === 'system' ? detectLanguage(navigator.languages) : settings.language
  const t = texts[language]
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const [notices, setNotices] = useState<Notice[]>(readNotices)
  /** `running` also unfolds what the agents do now. */
  const [noticesOpen, setNoticesOpen] = useState<boolean | 'running'>(false)
  useEffect(() => saveNotices(notices), [notices])
  const lastNotice = useRef(Math.max(0, ...notices.map((one) => one.id)))
  /** What can be seen of each project if it is selected, as JSON. */
  const [visible, setVisible] = useState<Record<number, string>>({})
  const tellVisible = useCallback((id: number, now: string) => setVisible((all) => ({ ...all, [id]: now })), [])
  /** Whether the user looks at what the news is about. */
  const sees = (one: Omit<News, 'kind'> & Pick<Notice, 'kind'>) => {
    if (one.kind === 'schedule') return selected === 'schedules' && document.hasFocus()
    if (looked === null || one.project_id !== looked || !visible[Number(looked)] || !document.hasFocus()) return false
    const now = JSON.parse(visible[Number(looked)]!) as Visible
    if (one.task !== undefined && now.tasks.includes(one.task)) return true
    if (one.chat) return now.chats.includes(one.chat)
    if (one.task !== undefined) return false
    return now.terminal === 'shell' || (now.terminal !== null && now.terminal === one.tool)
  }
  // `refresh` changes when the focus comes back.
  useEffect(() => {
    if (notices.some((one) => !one.read && sees(one))) {
      setNotices((all) => all.map((one) => (!one.read && sees(one) ? { ...one, read: true } : one)))
    }
  }, [notices, visible, looked, refresh])
  /** For a click on a message of the system, which can come much later. */
  const clicked = useRef<(one: News) => void>(() => {})
  const announce = (all: News[]) => {
    if (all.length === 0) return
    const news = all.map((one) => (one.task === undefined && one.chat ? { ...one, title: taskOf({ ...one, id: one.session }) ?? one.title } : one))
    const at = new Date().toISOString()
    // The words are only for the message of the system, and are not kept.
    const fresh = news.map(({ text: _, ...one }): Notice => ({ ...one, id: ++lastNotice.current, at, read: sees(one) }))
    setNotices((all) => collect(all, fresh))
    const unseen = news.filter((_, i) => !fresh[i]!.read)
    // They are in the list, and nothing else happens.
    if (unseen.length === 0 || isQuiet(settings.quiet)) return
    // One sound for all, and the one that needs the user counts most.
    const first = unseen.find((one) => LOOKS[one.kind] === 'waiting') ?? unseen[0]!
    if (settings.sound) {
      const sound = settings.sounds[LOOKS[first.kind]]
      currentOutput().then((output) => chime(sound, volumeFor(settings, output)))
    }
    if (!settings.notify || document.hasFocus()) return
    for (const one of unseen) {
      const name = projects?.find((p) => p.id === one.project_id)?.name
      // The notice in the window is still there if the system shows none.
      const what = noticeText(one, t)
      const body = LOOKS[one.kind] === 'failed' ? [what, one.text].filter(Boolean).join('\n') : (one.text ?? what)
      notify([name, one.title].filter(Boolean).join(' · ') || 'Tandra', body, () => clicked.current(one)).catch(() => {})
    }
  }
  /** Undefined until the first list of agents is there. What was before is no news. */
  const known = useRef<{ local: Record<number, Local[]>; agents: Now[] }>(undefined)
  useEffect(() => {
    if (!sessions.value) return
    const now = { local, agents }
    const news = known.current ? newsOf(known.current, now) : []
    known.current = now
    // The records of the tools do not know each chat, or not yet.
    const over = news.filter((one) => one.kind !== 'waiting' && (one.project_id !== selected || !document.hasFocus()))
    if (over.length > 0) setNews((ids) => [...new Set([...ids, ...over.map((one) => one.project_id)])])
    announce(news)
  }, [local, agents, sessions.value])
  /** The dispatches that had a chat in this window, which says itself what it asks. */
  const chatted = useRef(new Map<number, string>())
  useEffect(() => {
    for (const { id } of runs) {
      const chat = runner.chatOf(id)
      if (chat) chatted.current.set(id, chat)
    }
  }, [runs, runner, local])
  /** The tasks that the user has changed by hand, until they are read again. */
  const touched = useRef(new Set<number>())
  const needs = useRef<Set<string>>(undefined)
  useEffect(() => {
    if (!tasks.value) return
    const news = needs.current ? taskNews(needs.current, tasks.value) : []
    needs.current = new Set(tasks.value.flatMap((task) => needKey(task) ?? []))
    const told = tasks.value.filter((task) => {
      const { latest_dispatch: dispatch } = task
      if (touched.current.has(task.id)) return true
      if (!dispatch || dispatch.status === 'pending') return false
      // The user knows what they have stopped, and else only the task tells that its run has failed.
      return hasFailed(dispatch) ? dispatch.reason === 'stopped' : chatted.current.has(dispatch.id)
    })
    touched.current.clear()
    setNotices((all) => settle(all, tasks.value!))
    const fresh = news.filter((one) => !told.some((task) => task.id === one.task))
    const chatOf = (id?: number) => chatted.current.get(tasks.value!.find((task) => task.id === id)?.latest_dispatch?.id ?? 0)
    // Who looks at its chat sees it, too.
    announce(fresh.map((one) => ({ ...one, chat: chatOf(one.task) })))
  }, [tasks.value])
  /** The chats that wait, beside the tasks that do. */
  const askedIn = [...new Set(agents.filter((one) => one.state === 'waiting' && one.id).map((one) => one.project_id))].sort((a, b) => a - b)
  // Tells which task a conversation belongs to, also one in another window.
  const links = useLoaded(askedIn.join(), refresh, async () => {
    const all = await Promise.all(
      askedIn.map(async (project) => [
        ...(await listDispatchLinks(project).catch(() => [])).map((one) => ({ task: one.task_id, tool: TOOL_OF[one.agent], id: one.conversation })),
        ...readTaskChats(project),
      ]),
    )
    return all.flat()
  })
  const isOf = (agent: Chatting, task: Task) =>
    task.project_id === agent.project_id &&
    ((agent.chat !== undefined && !!task.latest_dispatch && runner.chatOf(task.latest_dispatch.id) === agent.chat) ||
      !!links.value?.some((one) => one.task === task.id && one.tool === agent.tool && one.id === agent.id))
  const asking = waitingBeside(agents, tasks.value ?? [], isOf)
  /** The chat of a dispatch has the name of its task, because its first words are those of Tandra. */
  const taskOf = (agent: Chatting) => {
    const run = runs.find((one) => agent.chat !== undefined && one.project_id === agent.project_id && runner.chatOf(one.id) === agent.chat)
    if (run) return `#${run.task_id} ${run.title}`
    const task = tasks.value?.find((one) => isOf(agent, one))
    return task && `#${task.id} ${task.title}`
  }
  const localOf = (agent: Now) => (agent.chat ? local[agent.project_id]?.find((one) => one.chat === agent.chat) : undefined)
  /** What this window calls it, if it knows more than the records. */
  const nameOf = (agent: Now) => taskOf(agent) ?? localOf(agent)?.title
  const waiting = (tasks.value?.filter((task) => needOf(task)).length ?? 0) + asking.length
  const needy = tasks.value?.filter((task) => needOf(task) === 'allow') ?? []
  const showNotices = (open: boolean | 'running') => {
    setNoticesOpen(open)
    // They are marked as new while the user reads them.
    if (!open) setNotices((all) => all.map((one) => (one.read ? one : { ...one, read: true })))
  }
  /** What waits for the user counts until it is answered. */
  const unseen =
    agents.filter((agent) => agent.state === 'waiting').length +
    needy.length +
    notices.filter((one) => !one.read && one.kind !== 'waiting' && one.kind !== 'allow').length

  const select = (id: Place) => {
    setActionError(undefined)
    setSelected(id)
    if (typeof id === 'number') setVisited((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }

  useEffect(() => void write(PLACE, selected), [selected])
  // The project can be gone since the last time.
  useEffect(() => {
    if (projects && typeof selected === 'number' && !projects.some((p) => p.id === selected)) setSelected(null)
  }, [projects, selected])

  const openTask = (project: number, task: number) => {
    select(project)
    setTarget({ project, task })
  }

  const openTarget = (project: number, target: Target) => {
    select(project)
    setTarget({ project, ...target })
  }
  const openNotice = ({ kind, tool, session, project_id, chat, mine, task }: News) => {
    if (kind === 'schedule') return select('schedules')
    if (task !== undefined) return openTask(project_id, task)
    if (!tool) return
    const now = agents.find((one) => one.project_id === project_id && one.tool === tool && one.id === session)
    const agent = now ?? { tool, id: session, project_id, chat, state: 'idle', since: null }
    openTarget(project_id, { agent, mine: mine || chat !== undefined })
  }
  const [quick, setQuick] = useState(false)
  clicked.current = (one) => {
    if (one.kind !== 'schedule' && !projects?.find((p) => p.id === one.project_id)?.exists) return
    // Nothing may lie above what is opened.
    setSettingsOpen(undefined)
    setQuick(false)
    if (noticesOpen) showNotices(false)
    openNotice(one)
  }
  /** What the search has read of the conversations a moment ago. */
  const recentChats = useRef<RecentChats>(new Map())
  useShortcuts({
    search: () => setQuick(true),
    help: () => {
      if (noticesOpen) showNotices(false)
      select('help')
    },
    settings: () => setSettingsOpen({}),
    lists: typeof selected === 'number' ? () => changeSettings(({ browse }) => ({ browse: !browse })) : undefined,
  })
  const [helpAt, setHelpAt] = useState<HelpAt>({ query: '' })
  const [helpPart, setHelpPart] = useState<Wanted>()
  /** The project that the user has looked at last. The help and the tour show things in it. */
  const [lastProject, setLastProject] = useState<number>()
  useEffect(() => {
    if (typeof selected === 'number') setLastProject(selected)
  }, [selected])

  // Projects can also be added on the command line, and folders can be moved
  // away. `refresh` changes with the focus, too.
  useEffect(() => {
    load()
  }, [load, refresh])

  const enter = (project: Project, show = true) => {
    version.current++
    setProjects((list = []) => [...list.filter((p) => p.id !== project.id), project])
    if (show) select(project.id)
  }
  /** Whether the first steps are shown. Not known until the first list is there. */
  const [starting, setStarting] = useState<boolean>()
  useEffect(() => {
    if (projects) setStarting((now) => now ?? projects.every((p) => p.general))
  }, [projects])
  /** Whoever is at the first steps stays there, because the others are still to do. */
  const atStart = !!starting && selected === null
  const add = async () => {
    const project = await addProject()
    if (project) enter(project, !atStart)
  }
  /** Whether the user has left the first steps for a chat, before the one about the shared records. */
  const [leftStart, setLeftStart] = useState(false)
  /** Whether a tool has no shared records yet. */
  const [unlinked, setUnlinked] = useState(false)
  useEffect(() => {
    // They can be connected in the settings and in the first steps, so this looks again after both.
    if (!leftStart || selected === null || settingsOpen) return
    let over = false
    // The text for the agents in the project is not what this is about.
    readSetup(null, t.languageCode).then(
      ({ changes, connected }) => {
        if (over) return
        // What is missing can also be a rule that only makes it easier.
        const open = changes.length > 0 && Object.values(connected).some((one) => !one)
        setUnlinked(open)
        if (!open) setLeftStart(false)
      },
      // The settings say what is wrong with it.
      () => {},
    )
    return () => {
      over = true
    }
  }, [leftStart, selected, !settingsOpen])
  /** Without the place for chats that belong to none. */
  const folders = useMemo(() => projects?.filter((p) => !p.general), [projects])
  const arranged = (tree: Entry[]) => arrange(tree, folders?.map((p) => p.id) ?? [])
  /** While the list is not known, nothing is taken out of the order. */
  const changeTree = (change: (tree: Entry[]) => Entry[]) =>
    changeSettings(({ projectTree }) => ({ projectTree: change(folders ? arranged(projectTree) : projectTree) }))
  const general = projects?.find((p) => p.general)
  const present = folders?.filter((p) => p.exists) ?? []
  const example = present.find((p) => p.id === lastProject) ?? present[0]
  const goTo = (go: Go) => {
    if ('settings' in go) return setSettingsOpen({ page: go.settings })
    if ('tab' in go) return example && openTarget(example.id, { tab: go.tab })
    if (go.place === 'chats') return openGeneral()
    if (go.place === 'notices') return showNotices(true)
    if (go.place === 'search') return setQuick(true)
    select(go.place === 'overview' ? null : go.place)
  }
  const [offering, setOffering] = useState(false)
  const openGeneral = () =>
    general ? select(general.id) : generalProject().then(enter).catch(setActionError)
  /** Its project works in the back, so the user is not taken away from what they do. */
  const run = (one: Schedule, behind: boolean) => {
    const { project } = one
    setVisited((ids) => (ids.includes(project) ? ids : [...ids, project]))
    if (one.chat) setTarget({ project, remind: one, behind })
    else setTarget({ project, start: one, behind })
  }
  /** Nobody may be there to read the line at the top, so it is news, too. */
  const missed = ({ project, title }: Schedule, why: string) => {
    setActionError(why)
    announce([{ project_id: project, kind: 'schedule', title, text: why, session: null }])
  }
  /** One after the other, because a project looks at one target at a time. */
  const [waitingRuns, setWaitingRuns] = useState<Schedule[]>([])
  useEffect(() => {
    const [first, ...others] = waitingRuns
    if (!first) return
    run(first, true)
    setWaitingRuns(others)
  }, [waitingRuns])
  const schedules = useSchedules(projects !== undefined, {
    canRun: (one) => !!projects?.some((p) => p.id === one.project && p.exists),
    onRun: (one) => setWaitingRuns((all) => [...all, one]),
    onBlocked: (one) => missed(one, t.scheduleFailed(one.title)),
    onUnwritten: (one) => missed(one, t.scheduleUnwritten(one.title)),
  })
  const [creating, setCreating] = useState(false)
  const create = async ({ parent, name, purpose, git, agent, icon }: NewProject) => {
    const project = await createProject(parent, name, purpose, git)
    // The project is there also without it. It is kept first, because the list looks for it once.
    const problem = icon && (await keepDrawing(project.id, icon).then(() => undefined, (e: unknown) => ({ e })))
    enter(project, !atStart || !!agent)
    if (problem) setActionError(problem.e)
    if (!agent) return
    const message = beginProject(name, purpose, t.languageName)
    setTarget({ project: project.id, begin: { tool: agent, message } })
    if (atStart) setLeftStart(true)
  }
  const rename = async (project: Project, name: string) => {
    await renameProject(project.id, name)
    version.current++
    setProjects((list) => list?.map((old) => (old.id === project.id ? { ...old, name } : old)))
  }
  const remove = async ({ id }: Project) => {
    await removeProject(id)
    version.current++
    // Its view ends its chats and terminals when it is gone.
    setProjects((list) => list?.filter((old) => old.id !== id))
    setVisited((ids) => ids.filter((one) => one !== id))
    setNotices((all) => all.filter((one) => one.project_id !== id))
    setLive(({ [id]: _, ...rest }) => rest)
    setLocal(({ [id]: _, ...rest }) => rest)
    if (selected === id) setSelected(null)
    forgetDrafts(id)
    forgetChatDrafts(id)
    forgetTabs(id)
    forgetComments(id)
    forgetSent(id)
    schedules.forget(id)
  }

  const locals = useRef(local)
  locals.current = local
  /** What would end with the window, or nothing. */
  const countWork = async () => {
    const chats = Object.values(locals.current).flat().filter((one) => one.open).length
    const late = new Promise<number>((done) => setTimeout(done, ASK_MS, 0))
    const terminals = await Promise.race([countBusyTerminals().catch(() => 0), late])
    return chats + terminals > 0 ? { chats, terminals } : undefined
  }
  /** Asks before the window closes, or before it starts again with an update. */
  const [leaving, setLeaving] = useState<{ chats: number; terminals: number; update: boolean }>()
  /** All that is kept for the next time is written down when the page goes. */
  const writeDown = () => window.dispatchEvent(new Event('pagehide'))
  useEffect(
    () =>
      onCloseRequested(async () => {
        const work = await countWork()
        if (work) setLeaving({ ...work, update: false })
        else writeDown()
        return !work
      }),
    [],
  )
  const restart = () => {
    writeDown()
    return restartToUpdate()
  }
  const update = async () => {
    setActionError(undefined)
    const work = await countWork()
    if (work) setLeaving({ ...work, update: true })
    else restart().catch(setActionError)
  }

  const countLive = useCallback(
    (id: number, count: number) => setLive((all) => ({ ...all, [id]: count })),
    [],
  )

  const tellLocal = useCallback(
    (id: number, now: Local[]) => setLocal((all) => ({ ...all, [id]: now })),
    [],
  )

  return (
    <TextsContext value={t}>
      <SettingsContext value={settings}>
        <SchedulesProvider value={schedules}>
        <MenuProvider onError={setActionError}>
          <TaskActionsProvider
            projects={folders?.filter((p) => p.exists) ?? []}
            onChange={(id, gone) => {
              touched.current.add(id)
              setEdits((n) => n + 1)
              if (gone) setDeleted((all) => [...all, id])
            }}
          >
            <ProjectIconsProvider projects={folders ?? NONE}>
            <ProjectActionsProvider live={live} onRename={rename} onRemove={remove}>
              <div className={settings.sidebarPinned ? 'app' : 'app narrow'}>
                <Broken>
                  <ProjectList
                    projects={folders ?? []}
                    tree={arranged(settings.projectTree)}
                    onTree={changeTree}
                    places={settings.places}
                    onPlaces={(places) => changeSettings({ places })}
                    usage={settings.usageRings ? usage : null}
                    general={general}
                    onGeneral={openGeneral}
                    selected={selected}
                    waiting={waiting}
                    agents={agents}
                    needy={needy.map((task) => task.project_id)}
                    news={news}
                    live={live}
                    onSelect={select}
                    onAddExisting={add}
                    onCreate={() => setCreating(true)}
                    unseen={unseen}
                    quiet={quiet}
                    onNotices={() => showNotices(!noticesOpen)}
                    onQuickOpen={() => setQuick(true)}
                    onSettings={() => setSettingsOpen({})}
                    update={updates.status?.ready ?? null}
                    onUpdate={update}
                    pinned={settings.sidebarPinned}
                    onPin={(sidebarPinned) => changeSettings({ sidebarPinned })}
                  />
                </Broken>
                {noticesOpen && (
                  <Broken onClose={() => showNotices(false)}>
                    <Notices
                      agents={agents}
                      tasks={tasksBeside(agents, tasks.value ?? [], isOf)}
                      nameOf={nameOf}
                      saidOf={(agent) => localOf(agent)?.said}
                      unfolded={noticesOpen === 'running'}
                      projects={projects ?? []}
                      refresh={refresh}
                      notices={notices}
                      quiet={quiet}
                      onQuiet={(quiet) => changeSettings({ quiet })}
                      onAgent={(agent) => {
                        showNotices(false)
                        openTarget(agent.project_id, { agent })
                      }}
                      onNotice={(notice) => {
                        showNotices(false)
                        openNotice(notice)
                      }}
                      onTask={(project, task) => {
                        showNotices(false)
                        openTask(project, task)
                      }}
                      onClear={() => setNotices([])}
                      onClose={() => showNotices(false)}
                    />
                  </Broken>
                )}
                <main>
                  <QuietBar quiet={quiet} onEnd={() => changeSettings({ quiet: null })} />
                  {[listError, actionError].map(
                    (error, i) =>
                      error !== undefined && (
                        <div key={i} className="error banner">
                          <p role="alert">{describeError(error, t)}</p>
                          {(error as { code?: unknown } | null)?.code === 'store' && (
                            <button onClick={() => setSettingsOpen({ page: 'records' })}>{t.findReason}</button>
                          )}
                          <button
                            className="ghost"
                            aria-label={t.dismiss}
                            title={t.dismiss}
                            onClick={() => (i === 0 ? setListError(undefined) : setActionError(undefined))}
                          >
                            <Icon name="close" size={14} />
                          </button>
                        </div>
                      ),
                  )}
                  {leftStart && unlinked && selected !== null && (
                    <div className="banner tip">
                      <Icon name="plug" />
                      <p role="status">{t.recordsMissing}</p>
                      <button
                        onClick={() => setSettingsOpen({ page: 'records' })}
                      >
                        {t.recordsSetUp}
                      </button>
                      <button className="ghost" aria-label={t.dismiss} title={t.dismiss} onClick={() => setLeftStart(false)}>
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  )}
                  {starting && folders && selected === null && (
                    <FirstSteps
                      projects={folders}
                      onAddExisting={() => {
                        setActionError(undefined)
                        add().catch(setActionError)
                      }}
                      onCreate={() => setCreating(true)}
                      onDone={() => {
                        setStarting(false)
                        setLeftStart(false)
                        if (folders.length === 0 || settings.knowsTour) return
                        changeSettings({ knowsTour: true })
                        setOffering(true)
                      }}
                    />
                  )}
                  {starting === false && folders?.length === 0 && selected === null && (
                    <Empty icon="folder" text={t.noProjects}>
                      <div className="choices-of-step">
                        <button
                          className="primary"
                          onClick={() => {
                            setActionError(undefined)
                            add().catch(setActionError)
                          }}
                        >
                          <Icon name="folder" size={14} />
                          {t.addExisting}
                        </button>
                        <button onClick={() => setCreating(true)}>
                          <Icon name="plus" size={14} />
                          {t.createNew}
                        </button>
                      </div>
                      <button className="link" onClick={() => setStarting(true)}>
                        {t.backToFirstSteps}
                      </button>
                    </Empty>
                  )}
                  {starting === false && folders && folders.length > 0 && selected === null && (
                    <Broken>
                      <Overview
                        projects={folders}
                        tasks={tasks}
                        live={live}
                        refresh={refresh}
                        agents={agents}
                        asking={asking}
                        places={projects ?? []}
                        onAgent={(agent) => openTarget(agent.project_id, { agent })}
                        onNotices={() => showNotices(noticesOpen ? false : 'running')}
                        onWidgets={(widgets) => changeSettings({ widgets })}
                        activity={activity.value}
                        usage={usage}
                        pulls={pulls}
                        onSelect={select}
                        onTask={openTask}
                      />
                    </Broken>
                  )}
                  {projects && selected === 'schedules' && (
                    <Broken>
                      <SchedulesPage
                        schedules={schedules}
                        projects={projects}
                        refresh={refresh}
                        onRun={(one) => {
                          select(one.project)
                          run(one, false)
                        }}
                        onOpen={({ project, tool, chat }) => openTarget(project, { open: { tool, id: chat! } })}
                      />
                    </Broken>
                  )}
                  {selected === 'help' && (
                    <Broken>
                      <Guide
                        language={language}
                        wanted={helpPart}
                        onReached={() => setHelpPart(undefined)}
                        at={helpAt}
                        onAt={setHelpAt}
                        hasProject={!!example}
                        onGo={goTo}
                        onTour={() => setTouring({ from: selected })}
                      />
                    </Broken>
                  )}
                  {projects && selected === 'report' && <Broken><Report projects={projects} /></Broken>}
                  {projects
                    ?.filter((p) => visited.includes(p.id))
                    .map((p) => (
                      <Broken key={p.id} hidden={p.id !== selected}>
                        <ProjectView
                          project={p}
                          schedules={schedules}
                          active={p.id === selected}
                          target={target?.project === p.id ? target : undefined}
                          edits={edits}
                          deleted={deleted}
                          browse={settings.browse}
                          onSettings={changeSettings}
                          agents={agents}
                          pulls={pulls}
                          runs={runs.filter((run) => run.project_id === p.id)}
                          runner={runner}
                          onLive={countLive}
                          onLocal={tellLocal}
                          onError={setActionError}
                          onMissed={missed}
                          onVisible={tellVisible}
                          onTasks={() => setEdits((n) => n + 1)}
                          onDeleted={() => {
                            // What is still being read goes into the old one.
                            recentChats.current = new Map()
                          }}
                          onCheck={load}
                          onProject={(saved) => {
                            // A list that is being read may not have it yet.
                            version.current++
                            setProjects((list) => list?.map((old) => (old.id === saved.id ? saved : old)))
                          }}
                        />
                      </Broken>
                    ))}
                </main>
              </div>
              <Broken
                onClose={() => {
                  setSettingsOpen(undefined)
                  setQuick(false)
                  setOffering(false)
                  setTouring(undefined)
                  setLeaving(undefined)
                  setCreating(false)
                }}
              >
              {settingsOpen && (
                <SettingsDialog
                  settings={settings}
                  onChange={changeSettings}
                  updates={updates}
                  projects={folders?.filter((p) => p.exists) ?? []}
                  page={settingsOpen.page}
                  onClose={() => setSettingsOpen(undefined)}
                />
              )}
              {quick && (
                <QuickOpen
                  recent={recentChats.current}
                  projects={folders ?? []}
                  places={projects ?? []}
                  project={projects?.find((p) => p.id === selected)}
                  tasks={tasks.value ?? []}
                  needy={tasksBeside(agents, tasks.value ?? [], isOf)}
                  agents={agents}
                  nameOf={nameOf}
                  onPlace={select}
                  onTarget={openTarget}
                  onSettings={() => setSettingsOpen({})}
                  onHelp={(part) => {
                    select('help')
                    setHelpPart({ part })
                  }}
                  language={language}
                  onClose={() => setQuick(false)}
                />
              )}
              {offering && (
                <Dialog title={t.tourOffer} onClose={() => setOffering(false)}>
                  {(close) => (
                    <div>
                      <p>{t.tourOfferText}</p>
                      <footer>
                        <button onClick={close}>{t.noThanks}</button>
                        <button
                          autoFocus
                          className="primary"
                          onClick={() => {
                            close()
                            setTouring({ from: selected })
                          }}
                        >
                          {t.startTour}
                        </button>
                      </footer>
                    </div>
                  )}
                </Dialog>
              )}
              {touring && (
                <Tour
                  hasProject={!!example}
                  onStep={(inProject) => {
                    if (inProject && example) select(example.id)
                  }}
                  onClose={() => {
                    setTouring(undefined)
                    select(touring.from)
                  }}
                />
              )}
              {leaving && (
                <ConfirmDialog
                  title={t.quitTitle}
                  texts={[
                    ...(leaving.chats > 0 ? [t.quitChats(leaving.chats)] : []),
                    ...(leaving.terminals > 0 ? [t.quitTerminals(leaving.terminals)] : []),
                    t.quitKept,
                  ]}
                  act={leaving.update ? t.stopAndUpdate : t.stopAndClose}
                  onAct={() => {
                    if (leaving.update) return restart()
                    writeDown()
                    return closeWindow()
                  }}
                  onClose={() => setLeaving(undefined)}
                />
              )}
              {creating && (
                <NewProjectDialog
                  parent={parentOf(folders?.at(-1)?.path ?? '')}
                  onCreate={create}
                  onClose={() => setCreating(false)}
                />
              )}
              </Broken>
            </ProjectActionsProvider>
            </ProjectIconsProvider>
          </TaskActionsProvider>
        </MenuProvider>
        </SchedulesProvider>
      </SettingsContext>
    </TextsContext>
  )
}

const parentOf = (path: string) => path.replace(/[\\/][^\\/]*[\\/]?$/, '')
