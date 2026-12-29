import { useEffect, useState } from 'react'

/** Until when no sound and no message of the system comes, in milliseconds. */
export type Quiet = number | 'always' | null

const MINUTE = 60_000
/** In minutes. */
export const LONGEST = 7 * 24 * 60
export const PERIODS = [30, 60, 240] as const
/** A computer that has slept, or a clock that was set, is noticed after so long. */
const LOOK_MS = 30_000

export const isQuiet = (quiet: Quiet, now = Date.now()) => quiet === 'always' || (quiet !== null && now < quiet)

export const quietFor = (minutes: number, now = Date.now()): Quiet =>
  now + Math.max(1, Math.min(Math.round(minutes), LONGEST)) * MINUTE

/** Nothing that is over, broken, or longer than the user can choose. */
export function readQuiet(saved: unknown, now = Date.now()): Quiet {
  if (saved === 'always') return saved
  return typeof saved === 'number' && saved > now && saved <= now + LONGEST * MINUTE ? saved : null
}

/** The same, but nothing as soon as it is over. */
export function useQuiet(quiet: Quiet): Quiet {
  const [, look] = useState(0)
  const on = isQuiet(quiet)
  useEffect(() => {
    if (!on || typeof quiet !== 'number') return
    const again = () => look((n) => n + 1)
    const end = setTimeout(again, Math.min(quiet - Date.now(), LONGEST * MINUTE))
    const timer = setInterval(again, LOOK_MS)
    return () => {
      clearTimeout(end)
      clearInterval(timer)
    }
  }, [on, quiet])
  return on ? quiet : null
}
