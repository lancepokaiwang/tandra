import { useEffect, useRef, useState } from 'react'
import { addProject, listProjects, type Project } from './api'
import { ProjectList } from './components/ProjectList'
import { ProjectView } from './components/ProjectView'
import { describeError, detectLanguage, type Language, texts, TextsContext } from './i18n'

const LANGUAGE_KEY = 'tandra.language'

function savedLanguage(): Language {
  const saved = localStorage.getItem(LANGUAGE_KEY)
  return saved === 'zh-TW' || saved === 'en' ? saved : detectLanguage(navigator.languages)
}

export function App() {
  const [language, setLanguage] = useState(savedLanguage)
  const [projects, setProjects] = useState<Project[]>()
  const [selected, setSelected] = useState<number>()
  // Projects that were opened once stay mounted, so their terminals go on.
  const [visited, setVisited] = useState<number[]>([])
  const [listError, setListError] = useState<unknown>()
  const [addError, setAddError] = useState<unknown>()
  // An answer counts only if nothing newer has happened since the question.
  const version = useRef(0)
  const t = texts[language]

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const select = (id: number) => {
    setSelected(id)
    setVisited((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }

  useEffect(() => {
    let started = false
    const load = async () => {
      const asked = ++version.current
      try {
        const list = await listProjects()
        if (asked !== version.current) return
        setProjects(list)
        setListError(undefined)
        const first = list.find((p) => p.exists)
        if (first && !started) select(first.id)
        started = true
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
    setAddError(undefined)
    try {
      const project = await addProject()
      if (!project) return
      version.current++
      setProjects((list = []) => [...list.filter((p) => p.id !== project.id), project])
      select(project.id)
    } catch (e) {
      setAddError(e)
    }
  }

  const changeLanguage = (next: Language) => {
    localStorage.setItem(LANGUAGE_KEY, next)
    setLanguage(next)
  }

  return (
    <TextsContext value={t}>
      <div className="app">
        <ProjectList
          projects={projects ?? []}
          selected={selected}
          onSelect={select}
          onAdd={add}
          language={language}
          onLanguage={changeLanguage}
        />
        <main>
          {[listError, addError].map(
            (error, i) =>
              error !== undefined && (
                <p key={i} role="alert" className="error">
                  {describeError(error, t)}
                </p>
              ),
          )}
          {projects?.length === 0 && <p className="hint">{t.noProjects}</p>}
          {projects
            ?.filter((p) => visited.includes(p.id))
            .map((p) => <ProjectView key={p.id} project={p} active={p.id === selected} />)}
        </main>
      </div>
    </TextsContext>
  )
}
