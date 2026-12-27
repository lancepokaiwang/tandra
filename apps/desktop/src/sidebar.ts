/** What the sidebar shows above the projects. The settings are below them, always. */
export const PLACES = ['overview', 'report', 'schedules', 'chats', 'notices', 'search'] as const
export type PlaceId = (typeof PLACES)[number]
/** The lists of a project. */
export const TABS = ['files', 'changes', 'tasks', 'conversations', 'pulls'] as const
export type TabId = (typeof TABS)[number]
/** One of several that the user can put in order and hide. */
export type Shown<T extends string> = { id: T; hidden: boolean }
export type PlaceSetting = Shown<PlaceId>
export type TabSetting = Shown<TabId>

export type Folder = { id: string; name: string; open: boolean; projects: number[] }
/** A project by its number, or a folder with some. */
export type Entry = number | Folder

/** The key of the space below all entries. */
export const END = 'end'
/** Where something is put: next to another one, or into a folder. */
export type Spot = { key: string; where: 'before' | 'after' | 'into' }

export const keyOf = (entry: Entry) => (typeof entry === 'number' ? `project ${entry}` : `folder ${entry.id}`)
const listOf = (saved: unknown): unknown[] => (Array.isArray(saved) ? saved : [])

/** Each one exactly once, also those that a later version has added. */
export function readShown<T extends string>(names: readonly T[], saved: unknown): Shown<T>[] {
  const all: Shown<T>[] = []
  for (const one of listOf(saved) as ({ id?: unknown; hidden?: unknown } | null)[]) {
    const id = names.find((name) => name === one?.id)
    if (id && !all.some((other) => other.id === id)) all.push({ id, hidden: one!.hidden === true })
  }
  return [...all, ...names.filter((id) => !all.some((one) => one.id === id)).map((id) => ({ id, hidden: false }))]
}

/** `key` ends with the name of another one, as in `place report`. */
export function moveShown<T extends string>(all: Shown<T>[], id: T, { key, where }: Spot): Shown<T>[] {
  const one = all.find((other) => other.id === id)
  const rest = all.filter((other) => other !== one)
  const at = rest.findIndex((other) => other.id === key.split(' ')[1])
  return one && at >= 0 ? insert(rest, where === 'after' ? at + 1 : at, one) : all
}

/** Takes over only what is valid. A project is where it is named first. */
export function readTree(saved: unknown): Entry[] {
  const seen = new Set<number>()
  const folders = new Set<string>()
  const isNew = (id: unknown): id is number => Number.isInteger(id) && !seen.has(id as number) && !!seen.add(id as number)
  return listOf(saved).flatMap((one): Entry[] => {
    if (typeof one === 'number') return isNew(one) ? [one] : []
    const { id, name, open, projects } = (one ?? {}) as Partial<Record<keyof Folder, unknown>>
    if (typeof id !== 'string' || typeof name !== 'string' || folders.has(id)) return []
    folders.add(id)
    return [{ id, name, open: open !== false, projects: listOf(projects).filter(isNew) }]
  })
}

/** The projects that there are, in the order of the user. New ones come last. */
export function arrange(tree: Entry[], ids: number[]): Entry[] {
  const known = new Set(flat(tree))
  const isThere = (id: number) => ids.includes(id)
  return [
    ...tree.flatMap((entry): Entry[] =>
      typeof entry === 'number' ? (isThere(entry) ? [entry] : []) : [{ ...entry, projects: entry.projects.filter(isThere) }],
    ),
    ...ids.filter((id) => !known.has(id)),
  ]
}

export const flat = (tree: Entry[]): number[] => tree.flatMap((entry) => (typeof entry === 'number' ? entry : entry.projects))

/** The place at the top where a key is, or the folder around it. */
const topOf = (tree: Entry[], key: string) =>
  tree.findIndex((entry) => keyOf(entry) === key || (typeof entry !== 'number' && entry.projects.some((id) => keyOf(id) === key)))

const without = (tree: Entry[], key: string): Entry[] =>
  tree
    .filter((entry) => keyOf(entry) !== key)
    .map((entry) => (typeof entry === 'number' ? entry : { ...entry, projects: entry.projects.filter((id) => keyOf(id) !== key) }))

const insert = <T>(all: T[], at: number, ...some: T[]) => [...all.slice(0, at), ...some, ...all.slice(at)]

export function move(tree: Entry[], key: string, { key: target, where }: Spot): Entry[] {
  const entry = tree.find((one) => keyOf(one) === key) ?? flat(tree).find((id) => keyOf(id) === key)
  if (entry !== undefined && target === END) return [...without(tree, key), entry]
  if (entry === undefined || key === target || topOf(tree, target) < 0) return tree
  const rest = without(tree, key)
  const at = topOf(rest, target)
  // The target was in the folder that is moved.
  if (at < 0) return tree
  const holder = rest[at]!
  const after = where === 'after' ? 1 : 0
  if (typeof holder !== 'number') {
    if (where === 'into') {
      return typeof entry === 'number' ? rest.with(at, { ...holder, projects: [...holder.projects, entry] }) : tree
    }
    if (typeof entry === 'number' && keyOf(holder) !== target) {
      const inside = holder.projects.findIndex((id) => keyOf(id) === target)
      return rest.with(at, { ...holder, projects: insert(holder.projects, inside + after, entry) })
    }
  }
  return insert(rest, at + after, entry)
}

/** One place up or down among its neighbours. `null` at the edge. */
export function step(tree: Entry[], key: string, by: 1 | -1): Entry[] | null {
  const top = tree.findIndex((entry) => keyOf(entry) === key)
  const holder = tree[topOf(tree, key)]
  const around = top >= 0 ? tree : typeof holder === 'object' ? holder.projects : []
  const next = around[around.findIndex((entry) => keyOf(entry) === key) + by]
  return next === undefined ? null : move(tree, key, { key: keyOf(next), where: by > 0 ? 'after' : 'before' })
}

/** Makes a folder at the place of a project, which goes into it, or at the end. */
export function intoNew(tree: Entry[], name: string, project?: number): Entry[] {
  const folder: Folder = { id: crypto.randomUUID(), name, open: true, projects: project === undefined ? [] : [project] }
  if (project === undefined) return [...tree, folder]
  const at = tree.indexOf(project)
  return at >= 0 ? tree.with(at, folder) : insert(without(tree, keyOf(project)), topOf(tree, keyOf(project)) + 1, folder)
}

/** Puts a project right below its folder. */
export function takeOut(tree: Entry[], project: number): Entry[] {
  const holder = tree[topOf(tree, keyOf(project))]
  return holder === undefined ? tree : move(tree, keyOf(project), { key: keyOf(holder), where: 'after' })
}

export const change = (tree: Entry[], id: string, part: Partial<Pick<Folder, 'name' | 'open'>>): Entry[] =>
  tree.map((entry) => (typeof entry !== 'number' && entry.id === id ? { ...entry, ...part } : entry))

/** Its projects stay where it was. */
export const dissolve = (tree: Entry[], id: string): Entry[] =>
  tree.flatMap((entry): Entry[] => (typeof entry !== 'number' && entry.id === id ? entry.projects : [entry]))
