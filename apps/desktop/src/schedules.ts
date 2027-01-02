import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { readText, write } from './keeping'
import type { Plan, Subscription } from './api'

export type Rule =
  /** `at` is the local time as the field of the form has it. */
  | { kind: 'once'; at: string }
  | { kind: 'hourly'; every: number }
  | { kind: 'minutes'; every: number }
  /** Days are numbered from Sunday, which is 0. */
  | { kind: 'weekly'; days: number[]; time: string }

export type Schedule = {
  id: string
  title: string
  prompt: string
  project: number
  tool: Subscription
  rule: Rule
  /** The conversation that it is for. Otherwise a new one begins each time. */
  chat?: string
  /** What the user knows that conversation by. */
  chatTitle?: string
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
    case 'minutes':
      return new Date(from.getTime() + Math.max(1, rule.every) * 60_000)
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

const two = (n: number) => String(n).padStart(2, '0')

function ruleOf(when: Plan['when'], now: Date): Rule | null {
  switch (when.kind) {
    case 'in': {
      const at = new Date(Math.ceil(now.getTime() / 60_000 + when.minutes) * 60_000)
      const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
      return { kind: 'once', at: `${day}T${two(at.getHours())}:${two(at.getMinutes())}` }
    }
    case 'at':
      return { kind: 'once', at: when.time }
    case 'every':
      return { kind: 'minutes', every: when.minutes }
    case 'weekly':
      return { kind: 'weekly', days: when.days, time: when.time }
    default:
      return null
  }
}

/** What an agent has planned, or nothing if that time will never come. */
export function fromPlan(
  { id, message, when }: Plan,
  place: Pick<Schedule, 'project' | 'tool' | 'chat' | 'chatTitle'>,
  now: Date,
): Schedule | null {
  const rule = ruleOf(when, now)
  if (!rule || !nextRun(rule, now)) return null
  const title = message.split('\n')[0]!.slice(0, 60)
  return { ...place, id, title, prompt: message, rule, on: true, next: null, last: null, missed: null }
}

const planned = (schedule: Schedule, from: Date): Schedule => {
  const next = schedule.on ? nextRun(schedule.rule, from) : null
  return { ...schedule, next: next?.toISOString() ?? null }
}

/** What the user has changed is planned again only if it changes the time. */
export function replan(old: Schedule | undefined, one: Schedule, now: Date): Schedule {
  const same = old?.on === one.on && JSON.stringify(old.rule) === JSON.stringify(one.rule)
  // It can have run while the user was editing it.
  const last = old?.last ?? one.last
  if (same) return { ...one, last, next: old.next, missed: old.missed }
  return { ...planned(one, now), last, missed: null }
}

/**
 * Splits off those that have to run now, and plans the next time of each. One
 * that cannot start is `blocked`, and is tried again until it is too late.
 */
export function due(
  all: Schedule[],
  now: Date,
  canRun: (schedule: Schedule) => boolean = () => true,
): { all: Schedule[]; run: Schedule[]; blocked: Schedule[] } {
  const run: Schedule[] = []
  const blocked: Schedule[] = []
  const next = all.map((one) => {
    if (!one.on || !one.next || new Date(one.next) > now) return one
    const late = now.getTime() - new Date(one.next).getTime() > GRACE_MS
    if (!late && !canRun(one)) {
      blocked.push(one)
      return one
    }
    if (!late) run.push(one)
    const after = planned(one, now)
    return {
      ...after,
      on: after.next !== null,
      last: late ? one.last : now.toISOString(),
      missed: late ? one.next : null,
    }
  })
  return { all: run.length > 0 || next.some((one, i) => one !== all[i]) ? next : all, run, blocked }
}

function read(): Schedule[] {
  try {
    const all: unknown = JSON.parse(readText(KEY) ?? '[]')
    return Array.isArray(all) ? (all as Schedule[]) : []
  } catch {
    return []
  }
}

/** A message that was sent when Tandra was closed may never have arrived. */
const afterStart = (all: Schedule[]) =>
  all.map((one) => (one.chat && one.rule.kind === 'once' && !one.on && one.last && !one.missed ? { ...one, missed: one.last } : one))

export type Schedules = {
  all: Schedule[]
  save: (schedule: Schedule) => void
  remove: (id: string) => void
  /** Of a project that is gone. */
  forget: (project: number) => void
  /** Of a conversation: the one with this id, or all. */
  removeFrom: (chat: string, id: string | null) => void
  /** Notes that this time was skipped after all. */
  miss: (id: string) => void
  /** Its message has reached the agent, or has not. */
  settle: (id: string, ok: boolean) => void
  has: (id: string) => boolean
}

const Current = createContext<Schedules | null>(null)
export const SchedulesProvider = Current.Provider
export const useAllSchedules = () => useContext(Current)

type Runs = {
  canRun: (schedule: Schedule) => boolean
  onRun: (schedule: Schedule) => void
  /** Called once for each time that cannot start. */
  onBlocked: (schedule: Schedule) => void
  /** There was no room to write down that it runs now, so it does not. */
  onUnwritten: (schedule: Schedule) => void
}

export function useSchedules(ready: boolean, runs: Runs): Schedules {
  const [all, setAll] = useState(() => afterStart(read()))
  const change = (next: Schedule[]) => {
    const written = write(KEY, next)
    setAll(next)
    return written
  }
  const latest = useRef(runs)
  latest.current = runs
  /** The times that the user has heard of. */
  const told = useRef(new Set<string>())
  useEffect(() => {
    if (!ready) return
    change(afterStart(read()))
    const look = () => {
      const before = read()
      const { all, run, blocked } = due(before, new Date(), latest.current.canRun)
      for (const one of blocked) {
        const time = `${one.id} ${one.next}`
        if (told.current.has(time)) continue
        told.current.add(time)
        latest.current.onBlocked(one)
      }
      if (all === before) return
      // Written down first: it must not run twice, whatever happens next.
      if (change(all)) {
        for (const one of run) latest.current.onRun(one)
        return
      }
      const missed = (one: Schedule) => run.find(({ id }) => id === one.id)
      change(all.map((one) => (missed(one) ? { ...one, last: missed(one)!.last, missed: missed(one)!.next } : one)))
      for (const one of run) latest.current.onUnwritten(one)
    }
    look()
    const timer = setInterval(look, LOOK_MS)
    return () => clearInterval(timer)
  }, [ready])
  // The same object until something changes, because every chat reads it.
  return useMemo(() => actions(all, change), [all])
}

function actions(all: Schedule[], change: (next: Schedule[]) => unknown): Schedules {
  const miss = (id: string) =>
    change(read().map((one) => (one.id === id ? { ...one, missed: one.last ?? one.missed } : one)))
  return {
    all,
    save: (one) => {
      const old = read()
      const fresh = replan(old.find(({ id }) => id === one.id), one, new Date())
      change(old.some(({ id }) => id === one.id) ? old.map((other) => (other.id === one.id ? fresh : other)) : [...old, fresh])
    },
    remove: (id) => change(read().filter((one) => one.id !== id)),
    forget: (project) => change(read().filter((one) => one.project !== project)),
    removeFrom: (chat, id) => change(read().filter((one) => one.chat !== chat || (id !== null && one.id !== id))),
    miss,
    settle: (id, ok) => {
      if (!ok) return miss(id)
      // It can have been sent before its time, which then still comes.
      const isDone = (one: Schedule) => one.id === id && one.rule.kind === 'once' && !one.on && !!(one.last || one.missed)
      if (read().some(isDone)) change(read().filter((one) => !isDone(one)))
    },
    has: (id) => read().some((one) => one.id === id),
  }
}
