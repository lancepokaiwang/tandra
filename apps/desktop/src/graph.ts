import type { Commit } from './api'

/** From one place at the top or in the middle of a row to another one below it. */
export type Line = { from: number; to: number; color: number }
export type Row = {
  /** The place of the commit, counted from the left. */
  column: number
  color: number
  /** From the row above to the commit. */
  top: Line[]
  /** From the commit to the row below. */
  bottom: Line[]
  /** Those that pass by. */
  through: Line[]
  /** How many places the row needs. */
  width: number
}

/** How many colours the lines have. */
export const COLORS = 5
/** The list is narrow. The branches beyond that share the last place. */
const MOST_COLUMNS = 8

/** Lines at the same place cover each other. */
function visible(lines: Line[]): Line[] {
  const last = MOST_COLUMNS - 1
  const seen = new Set<string>()
  return lines.flatMap(({ from, to, color }) => {
    const line = { from: Math.min(from, last), to: Math.min(to, last), color }
    const key = `${line.from} ${line.to}`
    if (seen.has(key)) return []
    seen.add(key)
    return [line]
  })
}

/**
 * Gives each commit a place, so that lines can go from it to its parents. The
 * commits come before their parents. A line stays at its place until it ends.
 */
export function layOut(commits: Pick<Commit, 'hash' | 'parents'>[]): Row[] {
  /** The commit that the line at each place goes to. */
  const lanes: ({ hash: string; color: number } | undefined)[] = []
  let next = 0
  /** One that no other line has now, or at least not those beside this place. */
  const newColor = (at: number) => {
    const taken = lanes.map((lane) => lane?.color)
    const beside = [taken[at - 1], taken[at + 1]]
    const all = Array.from({ length: COLORS }, (_, i) => (next + i) % COLORS)
    const color = all.find((one) => !taken.includes(one)) ?? all.find((one) => !beside.includes(one))!
    next = (color + 1) % COLORS
    return color
  }
  const free = () => {
    const at = lanes.indexOf(undefined)
    return at < 0 ? lanes.length : at
  }
  return commits.map(({ hash, parents }) => {
    const before = [...lanes]
    const waiting = before.findIndex((lane) => lane?.hash === hash)
    const column = waiting < 0 ? free() : waiting
    const color = before[column]?.color ?? newColor(column)
    const top: Line[] = []
    const through: Line[] = []
    before.forEach((lane, at) => {
      if (!lane) return
      if (lane.hash !== hash) {
        through.push({ from: at, to: at, color: lane.color })
        return
      }
      top.push({ from: at, to: column, color: lane.color })
      lanes[at] = undefined
    })
    const [first, ...others] = parents
    lanes[column] = first === undefined ? undefined : { hash: first, color }
    const bottom: Line[] = first === undefined ? [] : [{ from: column, to: column, color }]
    for (const parent of others) {
      let to = lanes.findIndex((lane) => lane?.hash === parent)
      if (to < 0) {
        to = free()
        lanes[to] = { hash: parent, color: newColor(to) }
      }
      bottom.push({ from: column, to, color: lanes[to]!.color })
    }
    const places = [column, ...[...top, ...bottom, ...through].flatMap(({ from, to }) => [from, to])]
    return {
      column: Math.min(column, MOST_COLUMNS - 1),
      color,
      top: visible(top),
      bottom: visible(bottom),
      through: visible(through),
      width: Math.min(Math.max(...places) + 1, MOST_COLUMNS),
    }
  })
}
