import type { Project } from './api'

/** What tells projects with the same name apart. */
export type Mark = {
  /** The end of the path, as short as possible. */
  where: string
  /** Counts from 1 in the order in which the projects were added. */
  number: number
}

const parts = (path: string) => path.split(/[\\/]/).filter(Boolean)

/** Only for projects that share their name with another one. */
export function marks(projects: Project[]): Map<number, Mark> {
  const groups = new Map<string, Project[]>()
  for (const p of projects) {
    const key = p.name.toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), p])
  }
  const found = new Map<number, Mark>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const byAge = [...group].sort((a, b) => a.id - b.id)
    byAge.forEach((p, i) => {
      const own = parts(p.path)
      const end = (of: string[], count: number) => of.slice(-count).join('/').toLowerCase()
      const others = group.filter((other) => other !== p).map((other) => parts(other.path))
      let count = 1
      while (count < own.length && others.some((other) => end(other, count) === end(own, count))) count++
      found.set(p.id, { where: own.slice(-count).join('/'), number: i + 1 })
    })
  }
  return found
}
