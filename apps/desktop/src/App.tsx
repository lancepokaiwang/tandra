import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ended, type Local, merge, type Now } from './agents'
import { addProject, listAgents, listActivity, listOpenTasks, listProjects, type Project, restartToUpdate } from './api'
import { MenuProvider } from './components/Menu'
import { Overview } from './components/Overview'
import { type Place, ProjectList } from './components/ProjectList'
import { ProjectView } from './components/ProjectView'
import { usePulls } from './components/Pulls'
import { Report } from './components/Report'
import { SettingsDialog } from './components/SettingsDialog'
import { useUsage } from './components/Usage'
import { useDispatches } from './dispatch'
import { useLoaded, useRefresh } from './hooks'
import { describeError, detectLanguage, texts, TextsContext } from './i18n'
import { SettingsContext, useSettingsStore } from './settings'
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
  const tasks = useLoaded('tasks', refresh, listOpenTasks)
  const activity = useLoaded('activity', refresh, listActivity)
  const usage = useUsage(selected === null && !!projects?.length, refresh)
  const shown = projects?.filter((p) => p.exists && (selected === null || p.id === selected)) ?? []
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
  const [target, setTarget] = useState<{ project: number; task: number } | { project: number; agent: Now }>()

  const language =
    settings.language === 'system' ? detectLanguage(navigator.languages) : settings.language
  const t = texts[language]
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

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

  const add = async () => {
    setActionError(undefined)
    try {
      const project = await addProject()
      if (!project) return
      version.current++
      setProjects((list = []) => [...list.filter((p) => p.id !== project.id), project])
      select(project.id)
    } catch (e) {
      setActionError(e)
    }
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
          <div className={settings.sidebar ? 'app' : 'app narrow'}>
            <ProjectList
              projects={projects ?? []}
              selected={selected}
              waiting={
                (tasks.value?.filter((task) => task.status === 'waiting').length ?? 0) +
                agents.filter((agent) => agent.state === 'waiting').length
              }
              agents={agents}
              news={news}
              live={live}
              onSelect={select}
              onAdd={add}
              onSettings={() => setSettingsOpen(true)}
              update={updates.status?.ready ?? null}
              onUpdate={update}
              expanded={settings.sidebar}
              onExpand={(sidebar) => changeSettings({ sidebar })}
            />
            <main>
              {[listError, actionError].map(
                (error, i) =>
                  error !== undefined && (
                    <p key={i} role="alert" className="error banner">
                      {describeError(error, t)}
                    </p>
                  ),
              )}
              {projects?.length === 0 && <p className="hint">{t.noProjects}</p>}
              {projects && projects.length > 0 && selected === null && (
                <Overview
                  projects={projects}
                  tasks={tasks}
                  live={live}
                  refresh={refresh}
                  agents={agents}
                  onAgent={openAgent}
                  activity={activity.value}
                  usage={usage}
                  pulls={pulls}
                  onSelect={select}
                  onTask={openTask}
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
        </MenuProvider>
      </SettingsContext>
    </TextsContext>
  )
}
