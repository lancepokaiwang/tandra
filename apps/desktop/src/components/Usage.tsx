import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { type Limit, readUsage, type Subscription } from '../api'
import { clockTime, describeError, resetTime, timeAgo, useTexts } from '../i18n'
import { Icon } from './Icon'

const SUBSCRIPTIONS: Subscription[] = ['claude', 'codex', 'antigravity']
const UPDATE_MS = 10 * 60_000

type Answer = { limits?: Limit[]; error?: unknown; at?: string; loading: boolean }
export type Usage = { answers: Partial<Record<Subscription, Answer>>; ask: (s: Subscription) => void }

/** Asks again after a while, but only while `active`. Keeps the last answers. */
export function useUsage(active: boolean, refresh: number): Usage {
  const [answers, setAnswers] = useState<Usage['answers']>({})
  const asked = useRef<Partial<Record<Subscription, number>>>({})
  const running = useRef(new Set<Subscription>())
  const ask = useCallback(async (s: Subscription) => {
    if (running.current.has(s)) return
    running.current.add(s)
    asked.current[s] = Date.now()
    const change = (part: Partial<Answer>) =>
      setAnswers((all) => ({ ...all, [s]: { loading: false, ...all[s], ...part } }))
    change({ loading: true })
    try {
      const limits = await readUsage(s)
      change({ limits, error: undefined, at: new Date().toISOString(), loading: false })
    } catch (error) {
      change({ error, loading: false })
    } finally {
      running.current.delete(s)
    }
  }, [])
  useEffect(() => {
    if (!active) return
    for (const s of SUBSCRIPTIONS) {
      if (Date.now() - (asked.current[s] ?? -Infinity) >= UPDATE_MS) ask(s)
    }
  }, [active, refresh, ask])
  return { answers, ask }
}

const isKnown = (limit: Limit) => limit.used !== null
const usedOf = ({ used }: Limit) => Math.round(Math.min(100, Math.max(0, used ?? 0)))
const levelOf = (used: number) => (used < 80 ? '' : used < 95 ? 'high' : 'full')

/** The percent of the limit that is reached first. What is paid beyond the subscription is none. */
export function leftOver(limits: Limit[]): number | null {
  const all = limits.filter((limit) => isKnown(limit) && limit.window !== 'extra').map(usedOf)
  return all.length > 0 ? 100 - Math.max(...all) : null
}

/** What is left of each subscription, small enough for the sidebar. */
export function UsageRings({ usage, onOpen }: { usage: Usage; onOpen: () => void }) {
  const t = useTexts()
  const rings = SUBSCRIPTIONS.flatMap((s) => {
    const { limits = [], error } = usage.answers[s] ?? {}
    const left = leftOver(limits)
    return left === null ? [] : [{ s, limits, left, error }]
  })
  if (rings.length === 0) return null
  return (
    <div className="rings" role="group" aria-label={t.usageRings}>
      {rings.map(({ s, limits, left, error }) => {
        const lines = limits.filter(isKnown).map((limit) =>
          [
            limit.name ? `${t.windows[limit.window]} (${limit.name})` : t.windows[limit.window],
            t.left(100 - usedOf(limit)),
            ...(limit.resets_at === null ? [] : [t.resets(resetTime(limit.resets_at, t))]),
          ].join(' · '),
        )
        // The last numbers stay, but not as if they were new.
        const old = error !== undefined
        const label = [t.programs[s], ...lines, ...(old ? [describeError(error, t)] : [])].join('\n')
        return (
          <button key={s} className={`ring ${levelOf(100 - left)} ${old ? 'old' : ''}`} aria-label={label} title={label} onClick={onOpen}>
            <i style={{ '--part': left / 100 } as CSSProperties} />
            <Icon name={s} size={12} />
          </button>
        )
      })}
    </div>
  )
}

export function UsagePanel({ usage }: { usage: Usage }) {
  const t = useTexts()
  return (
    <section className="usage" aria-label={t.usage}>
      <h3>{t.usage}</h3>
      <div className="cards">
        {SUBSCRIPTIONS.map((s) => (
          <Subscribed key={s} name={t.programs[s]} answer={usage.answers[s]} onAsk={() => usage.ask(s)} />
        ))}
      </div>
    </section>
  )
}

function Subscribed(props: { name: string; answer: Answer | undefined; onAsk: () => void }) {
  const t = useTexts()
  const { name, answer } = props
  const note = answer?.loading
    ? t.usageLoading
    : answer?.at
      ? t.usageAt(timeAgo(answer.at, t), clockTime(answer.at, t))
      : ''
  return (
    <div role="group" aria-label={name} className="subscription">
      <header>
        <strong>{name}</strong>
        <small>{note}</small>
        <button
          className="refresh"
          aria-label={t.refreshUsage(name)}
          title={t.refreshUsage(name)}
          disabled={answer?.loading}
          onClick={props.onAsk}
        >
          <Icon name="refresh" size={14} />
        </button>
      </header>
      {answer?.error !== undefined && <p className="problem">{describeError(answer.error, t)}</p>}
      <ul>
        {answer?.limits?.map((limit, i) => (
          <LimitRow key={i} limit={limit} />
        ))}
      </ul>
    </div>
  )
}

function LimitRow({ limit }: { limit: Limit }) {
  const t = useTexts()
  const label = limit.name ? `${t.windows[limit.window]} · ${limit.name}` : t.windows[limit.window]
  const used = isKnown(limit) ? usedOf(limit) : null
  const level = used === null ? '' : levelOf(used)
  return (
    <li className={level}>
      <span className="what">
        <span>{label}</span>
        <b>{used === null ? t.usedUnknown : t.used(used)}</b>
      </span>
      {used !== null && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
          className="meter"
        >
          <span style={{ width: `${used}%` }} />
        </div>
      )}
      {limit.resets_at !== null && <small>{t.resets(resetTime(limit.resets_at, t))}</small>}
    </li>
  )
}
