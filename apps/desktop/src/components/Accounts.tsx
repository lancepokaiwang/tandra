import { useEffect, useState } from 'react'
import { type Account, openAccount, openLink, readAccount, type Subscription } from '../api'
import { describeError, useTexts } from '../i18n'
import { Icon } from './Icon'
import { Screen } from './Terminals'

const TOOLS: Subscription[] = ['claude', 'codex', 'antigravity']

const INSTALL: Record<Subscription, string> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli',
  antigravity: 'https://antigravity.google',
}

/** Whether each tool is signed in, and the way to change that. */
export function Accounts() {
  return (
    <ul className="accounts">
      {TOOLS.map((tool) => (
        <li key={tool}>
          <AccountRow tool={tool} />
        </li>
      ))}
    </ul>
  )
}

function AccountRow({ tool }: { tool: Subscription }) {
  const t = useTexts()
  const name = t.programs[tool]
  const [state, setState] = useState<Account>()
  const [error, setError] = useState<unknown>()
  const [managed, setManaged] = useState(false)
  /** The terminal of the tool. A new key for each start. */
  const [terminal, setTerminal] = useState<{ signIn: boolean; key: number }>()
  /** Counts the questions, so that an old answer does not count. */
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let over = false
    setState(undefined)
    setError(undefined)
    readAccount(tool).then(
      (now) => !over && setState(now),
      (e) => {
        if (over) return
        setState('unknown')
        setError(e)
      },
    )
    return () => {
      over = true
    }
  }, [tool, asked])
  const check = () => setAsked((n) => n + 1)
  const start = (signIn: boolean) => setTerminal({ signIn, key: (terminal?.key ?? 0) + 1 })
  return (
    <div className={`account ${state ?? ''}`} role="group" aria-label={name}>
      <div className="setting">
        <span className="who">
          <Icon name={tool} size={20} />
          <span>
            {name}
            <small role="status">{state ? t.accountStates[state] : t.accountLoading}</small>
          </span>
        </span>
        {state === 'not_installed' && (
          <button onClick={() => openLink(INSTALL[tool]).catch(setError)}>
            <Icon name="external" size={14} />
            {t.howToInstall}
          </button>
        )}
        {(state === 'signed_out' || state === 'unknown') && (
          <button className="primary" aria-label={t.connectTo(name)} disabled={!!terminal} onClick={() => start(true)}>
            <Icon name="plug" size={14} />
            {t.connect}
          </button>
        )}
        {state === 'signed_in' && (
          <button aria-label={t.manageOf(name)} aria-expanded={managed} onClick={() => setManaged(!managed)}>
            {t.manage}
          </button>
        )}
      </div>
      {error !== undefined && (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      )}
      {(state === 'not_installed' || state === 'unknown' || (state === 'signed_in' && managed)) && (
        <div className="account-acts">
          {state === 'signed_in' && (
            <>
              <button disabled={!!terminal} onClick={() => start(true)}>
                {t.signInAgain}
              </button>
              <button disabled={!!terminal} onClick={() => start(false)}>
                {t.signOut}
              </button>
            </>
          )}
          <button onClick={check}>{t.checkAgain}</button>
        </div>
      )}
      {terminal && (
        <div className="account-terminal">
          <p>{t.signInHere}</p>
          <Screen
            key={terminal.key}
            start={(size, onOutput, onExit) => openAccount(tool, terminal.signIn, size, onOutput, onExit)}
            visible
            entered={0}
            plain
            onEnd={check}
          />
          <button
            onClick={() => {
              setTerminal(undefined)
              check()
            }}
          >
            {t.finished}
          </button>
        </div>
      )}
    </div>
  )
}
