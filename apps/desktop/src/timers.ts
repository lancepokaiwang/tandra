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
