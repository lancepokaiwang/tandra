import { useEffect, useState } from 'react'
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
  const [error, setError] = useState<unknown>()
  const t = texts[language]

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const select = (id: number) => {
    setSelected(id)
    setVisited((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }

  useEffect(() => {
    const load = () => listProjects().then(setProjects, setError)
    listProjects().then((list) => {
      setProjects(list)
      const first = list.find((p) => p.exists)
      if (first) select(first.id)
    }, setError)
    // Projects can also be added on the command line.
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])

  const add = async () => {
    setError(undefined)
    try {
      const project = await addProject()
      if (!project) return
      setProjects((list = []) => [...list.filter((p) => p.id !== project.id), project])
      select(project.id)
    } catch (e) {
      setError(e)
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
          {error !== undefined && (
            <p role="alert" className="error">
              {describeError(error, t)}
            </p>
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
