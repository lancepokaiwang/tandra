import { saveFile } from './api'

/** What the user has changed in a file but not saved. */
export type Draft = {
  text: string
  /** The file as it was when the user began. */
  before: string
  /** Files that were read earlier than this do not count. */
  since: number
  saving?: boolean
  error?: unknown
}

const SAVE_MS = 300

/**
 * The changed files of one project. They live outside of the views, because the
 * same file can be open on both sides, and stay on this computer until they are
 * saved, also when Tandra is closed.
 */
export class Drafts {
  private all = new Map<string, Draft>()
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private names: string[] = []

  constructor(private projectId: number) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(keyOf(projectId)) ?? '{}')
      for (const [path, draft] of Object.entries(saved ?? {})) {
        if (typeof draft?.text !== 'string' || typeof draft.before !== 'string') continue
        this.all.set(path, { text: draft.text, before: draft.before, since: 0 })
      }
    } catch {
      // Broken ones are the same as none.
    }
    this.names = [...this.all.keys()]
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  get = (path: string) => this.all.get(path)

  isDirty = (path: string) => {
    const draft = this.all.get(path)
    return draft !== undefined && draft.text !== draft.before
  }

  /** The files that are not saved. The same list until it changes. */
  dirty = () => this.names

  /** `before` is what the file has now, and counts only for the first change. */
  edit(path: string, text: string, before: string) {
    const old = this.all.get(path)
    this.put(path, { since: 0, before, ...old, text, error: undefined })
  }

  /** Goes on from another version of the file, without a change of the text. */
  rebase(path: string, before: string) {
    const old = this.all.get(path)
    if (old) this.put(path, { ...old, before, error: undefined })
  }

  drop(path: string) {
    if (!this.all.delete(path)) return
    this.tell()
  }

  /** Says whether the file has the text now. */
  async save(path: string): Promise<boolean> {
    const draft = this.all.get(path)
    if (!draft || draft.saving) return false
    const { text, before } = draft
    if (text === before) return true
    this.put(path, { ...draft, saving: true, error: undefined })
    try {
      await saveFile(this.projectId, path, text, before)
      // The user may have gone on writing.
      const now = this.all.get(path)
      if (now) this.put(path, { text: now.text, before: text, since: performance.now() })
      return true
    } catch (error) {
      const now = this.all.get(path)
      if (now) this.put(path, { ...now, saving: false, error })
      return false
    }
  }

  private put(path: string, draft: Draft) {
    this.all.set(path, draft)
    this.tell()
  }

  private tell() {
    const names = [...this.all.keys()].filter(this.isDirty)
    if (names.join('\n') !== this.names.join('\n')) this.names = names
    clearTimeout(this.timer)
    this.timer = setTimeout(this.keep, SAVE_MS)
    for (const listener of [...this.listeners]) listener()
  }

  /** The project is gone, so nothing is written down any more. */
  stop = () => clearTimeout(this.timer)

  /** Writes them down. A very large one may have no room, and is only here then. */
  keep = () => {
    clearTimeout(this.timer)
    const saved = this.names.map((path) => {
      const { text, before } = this.all.get(path)!
      return [path, { text, before }]
    })
    try {
      if (saved.length === 0) localStorage.removeItem(keyOf(this.projectId))
      else localStorage.setItem(keyOf(this.projectId), JSON.stringify(Object.fromEntries(saved)))
    } catch {
      // The storage is full.
    }
  }
}

const keyOf = (projectId: number) => `tandra.drafts.${projectId}`

export const forgetDrafts = (projectId: number) => localStorage.removeItem(keyOf(projectId))
