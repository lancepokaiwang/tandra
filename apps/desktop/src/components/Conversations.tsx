import { type Conversation, listConversations } from '../api'
import { useLoaded } from '../hooks'
import { describeError, timeAgo, useTexts } from '../i18n'
import { Icon } from './Icon'

/** Files of three tools are read for this, so not at every refresh. */
const EVERY = 5

/** Past conversations of one project. Reads them only while it is on screen. */
export function Conversations(props: {
  projectId: number
  refresh: number
  selected: Conversation | undefined
  onOpen: (conversation: Conversation) => void
}) {
  const t = useTexts()
  const { value, error } = useLoaded(
    `${props.projectId}`,
    Math.floor(props.refresh / EVERY),
    () => listConversations(props.projectId),
  )
  if (error !== undefined) {
    return (
      <p role="alert" className="error">
        {describeError(error, t)}
      </p>
    )
  }
  const all = value?.flatMap((tool) => tool.conversations).sort((a, b) => b.at - a.at)
  const failed = value?.filter((tool) => tool.error !== null) ?? []
  return (
    <>
      {failed.map(({ tool, error }) => (
        <p key={tool} role="alert" className="error">
          {t.historyFailed(t.programs[tool], error ?? '')}
        </p>
      ))}
      {all?.length === 0 && failed.length === 0 && <p className="hint">{t.noConversations}</p>}
      <ul className="conversations" aria-label={t.conversations}>
        {all?.map((c) => {
          const { selected } = props
          const current = selected?.tool === c.tool && selected.id === c.id
          return (
            <li key={`${c.tool} ${c.id}`}>
              <button
                className="row"
                title={c.title ?? t.untitled}
                aria-current={current ? 'true' : undefined}
                onClick={() => props.onOpen(c)}
              >
                <span className={`by ${c.tool}`} role="img" aria-label={t.programs[c.tool]}>
                  <Icon name={c.tool} size={13} />
                </span>
                <span className="name">{c.title ?? t.untitled}</span>
                <small>{timeAgo(c.at, t)}</small>
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function ConversationView(props: {
  conversation: Conversation
  onResume: (conversation: Conversation) => void
}) {
  const t = useTexts()
  const { conversation: c } = props
  return (
    <article className="task-view" tabIndex={0}>
      <h3>{c.title ?? t.untitled}</h3>
      <p className="facts">
        <span className="kind">{t.programs[c.tool]}</span>
        {t.origins[c.origin] && <span>{t.origins[c.origin]}</span>}
        <span>{t.lastActive(timeAgo(c.at, t))}</span>
      </p>
      {c.resumable ? (
        <button onClick={() => props.onResume(c)}>
          <Icon name={c.tool} />
          {t.resume}
        </button>
      ) : (
        <p className="prose">{t.importFirst}</p>
      )}
    </article>
  )
}
