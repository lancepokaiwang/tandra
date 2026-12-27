import { useEffect, useRef } from 'react'
import { type Go, GUIDE, type Part, topicsFor } from '../guide'
import type { Language, Texts } from '../i18n'
import { useTexts } from '../i18n'
import { tabNames } from './BrowseTabs'
import { Icon } from './Icon'
import { placeNames } from './ProjectList'
import { pageNames } from './SettingsDialog'

const nameOf = (go: Go, t: Texts) =>
  'place' in go ? placeNames(t)[go.place] : 'tab' in go ? tabNames(t)[go.tab] : `${t.settings} › ${pageNames(t)[go.settings]}`

/** A part of the help that was chosen somewhere else. A new object for each choice. */
export type Wanted = { part: string }

/** What the user looks at in the help. A search is instead of a topic. */
export type HelpAt = { topic?: string; query: string }

/** How everything works. The texts are in Tandra, so they are there without a network. */
export function Guide(props: {
  language: Language
  wanted: Wanted | undefined
  /** The wanted part is shown. */
  onReached: () => void
  /** It is kept outside, so that the user finds it again. */
  at: HelpAt
  onAt: (at: HelpAt) => void
  /** Whether there is a project to go to. */
  hasProject: boolean
  onGo: (go: Go) => void
  onTour: () => void
}) {
  const t = useTexts()
  const topics = GUIDE[props.language]
  const { wanted, onAt, onReached } = props
  const { query } = props.at
  const topicOf = (part: string | undefined) => topics.find((topic) => topic.parts.some((one) => one.id === part))?.id
  const current = props.at.topic ?? topics[0]!.id
  const page = useRef<HTMLElement>(null)
  useEffect(() => {
    if (wanted) onAt({ topic: topicOf(wanted.part), query: '' })
  }, [wanted])
  // Once its topic is there.
  useEffect(() => {
    const part = wanted && page.current?.querySelector<HTMLElement>(`#help-${wanted.part}`)
    if (!part || query) return
    part.scrollIntoView({ block: 'center' })
    part.focus()
    onReached()
  })
  const searching = query.trim() !== ''
  const shown = searching ? topicsFor(topics, query) : topics.filter((topic) => topic.id === current)
  const partOf = ({ id, title, text, go }: Part) => {
    const lost = go && 'tab' in go && !props.hasProject
    return (
      <article key={id} id={`help-${id}`} tabIndex={-1} aria-labelledby={`help-${id}-title`}>
        <h4 id={`help-${id}-title`}>{title}</h4>
        <p>{text}</p>
        {go && (
          <button disabled={lost} title={lost ? t.helpNeedsProject : undefined} onClick={() => props.onGo(go)}>
            {t.goTo(nameOf(go, t))}
            <Icon name="arrow" size={13} />
          </button>
        )}
      </article>
    )
  }
  return (
    <section className="guide" aria-label={t.help} ref={page}>
      <header>
        <div>
          <h2>{t.help}</h2>
          <p>{t.helpHint}</p>
        </div>
        <button onClick={props.onTour}>
          <Icon name="spark" size={14} />
          {t.startTour}
        </button>
      </header>
      <input
        type="search"
        aria-label={t.searchHelp}
        placeholder={t.searchHelp}
        value={query}
        onChange={(e) => onAt({ topic: current, query: e.target.value })}
      />
      <div className="guide-body">
        <nav aria-label={t.helpTopics}>
          {topics.map(({ id, icon, title }) => (
            <button
              key={id}
              className="ghost"
              aria-current={!searching && id === current ? 'true' : undefined}
              onClick={() => onAt({ topic: id, query: '' })}
            >
              <Icon name={icon} />
              {title}
            </button>
          ))}
        </nav>
        <div className="guide-parts" key={searching ? '' : current}>
          {shown.map((topic) => (
            <section key={topic.id} aria-label={topic.title}>
              <h3>{topic.title}</h3>
              {topic.parts.map(partOf)}
            </section>
          ))}
          <p role="status" className="empty">
            {shown.length === 0 && t.nothingFound}
          </p>
        </div>
      </div>
    </section>
  )
}
