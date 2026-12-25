import type { Project } from '../api'
import { type Language, useTexts } from '../i18n'

export function ProjectList(props: {
  projects: Project[]
  selected: number | undefined
  onSelect: (id: number) => void
  onAdd: () => void
  language: Language
  onLanguage: (language: Language) => void
}) {
  const t = useTexts()
  return (
    <nav className="sidebar" aria-label={t.projects}>
      <h1>Tandra</h1>
      <ul>
        {props.projects.map((p) => (
          <li key={p.id}>
            <button
              className="project"
              title={p.path}
              disabled={!p.exists}
              aria-current={p.id === props.selected ? 'page' : undefined}
              onClick={() => props.onSelect(p.id)}
            >
              <span>{p.name}</span>
              {!p.exists && <small>{t.missingFolder}</small>}
            </button>
          </li>
        ))}
      </ul>
      <button className="add" onClick={props.onAdd}>
        {t.addProject}
      </button>
      <label className="language">
        <span>{t.language}</span>
        <select
          value={props.language}
          onChange={(e) => props.onLanguage(e.target.value as Language)}
        >
          <option value="zh-TW">繁體中文</option>
          <option value="en">English</option>
        </select>
      </label>
    </nav>
  )
}
