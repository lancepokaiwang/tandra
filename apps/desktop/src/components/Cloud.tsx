import { useState, useSyncExternalStore } from 'react'
import { openLink, type Repository } from '../api'
import { CLOUD_CHATS, CLOUD_TEXT, type CloudJob, cloudId, cloudLink, CODEX_CLOUD, type Sent, type SentToCloud } from '../cloud'
import { describeError, timeAgo, useTexts } from '../i18n'
import { Dialog } from './Dialogs'
import { Icon } from './Icon'

/** What can be done with the chats in the cloud. None of the tools can list them for other apps. */
export function CloudDialog(props: {
  /** Not there while they are read. */
  repositories: Repository[] | undefined
  sent: SentToCloud
  onRun: (job: CloudJob, repo: string) => void
  onClose: () => void
}) {
  const t = useTexts()
  const { repositories, sent } = props
  const [chosen, setChosen] = useState<string>()
  const [link, setLink] = useState('')
  const [text, setText] = useState('')
  const [sure, setSure] = useState(false)
  const [error, setError] = useState<unknown>()
  const list = useSyncExternalStore(sent.subscribe, sent.all)
  const repo = repositories?.find(({ path }) => path === chosen) ?? repositories?.[0]
  const id = cloudId(link)
  const work = text.trim()
  const open = (url: string) => openLink(url).catch(setError)
  const nameOf = ({ path }: Repository) => path || t.cloudWholeProject

  return (
    <Dialog form title={sure ? t.cloudSureTitle : t.cloudTitle} onClose={props.onClose}>
      {(close) => {
        const run = (job: CloudJob, where = repo!.path) => {
          props.onRun(job, where)
          close()
        }
        const entry = (one: Sent) => {
          const { session } = one
          return (
            <li key={one.id}>
              <div>
                <strong title={one.text}>{one.text}</strong>
                <small>
                  {timeAgo(one.at, t)}
                  {one.repo && ` · ${one.repo}`}
                  {!session && ` · ${t.cloudNoLink}`}
                </small>
              </div>
              <button onClick={() => open(session ? cloudLink(session) : CLOUD_CHATS)}>{t.openWeb}</button>
              {session && (
                <button
                  disabled={!repositories?.some(({ path }) => path === one.repo)}
                  onClick={() => run({ act: 'take_back', id: session }, one.repo)}
                >
                  {t.cloudTakeBack}
                </button>
              )}
              <button className="ghost" aria-label={t.cloudForget(one.text)} title={t.cloudForgetHint} onClick={() => sent.remove(one.id)}>
                <Icon name="close" size={13} />
              </button>
            </li>
          )
        }
        if (sure && repo) {
          return (
            <div className="cloud">
              <p className="cloud-text" tabIndex={0}>{work}</p>
              <p>{t.cloudFrom(nameOf(repo), repo.branch, repo.changes.length)}</p>
              {t.cloudSure.map((line) => (
                <p key={line}>{line}</p>
              ))}
              <footer>
                <button autoFocus onClick={() => setSure(false)}>
                  {t.cloudBack}
                </button>
                <button className="primary" onClick={() => run({ act: 'send', text: work })}>
                  {t.cloudSendNow}
                </button>
              </footer>
            </div>
          )
        }
        return (
          <div className="cloud">
            <p className="hint">{t.cloudHint}</p>
            {repositories?.length === 0 && <p role="status">{t.cloudNoGit}</p>}
            {repositories && repositories.length > 1 && (
              <label className="field">
                {t.cloudRepo}
                <select value={repo!.path} onChange={(e) => setChosen(e.target.value)}>
                  {repositories.map((one) => (
                    <option key={one.path} value={one.path}>
                      {nameOf(one)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <section>
              <h3>{t.cloudBring}</h3>
              <p className="hint">{t.cloudBringHint}</p>
              <button disabled={!repo} onClick={() => run({ act: 'choose' })}>
                {t.cloudChoose}
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (id && repo) run({ act: 'take_back', id })
                }}
              >
                <label className="field">
                  {t.cloudLink}
                  <input value={link} placeholder={`${CLOUD_CHATS}/session_…`} spellCheck={false} onChange={(e) => setLink(e.target.value)} />
                </label>
                <button disabled={!id || !repo}>{t.cloudTakeBack}</button>
              </form>
              {link.trim() && !id && <small role="status">{t.cloudNotLink}</small>}
            </section>
            <section>
              <h3>{t.cloudSend}</h3>
              <label className="field">
                {t.cloudWork}
                <textarea rows={3} maxLength={CLOUD_TEXT} value={text} onChange={(e) => setText(e.target.value)} />
              </label>
              {cloudId(work) && <small role="status">{t.cloudOnlyLink}</small>}
              <button disabled={!work || !!cloudId(work) || !repo} onClick={() => setSure(true)}>
                {t.cloudNext}
              </button>
            </section>
            {list.length > 0 && (
              <section>
                <h3>{t.cloudSent}</h3>
                <ul aria-label={t.cloudSent}>{list.map(entry)}</ul>
              </section>
            )}
            <section>
              <h3>{t.cloudOthers}</h3>
              <p className="hint">{t.cloudCodex}</p>
              <button onClick={() => open(CODEX_CLOUD)}>{t.openChatGpt}</button>
              <p className="hint">{t.cloudAntigravity}</p>
            </section>
            {error !== undefined && (
              <p role="alert" className="error">
                {describeError(error, t)}
              </p>
            )}
            <footer>
              <button onClick={close}>{t.close}</button>
            </footer>
          </div>
        )
      }}
    </Dialog>
  )
}
