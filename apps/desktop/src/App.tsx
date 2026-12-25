import { useCallback, useEffect, useRef, useState } from 'react'
import { addProject, listOpenTasks, listProjects, type Project } from './api'
import { MenuProvider } from './components/Menu'
import { Overview } from './components/Overview'
import { ProjectList } from './components/ProjectList'
import { ProjectView } from './components/ProjectView'
import { SettingsDialog } from './components/SettingsDialog'
import { useLoaded, useRefresh } from './hooks'
import { describeError, detectLanguage, texts, TextsContext } from './i18n'
import { SettingsContext, useSettingsStore } from './settings'

/** The overview asks git about every project, so it does that less often. */
const OVERVIEW_MS = 3000

export function App() {
  const [settings, changeSettings] = useSettingsStore()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [projects, setProjects] = useState<Project[]>()
  /** `null` is the overview. */
  const [selected, setSelected] = useState<number | null>(null)
  // Projects that were opened once stay mounted, so their terminals go on.
  const [visited, setVisited] = useState<number[]>([])
  const [live, setLive] = useState<Record<number, number>>({})
  const [listError, setListError] = useState<unknown>()
  const [actionError, setActionError] = useState<unknown>()
  // An answer counts only if nothing newer has happened since the question.
  const version = useRef(0)
  const [refresh] = useRefresh(true, OVERVIEW_MS)
  const tasks = useLoaded('tasks', refresh, listOpenTasks)

  const language =
    settings.language === 'system' ? detectLanguage(navigator.languages) : settings.language
  const t = texts[language]
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const select = (id: number | null) => {
    setActionError(undefined)
    setSelected(id)
    if (id !== null) setVisited((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }

  useEffect(() => {
    const load = async () => {
      const asked = ++version.current
      try {
        const list = await listProjects()
        if (asked !== version.current) return
        setProjects(list)
        setListError(undefined)
      } catch (e) {
        if (asked === version.current) setListError(e)
      }
    }
    load()
    // Projects can also be added on the command line.
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])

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

  const countLive = useCallback(
    (id: number, count: number) => setLive((all) => ({ ...all, [id]: count })),
    [],
  )

  return (
    <TextsContext value={t}>
      <SettingsContext value={settings}>
        <MenuProvider onError={setActionError}>
          <div className="app">
            <ProjectList
              projects={projects ?? []}
              selected={selected}
              waiting={tasks.value?.filter((task) => task.status === 'waiting').length ?? 0}
              live={live}
              onSelect={select}
              onAdd={add}
              onSettings={() => setSettingsOpen(true)}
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
                  onSelect={select}
                />
              )}
              {projects
                ?.filter((p) => visited.includes(p.id))
                .map((p) => (
                  <ProjectView
                    key={p.id}
                    project={p}
                    active={p.id === selected}
                    onLive={countLive}
                    onError={setActionError}
                  />
                ))}
            </main>
          </div>
          {settingsOpen && (
            <SettingsDialog
              settings={settings}
              onChange={changeSettings}
              onClose={() => setSettingsOpen(false)}
            />
          )}
        </MenuProvider>
      </SettingsContext>
    </TextsContext>
  )
}
