import type { Project } from '../api'
import { useTexts } from '../i18n'
import { Accounts } from './Accounts'
import { Avatar, Icon } from './Icon'
import { Records } from './Records'

/** What somebody needs who opens Tandra for the first time. It stays until they are through. */
export function FirstSteps(props: { projects: Project[]; onAddExisting: () => void; onCreate: () => void; onDone: () => void }) {
  const t = useTexts()
  const { projects } = props
  return (
    <section className="first-steps" aria-label={t.firstSteps}>
      <header>
        <h2>{t.firstSteps}</h2>
        <p>{t.firstStepsHint}</p>
      </header>
      <ol>
        <li>
          <h3>{t.stepAccounts}</h3>
          <p className="hint">{t.aiAccountsHint}</p>
          <Accounts />
        </li>
        <li>
          <h3>{t.stepProject}</h3>
          <p className="hint">{t.stepProjectHint}</p>
          {projects.length > 0 && (
            <ul className="added">
              {projects.map((project) => (
                <li key={project.id} title={project.path}>
                  <Avatar name={project.name} />
                  <span>{project.name}</span>
                  <Icon name="check" size={14} />
                </li>
              ))}
            </ul>
          )}
          <div className="choices-of-step">
            <button className={projects.length === 0 ? 'primary' : ''} onClick={props.onAddExisting}>
              <Icon name="folder" size={14} />
              {t.addExisting}
            </button>
            <button onClick={props.onCreate}>
              <Icon name="plus" size={14} />
              {t.createNew}
            </button>
          </div>
        </li>
        <li>
          <h3>{t.records}</h3>
          <Records projects={projects} />
        </li>
      </ol>
      <footer>
        <button className={projects.length > 0 ? 'primary' : ''} onClick={props.onDone}>
          {projects.length > 0 ? t.firstStepsDone : t.skip}
        </button>
      </footer>
    </section>
  )
}
