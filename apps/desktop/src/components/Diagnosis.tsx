import { type ReactNode, useRef, useState } from 'react'
import { copyText, type Diagnosis as Found, diagnose } from '../api'
import { describeError, useTexts } from '../i18n'
import { Icon } from './Icon'

type Mark = 'good' | 'none' | 'bad'
const ICONS = { good: 'check', none: 'half', bad: 'alert' } as const

/**
 * Which programs work together on this computer. It starts some of them, so
 * only when the user asks.
 */
export function Diagnosis() {
  const t = useTexts()
  const [found, setFound] = useState<Found>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const region = useRef<HTMLElement>(null)
  const look = async () => {
    setBusy(true)
    setCopied(false)
    setError(undefined)
    try {
      setFound(await diagnose())
      // The button that was pressed may be gone.
      requestAnimationFrame(() => region.current?.focus())
    } catch (e) {
      setError(e)
    }
    setBusy(false)
  }
  const copy = () =>
    copyText(found!.report).then(
      () => setCopied(true),
      (e) => setError(e),
    )
  const line = (key: string, mark: Mark, name: string, facts: ReactNode[]) => (
    <li key={key} className={mark}>
      <Icon name={ICONS[mark]} size={14} />
      <span>
        <strong>{name}</strong>
        {facts.filter(Boolean).map((fact, i) => (
          <small key={i}>{fact}</small>
        ))}
      </span>
    </li>
  )
  return (
    <div className="diagnosis">
      <p className="hint">{t.diagnoseHint}</p>
      {!found && (
        <button disabled={busy} onClick={look}>
          <Icon name="search" size={14} />
          {t.diagnose}
        </button>
      )}
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      {found && (
        <section ref={region} tabIndex={-1} aria-label={t.diagnosed} aria-busy={busy}>
          <ul>
            {found.parts.map(({ name, state, detail }) =>
              line(name, state, t.diagnosedParts[name] ?? name, [name === 'programs' && state === 'none' ? t.noPrograms : t.partStates[state], detail]),
            )}
            {found.tools.map(({ tool, installed, path, version, server, server_path }) =>
              line(
                tool,
                !installed ? 'none' : server === 'gone' || server === 'other' ? 'bad' : server === 'none' || server === 'unknown' ? 'none' : 'good',
                t.programs[tool],
                [
                  installed ? `${version ?? t.noVersion}${path ? ` · ${path}` : ''}` : t.toolMissing,
                  `${t.mcpIs(t.mcpStates[server])}${server_path ? ` · ${server_path}` : ''}`,
                ],
              ),
            )}
            {found.moved.map((name) => line(name, 'bad', name, [t.movedSettings]))}
          </ul>
          <footer>
            <button disabled={busy} onClick={look}>
              <Icon name="refresh" size={14} />
              {t.diagnoseAgain}
            </button>
            <button onClick={copy}>
              <Icon name="copy" size={14} />
              {t.copyReport}
            </button>
          </footer>
        </section>
      )}
      <p role="status">{busy ? t.diagnosing : copied ? t.reportCopied : ''}</p>
    </div>
  )
}
