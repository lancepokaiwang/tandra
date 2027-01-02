import { type ReactNode, useEffect, useRef, useState } from 'react'
import { type Conversation, type Found, searchConversations, stopSearch } from '../api'
import { describeError, useTexts } from '../i18n'

/** Shorter words would be everywhere. */
const SHORTEST = 2

type Search = { words: string; done: number; all: number; found?: Found; error?: unknown; stopped?: boolean }

/**
 * Looks for what was said in the conversations of a project. It reads many
 * files, so only when the user asks. The results are for these words only.
 */
export function useWordSearch(projectId: number, text: string) {
  const words = text.trim()
  const [search, setSearch] = useState<Search>()
  /** Ends the one that runs. */
  const end = useRef<() => void>(undefined)
  const stop = () => {
    end.current?.()
    end.current = undefined
    setSearch(undefined)
  }
  useEffect(() => stop, [projectId, words])
  const canStart = [...words].length >= SHORTEST
  const start = () => {
    if (!canStart) return
    stop()
    let current = true
    const change = (news: Partial<Search>) => current && setSearch((old) => old && { ...old, ...news })
    setSearch({ words, done: 0, all: 0 })
    const { run, result } = searchConversations(projectId, words, ([done, all]) => change({ done, all }))
    end.current = () => {
      current = false
      stopSearch(run).catch(() => {})
    }
    const over = (news: Partial<Search>) => {
      if (!current) return
      change(news)
      // There is nothing to stop any more, but the results can still go.
      end.current = () => (current = false)
    }
    result.then(
      // A search in another project ends this one.
      (found) => over(found ? { found } : { stopped: true }),
      (error) => over({ error }),
    )
  }
  return { search: search?.words === words ? search : undefined, canStart, start, stop }
}

/** `row` draws a conversation as it is in the list. */
export function SpokenWords(props: {
  search: Search
  onStop: () => void
  row: (conversation: Conversation) => ReactNode
  /** Whether it was deleted since. */
  isGone: (conversation: Conversation) => boolean
  onOpen: (conversation: Conversation) => void
}) {
  const t = useTexts()
  const { done, all, found, error, stopped } = props.search
  return (
    <section className="task-group spoken" aria-label={t.spoken}>
      <h4>{t.spoken}</h4>
      {error !== undefined ? (
        <p role="alert" className="error">
          {describeError(error, t)}
        </p>
      ) : stopped ? (
        <p role="status">{t.searchStopped}</p>
      ) : !found ? (
        <p className="reading">
          <span role="status">{t.readingChats(done, all)}</span>
          <button onClick={props.onStop}>{t.cancel}</button>
        </p>
      ) : (
        <>
          <ul>
            {found.hits.filter((hit) => !props.isGone(hit.conversation)).map(({ conversation: c, excerpts }) => (
              <li key={`${c.tool} ${c.id}`}>
                {props.row(c)}
                {/* With the keyboard, the row above does the same. */}
                <div className="excerpts" onClick={() => props.onOpen(c)}>
                  {excerpts.map(({ before, hit, after }, i) => (
                    <p key={i}>
                      {before}
                      <mark>{hit}</mark>
                      {after}
                    </p>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <p role="status">{found.hits.length === 0 ? t.notSpoken : found.more ? t.moreSpoken(found.hits.length) : ''}</p>
          {found.failed > 0 && <p>{t.unreadChats(found.failed)}</p>}
          <p className="hint">{t.spokenHint}</p>
        </>
      )}
    </section>
  )
}
