import { useState } from 'react'
import { applySetup, type Project, readSetup, type Subscription } from '../api'
import { useLoaded } from '../hooks'
import { describeError, useTexts } from '../i18n'
import { Diagnosis } from './Diagnosis'
import { Icon } from './Icon'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

/** Which tools have the shared tasks and handoffs, and the way to give them to all. */
export function Records({ projects }: { projects: Project[] }) {
  const t = useTexts()
  /** The one that also gets the text that tells the agents about it. */
  const [chosen, setChosen] = useState<number | null>()
  const project = chosen === undefined ? (projects.at(-1)?.id ?? null) : chosen
  const [asked, setAsked] = useState(0)
  const [looking, setLooking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [written, setWritten] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const { value, error } = useLoaded(`${project}`, 0, () => readSetup(project, t.languageCode), asked)
  const write = async () => {
    setBusy(true)
    setProblem(undefined)
    try {
      await applySetup(project, value!.digest, t.languageCode)
      setLooking(false)
      setWritten(true)
    } catch (e) {
      setProblem(e)
    }
    // After a failure, too: the files may have changed since the look.
    setAsked((n) => n + 1)
    setBusy(false)
  }
  return (
    <div className="records">
      <p className="hint">{t.recordsHint}</p>
      {[error, problem].map(
        (one, i) =>
          one !== undefined && (
            <p key={i} role="alert" className="error">
              {describeError(one, t)}
            </p>
          ),
      )}
      <ul className="accounts">
        {TOOLS.map((tool) => {
          const connected = value?.connected[tool]
          return (
            <li key={tool} className={`account ${connected ? 'signed_in' : connected === false ? 'signed_out' : ''}`}>
              <span className="who">
                <Icon name={tool} size={20} />
                <span>
                  <span>{t.programs[tool]}</span>
                  <small>{connected === undefined ? (error === undefined ? t.accountLoading : '') : t.recordStates[connected ? 'on' : 'off']}</small>
                </span>
              </span>
            </li>
          )
        })}
      </ul>
      {projects.length > 0 && (
        <label className="setting">
          <span>
            {t.recordsProject}
            <small>{t.recordsProjectHint}</small>
          </span>
          <select
            value={project ?? ''}
            onChange={(e) => {
              setChosen(e.target.value ? Number(e.target.value) : null)
              setLooking(false)
              setWritten(false)
            }}
          >
            {projects.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
            <option value="">{t.recordsNoProject}</option>
          </select>
        </label>
      )}
      {value && value.changes.length > 0 && !looking && (
        <button onClick={() => setLooking(true)}>
          <Icon name="plug" size={14} />
          {t.recordsLook}
        </button>
      )}
      {value && looking && (
        <div className="setup-plan">
          <p>{t.recordsPlan}</p>
          <ul>
            {value.changes.map((change) => (
              <li key={change.path}>
                <strong>{change.path}</strong>
                <small>
                  {change.is_new ? t.recordsNewFile : t.recordsBackup}
                  {change.reformats && ` ${t.recordsReformats}`}
                </small>
                <pre>{change.preview}</pre>
              </li>
            ))}
          </ul>
          <footer>
            <button onClick={() => setLooking(false)}>{t.cancel}</button>
            <button className="primary" disabled={busy} onClick={write}>
              {t.recordsWrite}
            </button>
          </footer>
        </div>
      )}
      <p role="status">{written ? t.recordsWritten : value?.changes.length === 0 ? t.recordsNothing : ''}</p>
      <Diagnosis />
    </div>
  )
}
