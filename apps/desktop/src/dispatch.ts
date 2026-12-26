import { useEffect, useState } from 'react'
import { type Claimed, claimDispatch, type Progress, type Project, reportDispatch } from './api'
import { type Chats, type ChatState, isWorking, running } from './chats'
import { isActive } from './components/Dispatch'

const ROUND_MS = 5000

/** What a chat says that has lost its run. The window translates it. */
const LOST = { code: 'dispatch_lost', detail: 'this chat no longer runs its dispatch' }

/** Errors of the backend have a code and a detail, those of a tool are text. */
function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('detail' in error && error.detail) return String(error.detail)
    if ('message' in error && error.message) return String(error.message)
    if ('code' in error) return String(error.code)
  }
  return String(error)
}

/** What the chat of a run says about the run. Without a state it was closed. */
export function progressOf(state: ChatState | undefined): Progress {
  if (!state) return { state: 'failed', reason: 'closed' }
  if (state.failure !== undefined) return { state: 'failed', reason: errorText(state.failure) }
  if (state.closed) return { state: 'failed', reason: 'closed' }
  if (state.stopped) return { state: 'failed', reason: 'stopped' }
  if (state.asks.length > 0) return { state: 'asking' }
  return { state: isWorking(state) ? 'working' : 'rested' }
}

/** Where the chat of a run is. */
type Place = { chats: Chats; key: string }

type Run = {
  claimed: Claimed
  /** Missing until the view of the project has started the chat. */
  place?: Place
  /** Whether the list of projects was loaded again to find its project. */
  search?: 'running' | 'over'
  /** Has failed for a reason that the chat does not know. Nothing changes that. */
  ending?: Progress
  /** The last progress that was sent, as JSON. */
  told?: string
  /** The reports that are under way. */
  sending?: Promise<void>
  unsubscribe?: () => void
}

/**
 * Claims dispatches and reports on them until they are over. It outlives the
 * views of the projects, so a run whose view is gone still ends.
 */
export class Runner {
  projects: Project[] | undefined
  private held = new Map<number, Run>()
  /** The last chat of each dispatch, also after its run. */
  private places = new Map<number, Place>()
  private claiming = false

  constructor(
    private onRuns: (runs: Claimed[]) => void,
    /** Loads `projects` again. */
    private reload: () => Promise<void>,
  ) {}

  /** Gives a function that ends it. */
  start() {
    let on = true
    const round = async () => {
      for (const run of [...this.held.values()]) this.report(run)
      // The backend interrupts what is claimed but not named in the next claim,
      // so there is never more than one claim at a time.
      if (this.claiming) return
      this.claiming = true
      try {
        while (on) {
          const claimed = await claimDispatch([...this.held.keys()])
          if (!claimed) break
          await this.take(claimed)
        }
      } catch {
        // The next round tries again.
      } finally {
        this.claiming = false
      }
    }
    round()
    const timer = setInterval(round, ROUND_MS)
    return () => {
      on = false
      clearInterval(timer)
    }
  }

  /** Lets `open` start the chat of a run, but only once for each attempt. */
  begin(claimed: Claimed, open: () => Place) {
    const run = this.held.get(claimed.id)
    if (run?.claimed !== claimed || run.place || run.ending) return
    const place = open()
    run.place = place
    this.places.set(claimed.id, place)
    run.unsubscribe = place.chats.subscribe(() => {
      if (JSON.stringify(this.progress(run)) !== run.told) this.report(run)
    })
    this.report(run)
  }

  /** Names the chat of a run that goes on. */
  chatOf = (id: number) => this.held.get(id)?.place?.key

  /** Ends a run for the user. Resolves when that was reported or could not be. */
  async stop(id: number) {
    const run = this.held.get(id)
    if (!run) return
    run.ending = { state: 'failed', reason: 'stopped' }
    if (run.place) this.halt(run.place)
    await this.report(run)
  }

