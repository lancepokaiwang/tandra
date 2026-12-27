import type { Command } from './api'
import { rank } from './mentions'

/** What all tools have, or most of them. */
const FIRST = ['goal', 'persistent', 'compact', 'plan', 'review', 'code-review', 'btw', 'schedule']

/** Of Tandra, and for all tools. Some have another one of this name, for the cloud. */
const SCHEDULE: Command = { name: 'schedule', description: null, hint: null, skill: false }
export const withOurs = (all: Command[]) => [...all.filter(({ name }) => name !== SCHEDULE.name), SCHEDULE]

/** What the user has typed of a command, up to the cursor. It can only begin a message. */
export function slashAt(text: string, cursor: number): string | null {
  return /^\/(\S*)$/.exec(text.slice(0, cursor))?.[1] ?? null
}

/** The commands that fit, the best first. Those of the tool stand before the skills. */
export function findCommands(all: Command[], query: string): Command[] {
  const wanted = query.toLowerCase()
  const place = ({ name, skill }: Command) => {
    const at = FIRST.indexOf(name)
    return skill ? FIRST.length + 1 : at < 0 ? FIRST.length : at
  }
  /** Skills of a plugin have its name in front. */
  const fit = ({ name }: Command) =>
    Math.min(...[name, name.slice(name.lastIndexOf(':') + 1)].map((part) => rank(part, wanted) ?? 3))
  return all
    .map((command) => ({ command, fit: fit(command) }))
    .filter((one) => one.fit < 3)
    .sort((a, b) => Number(a.command.skill) - Number(b.command.skill) || a.fit - b.fit || place(a.command) - place(b.command))
    .map((one) => one.command)
}
