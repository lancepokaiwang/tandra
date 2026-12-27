import type { OwnTimer } from './api'
import type { Schedule } from './schedules'

/** Stands before the text, which so can never be a command of the tool. */
const HEAD = /^\[Tandra: scheduled message ([\w-]+)[^\]]*\]\n\n([\s\S]*)$/

/** What the agent is told at the time. It can end what comes again and again. */
export function timerText({ id, prompt, rule }: Schedule): string {
  const end = rule.kind === 'once' ? '' : '. When it is no longer needed, call stop_scheduled_message with this id.'
  return `[Tandra: scheduled message ${id}${end}]\n\n${prompt}`
}

export function timerIn(text: string): { id: string; text: string } | null {
  const found = HEAD.exec(text)
  return found && { id: found[1]!, text: found[2]! }
}

const ASK = 'Plan this for later in this conversation with the schedule_message tool of Tandra: '

/** Tools have commands of the same name, for example for the cloud. So this is said in words. */
export const askToSchedule = (what: string) => ASK + what

export const asksToSchedule = (text: string) => text.startsWith(ASK)

/** The text as the user knows it. */
export function spoken(text: string): string {
  return timerIn(text)?.text ?? (asksToSchedule(text) ? `/schedule ${text.slice(ASK.length)}` : text)
}

const HALF_A_YEAR_MS = 183 * 24 * 3_600_000

/** Whether it was to come once, and that time has passed. The tools do not say so. */
export function isOver({ cron, once }: OwnTimer, now: Date): boolean {
  const [, minute, hour, day, month] = /^(\d+) (\d+) (\d+) (\d+) \S+$/.exec(cron.trim()) ?? []
  if (!once || month === undefined) return false
  const at = new Date(now.getFullYear(), Number(month) - 1, Number(day), Number(hour), Number(minute))
  // There is no year, so it is the nearest one.
  const left = at.getTime() - now.getTime()
  return left > HALF_A_YEAR_MS || (left <= 0 && left > -HALF_A_YEAR_MS)
}
