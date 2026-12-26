import { useEffect, useRef, useState } from 'react'
import type { Subscription } from './api'

export type Rule =
  /** `at` is the local time as the field of the form has it. */
  | { kind: 'once'; at: string }
  | { kind: 'hourly'; every: number }
  /** Days are numbered from Sunday, which is 0. */
  | { kind: 'weekly'; days: number[]; time: string }

export type Schedule = {
  id: string
  title: string
  prompt: string
  project: number
  tool: Subscription
  rule: Rule
  on: boolean
  /** ISO times. */
  next: string | null
  last: string | null
  /** The time before the next one passed without Tandra. */
  missed: string | null
}

export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
/** A computer that was asleep for a moment is still in time. */
const GRACE_MS = 10 * 60_000
const LOOK_MS = 15_000
const KEY = 'tandra.schedules'

/** The first time after `from`. */
export function nextRun(rule: Rule, from: Date): Date | null {
  switch (rule.kind) {
    case 'once': {
      const at = new Date(rule.at)
      return at > from ? at : null
    }
    case 'hourly':
      return new Date(from.getTime() + Math.max(1, rule.every) * 3_600_000)
    case 'weekly': {
      const [hours = 0, minutes = 0] = rule.time.split(':').map(Number)
      for (let day = 0; day <= 7; day++) {
        // Built from its parts, so that it stays right when the clocks change.
        const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + day, hours, minutes)
        if (at > from && rule.days.includes(at.getDay())) return at
      }
      return null
    }
  }
}

const planned = (schedule: Schedule, from: Date): Schedule => {
  const next = schedule.on ? nextRun(schedule.rule, from) : null
  return { ...schedule, next: next?.toISOString() ?? null }
}

/** Splits off those that have to run now, and plans the next time of each. */
export function due(all: Schedule[], now: Date): { all: Schedule[]; run: Schedule[] } {
  const run: Schedule[] = []
  const next = all.map((one) => {
    if (!one.on || !one.next || new Date(one.next) > now) return one
    const late = now.getTime() - new Date(one.next).getTime() > GRACE_MS
    if (!late) run.push(one)
    const after = planned(one, now)
    return {
      ...after,
      on: after.next !== null,
      last: late ? one.last : now.toISOString(),
      missed: late ? one.next : null,
    }
  })
  return { all: run.length > 0 || next.some((one, i) => one !== all[i]) ? next : all, run }
}

function read(): Schedule[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(all) ? (all as Schedule[]) : []
  } catch {
    return []
  }
}

export type Schedules = {
  all: Schedule[]
  save: (schedule: Schedule) => void
  remove: (id: string) => void
  /** Of a project that is gone. */
  forget: (project: number) => void
}

/** `onRun` starts one, and says whether it could. */
export function useSchedules(ready: boolean, onRun: (schedule: Schedule) => void): Schedules {
  const [all, setAll] = useState(read)
  const change = (next: Schedule[]) => {
    localStorage.setItem(KEY, JSON.stringify(next))
    setAll(next)
  }
  const start = useRef(onRun)
  start.current = onRun
  useEffect(() => {
    if (!ready) return
    const look = () => {
      const before = read()
      const { all, run } = due(before, new Date())
      if (all === before) return
      // Written down first: it must not run twice, whatever happens next.
      change(all)
      for (const one of run) start.current(one)
    }
    look()
    const timer = setInterval(look, LOOK_MS)
    return () => clearInterval(timer)
  }, [ready])
  return {
    all,
    save: (one) => {
      const fresh = { ...planned(one, new Date()), missed: null }
      const old = read()
      change(old.some(({ id }) => id === one.id) ? old.map((other) => (other.id === one.id ? fresh : other)) : [...old, fresh])
    },
    remove: (id) => change(read().filter((one) => one.id !== id)),
    forget: (project) => change(read().filter((one) => one.project !== project)),
  }
}
