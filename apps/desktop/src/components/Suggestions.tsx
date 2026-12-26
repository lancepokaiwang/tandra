import type { ChatState } from '../chats'
import { useTexts } from '../i18n'

/** What the user may want to answer. A click only writes it down, so that it can still be changed. */
export function Suggestions(props: { chat: ChatState; onPick: (text: string) => void }) {
  const { chat } = props
  const t = useTexts()
  if (!chat.rested || chat.busy || chat.closed || chat.asks.length > 0 || chat.draft || chat.files.length > 0) return null
  // Not every tool has ideas of its own, so there are always some that fit.
  const own = chat.suggested?.trim()
  const all = [...new Set([...(own ? [own] : []), ...(chat.asking ? t.answersToQuestion : t.answersToResult)])]
  return (
    <div className="suggestions" role="group" aria-label={t.suggestions}>
      {all.map((text) => (
        <button key={text} className={text === own ? 'own' : undefined} title={text} onClick={() => props.onPick(text)}>
          {text}
        </button>
      ))}
    </div>
  )
}