  private async take(claimed: Claimed) {
    const old = this.held.get(claimed.id)
    if (old) this.drop(old)
    // Two attempts must not work on the same task. A tool that does not react
    // must not hold up the others, so this does not wait for long.
    const before = this.places.get(claimed.id)
    if (before) {
      await Promise.race([this.lose(before), new Promise((resolve) => setTimeout(resolve, ROUND_MS))])
    }
    const run: Run = { claimed }
    this.held.set(claimed.id, run)
    this.report(run)
    this.tell()
  }

  /** Nothing while the chat is still to be started. */
  private progress(run: Run): Progress | undefined {
    if (run.ending) return run.ending
    if (run.place) return progressOf(run.place.chats.state(run.place.key))
    const project = this.projectOf(run)
    if (!project && run.search !== 'over') return undefined
    // Without its folder, no view would ever start the chat.
    if (!project?.exists) run.ending = { state: 'failed', reason: 'no_folder' }
    return run.ending
  }

  private projectOf = (run: Run) => this.projects?.find(({ id }) => id === run.claimed.project_id)

  /**
   * A project can have been added on the command line. The next round decides,
   * when the window has had time to show the new list.
   */
  private async search(run: Run) {
    run.search = 'running'
    await this.reload()
    run.search = 'over'
  }

  private holds = (run: Run) => this.held.get(run.claimed.id) === run

  /** Joins the reports that are under way, which end with the latest state. */
  private report(run: Run): Promise<void> {
    if (run.sending) return run.sending
    if (!run.place && !run.ending && !run.search && !this.projectOf(run)) this.search(run)
    if (!this.holds(run) || !this.progress(run)) return Promise.resolve()
    return (run.sending = this.send(run))
  }

  /** One after the other, so that an old state never arrives after a new one. */
  private async send(run: Run) {
    const { id, attempts } = run.claimed
    const now = () => JSON.stringify(this.progress(run))
    do {
      const progress = this.progress(run)!
      run.told = JSON.stringify(progress)
      try {
        const answer = await reportDispatch(id, attempts, progress)
        // A newer attempt can have replaced it in the meantime.
        if (!this.holds(run)) break
        if (!answer || !isActive(answer)) {
          this.drop(run)
          this.tell()
          if (!run.place) break
          if (!answer) this.lose(run.place)
          // The agent is free for another run now. A new message of the user
          // is not part of the one that failed.
          else if (answer.status === 'failed' && !run.ending && now() === run.told) this.halt(run.place)
          break
        }
      } catch {
        // The run stays, and the next round tries again.
      }
    } while (this.holds(run) && now() !== run.told)
    run.sending = undefined
  }

  private drop(run: Run) {
    run.unsubscribe?.()
    this.held.delete(run.claimed.id)
  }

  /** Ends what the agent does in a chat, with its helpers. */
  private halt({ chats, key }: Place) {
    const state = chats.state(key)
    if (!state) return
    if (state.busy && !state.stopped) chats.interrupt(key)
    for (const helper of running(state)) if (helper.canStop) chats.stop(key, helper.id)
  }

  /**
   * Ends a chat whose run belongs to somebody else, and says there why.
   * Resolves at the end of its turn.
   */
  private async lose(place: Place) {
    const { chats, key } = place
    this.halt(place)
    if (chats.state(key)?.closed === false) chats.report(key, LOST)
    // The end of the turn takes the text away.
    const state = await chats.rest(key)
    if (state && !state.closed && state.error === undefined) chats.report(key, LOST)
  }

  private tell() {
    // What cannot start has nothing to show.
    const runs = [...this.held.values()].filter((run) => run.place || !run.ending)
    this.onRuns(runs.map((run) => run.claimed))
  }
}

/** The runs of this window, and what looks after them. */
export function useDispatches(projects: Project[] | undefined, reload: () => Promise<void>): [Claimed[], Runner] {
  const [runs, setRuns] = useState<Claimed[]>([])
  const [runner] = useState(() => new Runner(setRuns, reload))
  useEffect(() => {
    runner.projects = projects
  }, [runner, projects])
  const known = projects !== undefined
  // The first claim also ends what an earlier page has left behind.
  useEffect(() => (known ? runner.start() : undefined), [runner, known])
  return [runs, runner]
}
