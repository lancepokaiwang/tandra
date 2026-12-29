import { type FormEvent, useState } from 'react'
import { clockTime, resetTime, type Texts, useTexts } from '../i18n'
import { LONGEST, PERIODS, type Quiet, quietFor } from '../quiet'
import { Icon } from './Icon'

/** With the day, if it is not today. */
export const quietEnd = (at: number, t: Texts) =>
  new Date(at).toDateString() === new Date().toDateString() ? clockTime(at, t) : resetTime(at / 1000, t)

export const quietText = (quiet: number | 'always', t: Texts) =>
  quiet === 'always' ? t.quietOn : t.quietUntil(quietEnd(quiet, t))

/** Stays in sight, so that nobody takes the silence for a fault. */
export function QuietBar({ quiet, onEnd }: { quiet: Quiet; onEnd: () => void }) {
  const t = useTexts()
  if (quiet === null) return null
  return (
    <div className="quiet-bar" role="status">
      <Icon name="moon" size={16} />
      <strong>{quiet === 'always' ? t.quietNow : t.quietNowUntil(quietEnd(quiet, t))}</strong>
      <span>{t.quietMeans}</span>
      <button onClick={onEnd}>{t.quietBack}</button>
    </div>
  )
}

const UNITS = { minutes: 1, hours: 60 }

/** For how long neither the sound nor the system says anything. */
export function QuietChoice(props: { quiet: Quiet; onChange: (quiet: Quiet) => void }) {
  const t = useTexts()
  const [amount, setAmount] = useState('2')
  const [unit, setUnit] = useState<keyof typeof UNITS>('hours')
  const start = (e: FormEvent) => {
    e.preventDefault()
    props.onChange(quietFor(Number(amount) * UNITS[unit]))
  }
  return (
    <section className="quiet" aria-label={t.quiet}>
      <h3>{t.quiet}</h3>
      <p role="status">
        {props.quiet === null ? (
          <small>{t.quietHint}</small>
        ) : (
          <>
            <Icon name="moon" size={14} />
            {quietText(props.quiet, t)}
          </>
        )}
      </p>
      {props.quiet !== null ? (
        <button onClick={() => props.onChange(null)}>{t.quietOff}</button>
      ) : (
        <>
          <div className="quiet-times">
            {PERIODS.map((minutes) => (
              <button key={minutes} onClick={() => props.onChange(quietFor(minutes))}>
                {minutes < 60 ? t.quietMinutes(minutes) : t.quietHours(minutes / 60)}
              </button>
            ))}
            <button onClick={() => props.onChange('always')}>{t.quietAlways}</button>
          </div>
          <form className="quiet-times" onSubmit={start}>
            <label htmlFor="quiet-own">{t.quietOwn}</label>
            <input
              id="quiet-own"
              type="number"
              required
              min={1}
              max={LONGEST / UNITS[unit]}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <select aria-label={t.quietUnit} value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}>
              <option value="minutes">{t.quietUnits.minutes}</option>
              <option value="hours">{t.quietUnits.hours}</option>
            </select>
            <button>{t.quietStart}</button>
          </form>
        </>
      )}
    </section>
  )
}
