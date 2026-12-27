import { type ReactNode, useEffect, useState } from 'react'
import { type Account, openAccount, openGitHub, openLink, readAccount, readGitHub, type Subscription } from '../api'
import { describeError, useTexts } from '../i18n'
import { Icon, type IconName } from './Icon'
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
          <ToolRow tool={tool} />
        </li>
      ))}
    </ul>
  )
}

type Answer = { state: Account; name?: string | null }

function ToolRow({ tool }: { tool: Subscription }) {
  const t = useTexts()
  return (
    <AccountRow
      icon={tool}
      name={t.programs[tool]}
      install={INSTALL[tool]}
      read={async () => ({ state: await readAccount(tool) })}
      open={(signIn, ...rest) => openAccount(tool, signIn, ...rest)}
    />
  )
}

/** Pull requests are read with its own program, which signs in by itself. */
export function GitHubAccount() {
  const t = useTexts()
  return (
    <div className="accounts">
      <AccountRow icon="github" name="GitHub" install="https://cli.github.com" read={readGitHub} open={openGitHub}>
        {(state) => (state === 'not_installed' || state === 'signed_out') && (
          <ol className="steps-to">
            <li className={state === 'not_installed' ? 'now' : 'done'}>{t.githubInstall}</li>
            <li className={state === 'not_installed' ? '' : 'now'}>{t.githubSignIn}</li>
            <li>{t.githubReady}</li>
          </ol>
        )}
      </AccountRow>
    </div>
  )
}

function AccountRow(props: {
  icon: IconName
  name: string
  install: string
  read: () => Promise<Answer>
  open: typeof openGitHub
  children?: (state: Account | undefined) => ReactNode
}) {
  const t = useTexts()
  const { name } = props
  const [answer, setAnswer] = useState<Answer>()
  const state = answer?.state
  const [error, setError] = useState<unknown>()
  const [managed, setManaged] = useState(false)
  /** The terminal of the tool. A new key for each start. */
  const [terminal, setTerminal] = useState<{ signIn: boolean; key: number }>()
  /** Counts the questions, so that an old answer does not count. */
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    let over = false
    setAnswer(undefined)
    setError(undefined)
    props.read().then(
      (now) => !over && setAnswer(now),
      (e) => {
        if (over) return
        setAnswer({ state: 'unknown' })
        setError(e)
      },
    )
    return () => {
      over = true
    }
  }, [asked])
  const check = () => setAsked((n) => n + 1)
  const start = (signIn: boolean) => setTerminal({ signIn, key: (terminal?.key ?? 0) + 1 })
  return (
    <div className={`account ${state ?? ''}`} role="group" aria-label={name}>
      <div className="setting">
        <span className="who">
          <Icon name={props.icon} size={20} />
          <span>
            {name}
            <small role="status">
              {state ? t.accountStates[state] : t.accountLoading}
              {answer?.name && ` · ${answer.name}`}
            </small>
          </span>
        </span>
        {state === 'not_installed' && (
          <button onClick={() => openLink(props.install).catch(setError)}>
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
      {props.children?.(state)}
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
            start={(size, onOutput, onExit) => props.open(terminal.signIn, size, onOutput, onExit)}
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
