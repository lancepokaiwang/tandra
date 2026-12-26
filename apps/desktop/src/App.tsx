import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { beginProject, ended, type Local, merge, type Now } from './agents'
import {
  addProject,
  createProject,
  generalProject,
  listActivity,
  listAgents,
  listOpenTasks,
  listProjects,
  notify,
  type Project,
  removeProject,
  renameProject,
  restartToUpdate,
  type Subscription,
} from './api'
import { type NewProject, NewProjectDialog } from './components/Dialogs'
import { MenuProvider } from './components/Menu'
import { Notices } from './components/Notices'
import { Overview } from './components/Overview'
import { ProjectActionsProvider } from './components/ProjectActions'
import { type Place, ProjectList } from './components/ProjectList'
import { ProjectView } from './components/ProjectView'
import { usePulls } from './components/Pulls'
import { Report } from './components/Report'
import { SchedulesPage } from './components/SchedulesPage'
import { SettingsDialog } from './components/SettingsDialog'
import { TaskActionsProvider } from './components/TaskActions'
import { useUsage } from './components/Usage'
import { useDispatches } from './dispatch'
import { forgetDrafts } from './drafts'
import { useLoaded, useRefresh } from './hooks'
import { describeError, detectLanguage, texts, TextsContext } from './i18n'
import { MOST, newsOf, type Notice } from './notices'
import { type Schedule, useSchedules } from './schedules'
import { needOf } from './tasks'
import { SettingsContext, useSettingsStore } from './settings'
import { chime } from './sound'
import { useUpdates } from './updates'

/** The overview asks git about every project, so it does that less often. */
const OVERVIEW_MS = 5000
/** Without the focus three times as long, which is still less than 10 s. */
const AGENTS_MS = 2500

export function App() {
  const [settings, changeSettings] = useSettingsStore()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const updates = useUpdates(settings.autoUpdate)
  const [projects, setProjects] = useState<Project[]>()
  const [selected, setSelected] = useState<Place>(null)
  // Projects that were opened once stay mounted, so their terminals go on.
  const [visited, setVisited] = useState<number[]>([])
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
  const activity = useLoaded('activity', refresh, listActivity)
  const usage = useUsage(selected === null && !!projects?.length, refresh)
  const shown = projects?.filter((p) => p.exists && !p.general && (selected === null || p.id === selected)) ?? []
  const pulls = usePulls(shown.map((p) => p.id), refresh)
  const [look] = useRefresh(true, AGENTS_MS)
  const sessions = useLoaded('agents', look, listAgents)
  const [local, setLocal] = useState<Record<number, Local[]>>({})
  const agents = useMemo(() => merge(sessions.value ?? [], local), [sessions.value, local])
  const before = useRef<Now[]>([])
  const [news, setNews] = useState<number[]>([])
  useEffect(() => {
    const over = ended(before.current, agents).map((agent) => agent.project_id)
    before.current = agents
    const unseen = over.filter((id) => id !== selected || !document.hasFocus())
    if (unseen.length > 0) setNews((ids) => [...new Set([...ids, ...unseen])])
  }, [agents])
  useEffect(() => {
    const seen = () => setNews((ids) => (ids.some((id) => id === selected) ? ids.filter((id) => id !== selected) : ids))
    seen()
    window.addEventListener('focus', seen)
    return () => window.removeEventListener('focus', seen)
  }, [selected])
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
  const [runs, runner] = useDispatches(projects, load, setActionError)
  // Their projects are opened in the back, and stay open for the chats.
  useEffect(() => setVisited((ids) => [...new Set([...ids, ...runs.map((run) => run.project_id)])]), [runs])
  /** The task that was clicked in the overview. A new object for each click. */
  const [target, setTarget] = useState<
    { project: number } & ({ task: number } | { agent: Now } | { begin: { tool: Subscription; message: string } })
  >()

  const language =
    settings.language === 'system' ? detectLanguage(navigator.languages) : settings.language
  const t = texts[language]
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const [notices, setNotices] = useState<Notice[]>([])
  const [noticesOpen, setNoticesOpen] = useState(false)
  const lastNotice = useRef(0)
  /** Undefined until the first list of agents is there. What was before is no news. */
  const known = useRef<{ local: Record<number, Local[]>; agents: Now[] }>(undefined)
  useEffect(() => {
    if (!sessions.value) return
    const now = { local, agents }
    const news = known.current ? newsOf(known.current, now) : []
    known.current = now
    if (news.length === 0) return
    const focused = document.hasFocus()
    const at = new Date().toISOString()
    const fresh = news.map((one) => {
      // The user looks at the project, and sees it there.
      const read = focused && one.project_id === selected
      return { ...one, id: ++lastNotice.current, at, read }
    })
    setNotices((all) => [...fresh.toReversed(), ...all].slice(0, MOST))
    const unseen = fresh.filter((one) => !one.read)
    if (unseen.length === 0) return
    // One sound for all, and the one that needs the user counts most.
    if (settings.sound) chime((unseen.find((one) => one.kind === 'waiting') ?? unseen[0]!).kind)
    if (!settings.notify || focused) return
    for (const { kind, tool, title, project_id } of unseen) {
      const name = projects?.find((p) => p.id === project_id)?.name
      // The notice in the window is still there if the system shows none.
      notify(t.noticeKinds[kind](t.programs[tool]), [title, name].filter(Boolean).join('\n')).catch(() => {})
    }
  }, [local, agents, sessions.value])
  const showNotices = (open: boolean) => {
    setNoticesOpen(open)
    // They are marked as new while the user reads them.
    if (!open) setNotices((all) => all.map((one) => (one.read ? one : { ...one, read: true })))
  }
  /** What waits for the user counts until it is answered. */
  const unseen =
    agents.filter((agent) => agent.state === 'waiting').length +
    notices.filter((one) => !one.read && one.kind !== 'waiting').length

  const select = (id: Place) => {
    setActionError(undefined)
    setSelected(id)
    if (typeof id === 'number') setVisited((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }

  const openTask = (project: number, task: number) => {
    select(project)
    setTarget({ project, task })
  }

  const openAgent = (agent: Now) => {
    select(agent.project_id)
    setTarget({ project: agent.project_id, agent })
  }

  // Projects can also be added on the command line, and folders can be moved
  // away. `refresh` changes with the focus, too.
  useEffect(() => {
    load()
  }, [load, refresh])

  const enter = (project: Project) => {
    version.current++
    setProjects((list = []) => [...list.filter((p) => p.id !== project.id), project])
    select(project.id)
  }
  const add = async () => {
    const project = await addProject()
    if (project) enter(project)
  }
  /** Without the place for chats that belong to none. */
  const folders = useMemo(() => projects?.filter((p) => !p.general), [projects])
  const general = projects?.find((p) => p.general)
  const openGeneral = () =>
    general ? select(general.id) : generalProject().then(enter).catch(setActionError)
  /** Its project works in the back, so the user is not taken away from what they do. */
  const run = ({ project, tool, prompt }: Schedule) => {
    setVisited((ids) => (ids.includes(project) ? ids : [...ids, project]))
    setTarget({ project, begin: { tool, message: prompt } })
  }
  /** One after the other, because a project looks at one target at a time. */
  const [waitingRuns, setWaitingRuns] = useState<Schedule[]>([])
  useEffect(() => {
    const [first, ...others] = waitingRuns
    if (!first) return
    if (projects?.some((p) => p.id === first.project && p.exists)) run(first)
    else setActionError(t.scheduleFailed(first.title))
    setWaitingRuns(others)
  }, [waitingRuns])
  const schedules = useSchedules(projects !== undefined, (one) => setWaitingRuns((all) => [...all, one]))
  const [creating, setCreating] = useState(false)
  const create = async ({ parent, name, purpose, git, agent }: NewProject) => {
    const project = await createProject(parent, name, purpose, git)
    enter(project)
    if (!agent) return
    const message = beginProject(name, purpose, t.languageName)
    setTarget({ project: project.id, begin: { tool: agent, message } })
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
    schedules.forget(id)
  }

  const update = () => {
    setActionError(undefined)
    restartToUpdate().catch(setActionError)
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
        <MenuProvider onError={setActionError}>
          <TaskActionsProvider
            onChange={(gone) => {
              setEdits((n) => n + 1)
              if (gone !== undefined) setDeleted((all) => [...all, gone])
            }}
          >
            <ProjectActionsProvider live={live} onRename={rename} onRemove={remove}>
              <div className={settings.sidebarPinned ? 'app' : 'app narrow'}>
                <ProjectList
                  projects={folders ?? []}
                  general={general}
                  onGeneral={openGeneral}
                  selected={selected}
                  waiting={tasks.value?.filter((task) => needOf(task)).length ?? 0}
                  agents={agents}
                  news={news}
                  live={live}
                  onSelect={select}
                  onAddExisting={add}
                  onCreate={() => setCreating(true)}
                  unseen={unseen}
                  onNotices={() => showNotices(!noticesOpen)}
                  onSettings={() => setSettingsOpen(true)}
                  update={updates.status?.ready ?? null}
                  onUpdate={update}
                  pinned={settings.sidebarPinned}
                  onPin={(sidebarPinned) => changeSettings({ sidebarPinned })}
                />
                {noticesOpen && (
                  <Notices
                    agents={agents}
                    projects={projects ?? []}
                    refresh={refresh}
                    notices={notices}
                    onAgent={(agent) => {
                      showNotices(false)
                      openAgent(agent)
                    }}
                    onNotice={({ tool, session, project_id, chat }) => {
                      showNotices(false)
                      openAgent({ tool, id: session, project_id, chat, state: 'idle', since: null })
                    }}
                    onClear={() => setNotices([])}
                    onClose={() => showNotices(false)}
                  />
                )}
                <main>
                  {[listError, actionError].map(
                    (error, i) =>
                      error !== undefined && (
                        <p key={i} role="alert" className="error banner">
                          {describeError(error, t)}
                        </p>
                      ),
                  )}
                  {folders?.length === 0 && selected === null && <p className="hint">{t.noProjects}</p>}
                  {folders && folders.length > 0 && selected === null && (
                    <Overview
                      projects={folders}
                      tasks={tasks}
                      live={live}
                      refresh={refresh}
                      agents={agents}
                      onNotices={() => showNotices(!noticesOpen)}
                      onWidgets={(widgets) => changeSettings({ widgets })}
                      activity={activity.value}
                      usage={usage}
                      pulls={pulls}
                      onSelect={select}
                      onTask={openTask}
                    />
                  )}
                  {projects && selected === 'schedules' && (
                    <SchedulesPage
                      schedules={schedules}
                      projects={projects}
                      refresh={refresh}
                      onRun={(one) => {
                        select(one.project)
                        run(one)
                      }}
                    />
                  )}
                  {projects && selected === 'report' && <Report projects={projects} />}
                  {projects
                    ?.filter((p) => visited.includes(p.id))
                    .map((p) => (
                      <ProjectView
                        key={p.id}
                        project={p}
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
                        onCheck={load}
                        onProject={(saved) => {
                          // A list that is being read may not have it yet.
                          version.current++
                          setProjects((list) => list?.map((old) => (old.id === saved.id ? saved : old)))
                        }}
                      />
                    ))}
                </main>
              </div>
              {settingsOpen && (
                <SettingsDialog
                  settings={settings}
                  onChange={changeSettings}
                  updates={updates}
                  onClose={() => setSettingsOpen(false)}
                />
              )}
              {creating && (
                <NewProjectDialog
                  parent={parentOf(folders?.at(-1)?.path ?? '')}
                  onCreate={create}
                  onClose={() => setCreating(false)}
                />
              )}
            </ProjectActionsProvider>
          </TaskActionsProvider>
        </MenuProvider>
      </SettingsContext>
    </TextsContext>
  )
}

const parentOf = (path: string) => path.replace(/[\\/][^\\/]*[\\/]?$/, '')
