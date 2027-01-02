import { useEffect, useRef, useState } from 'react'
import { type Claimed, claimDispatch, type Dispatch, linkDispatch, type Progress, type Project, reportDispatch } from './api'
import { type Chats, type ChatState, isWorking } from './chats'
import { isActive } from './components/Dispatch'

const ROUND_MS = 5000
/** So many claims in a row have to fail before the user hears of it. */
const FAILED_CLAIMS = 3

/** What a chat says that has lost its run. The window translates it. */
const LOST = { code: 'dispatch_lost', detail: 'this chat no longer runs its dispatch' }
const STOPPED = { code: 'dispatch_stopped', detail: 'the dispatch was stopped' }

/** The window has better words for these than the backend. */
const TRANSLATED: unknown[] = ['not_installed']

/** Errors of the backend have a code and a detail, those of a tool are text. */
function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && TRANSLATED.includes(error.code)) return String(error.code)
    if ('detail' in error && error.detail) return String(error.detail)
    if ('message' in error && error.message) return String(error.message)
    if ('code' in error) return String(error.code)
  }
  return String(error)
}

/** What the chat of a run says about the run. Without a state, the user has closed it. */
export function progressOf(state: ChatState | undefined): Progress {
  if (!state) return { state: 'failed', reason: 'stopped' }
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
  /** Whether the conversation of the chat is noted. */
  linked?: boolean
  /** Missing until the view of the project has started the chat. */
  place?: Place
  /** The tool of the attempt before has not ended yet. */
  waiting?: boolean
  /** The tool was ended with the run. A chat opened again later is not part of it. */
  ended?: boolean
  /** Whether the list of projects was loaded again to find its project. */
  search?: 'running' | 'over'
  /** Has failed, whatever the chat says from now on. */
  ending?: Progress
  /** The last progress that was sent, as JSON. */
  told?: string
  /** The reports that are under way. */
  sending?: Promise<void>
  /** Why the last report did not arrive. */
  trouble?: unknown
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
    private window: {
      onRuns: (runs: Claimed[]) => void
      /** Loads `projects` again. */
      reload: () => Promise<void>
      onError: (error: unknown) => void
      /** A run is over, and `result` says with what. */
      onOver: (run: Claimed, result: Dispatch) => void
    },
  ) {}

  /** Gives a function that ends it. */
  start() {
    let on = true
    let failed = 0
    const round = async () => {
      for (const run of [...this.held.values()]) {
        this.link(run)
        this.report(run)
      }
      for (const [id, { chats, key }] of [...this.places]) {
        if (!this.held.has(id) && !chats.has(key)) this.places.delete(id)
      }
      // The backend interrupts what is claimed but not named in the next claim,
      // so there is never more than one claim at a time.
      if (this.claiming) return
      this.claiming = true
      try {
        while (on) {
          const claimed = await claimDispatch([...this.held.keys()])
          failed = 0
          if (!claimed) break
          this.take(claimed)
        }
      } catch (error) {
        // The next round tries again.
        if (++failed === FAILED_CLAIMS) this.window.onError(error)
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
    if (run?.claimed !== claimed || run.place || run.waiting || run.ending) return
    const place = open()
    run.place = place
    this.places.set(claimed.id, place)
    run.unsubscribe = place.chats.subscribe(() => {
      this.link(run)
      if (JSON.stringify(this.progress(run)) !== run.told) this.report(run)
    })
    this.report(run)
  }

  /** Names the chat of a run that goes on. */
  chatOf = (id: number) => this.held.get(id)?.place?.key

  /** Ends a run for the user. Fails if that could not be reported, which is then tried again. */
  async stop(id: number) {
    const run = this.held.get(id)
    if (!run) return
    run.ending ??= { state: 'failed', reason: 'stopped' }
    // At once, also while an earlier report is under way.
    this.endTool(run)
    await this.report(run)
    if (this.holds(run) && run.trouble !== undefined) throw run.trouble
  }

  /** Notes the conversation of the chat, so that the list can say who began it. */
  private link(run: Run) {
    const { id, project_id, attempts } = run.claimed
    const conversation = run.place?.chats.state(run.place.key)?.conversation
    if (run.linked || !conversation) return
    run.linked = true
    // The next round tries again.
    linkDispatch(project_id, id, attempts, conversation).catch(() => (run.linked = false))
  }

  private take(claimed: Claimed) {
    const old = this.held.get(claimed.id)
    if (old) this.drop(old)
    const run: Run = { claimed }
    this.held.set(claimed.id, run)
    const before = this.places.get(claimed.id)
    if (before) this.waitFor(before, run)
    this.report(run)
    this.tell()
  }

  /** Two attempts must not work on the same task, so the old tool has to end first. */
  private async waitFor(before: Place, run: Run) {
    run.waiting = true
    try {
      await before.chats.end(before.key, LOST)
    } catch (error) {
      run.ending ??= { state: 'failed', reason: errorText(error) }
    }
    run.waiting = false
    this.report(run)
    this.tell()
  }

  /** Nothing while the chat is still to be started. */
  private progress(run: Run): Progress | undefined {
    if (run.ending) return run.ending
    return run.place && progressOf(run.place.chats.state(run.place.key))
  }

  private projectOf = (run: Run) => this.projects?.find(({ id }) => id === run.claimed.project_id)

  /**
   * A project can have been added on the command line. The next round decides,
   * when the window has had time to show the new list.
   */
  private async search(run: Run) {
    run.search = 'running'
    await this.window.reload()
    run.search = 'over'
  }

  private holds = (run: Run) => this.held.get(run.claimed.id) === run

  /** Joins the reports that are under way, which end with the latest state. */
  private report(run: Run): Promise<void> {
    if (run.sending) return run.sending
    if (!this.holds(run)) return Promise.resolve()
    if (!run.place && !run.waiting && !run.ending) this.checkProject(run)
    if (!this.progress(run)) return Promise.resolve()
    return (run.sending = this.send(run))
  }

  /** Without the project and its folder, no view would ever start the chat. */
  private checkProject(run: Run) {
    const project = this.projectOf(run)
    if (project?.exists) return
    if (project || run.search === 'over') run.ending = { state: 'failed', reason: 'no_folder' }
    else if (!run.search) this.search(run)
  }

  /** One after the other, so that an old state never arrives after a new one. */
  private async send(run: Run) {
    const { id, attempts } = run.claimed
    const now = () => JSON.stringify(this.progress(run))
    do {
      const progress = this.progress(run)!
      run.told = JSON.stringify(progress)
      // Another window can start the next attempt as soon as this is reported.
      if (progress.state === 'failed') await this.endTool(run)
      if (!this.holds(run)) break
      try {
        const answer = await reportDispatch(id, attempts, progress)
        run.trouble = undefined
        // A newer attempt can have replaced it in the meantime.
        if (!this.holds(run)) break
        const isNews = now() === run.told
        if (isNews && run.place) {
          const stuck = progress.state === 'rested' && answer?.status === 'waiting'
          run.place.chats.setStuck(run.place.key, stuck)
        }
        if (!answer || !isActive(answer)) {
          this.drop(run, answer?.status === 'finished')
          this.tell()
          if (answer) this.window.onOver(run.claimed, answer)
          if (!answer) this.lose(run)
          // It can have begun to work again by itself. A new message of the
          // user is not part of the run that failed.
          else if (answer.status === 'failed' && now() === run.told) this.endTool(run)
          break
        }
      } catch (error) {
        // The run stays, and the next round tries again.
        run.trouble = error
      }
    } while (this.holds(run) && now() !== run.told)
    run.sending = undefined
  }

  private drop(run: Run, finished = false) {
    run.unsubscribe?.()
    run.place?.chats.leaveRun(run.place.key, finished)
    this.held.delete(run.claimed.id)
  }

  /**
   * Ends the tool of a run that has failed, if it still works or the user has
   * stopped the run. An interrupt might not reach the tool, or not its helpers.
   */
  private async endTool(run: Run) {
    const { place } = run
    const state = place?.chats.state(place.key)
    if (!place || run.ended || (!run.ending && !(state && isWorking(state)))) return
    const reason = run.ending ? STOPPED : (state?.failure ?? STOPPED)
    // The end of the tool changes the chat, but not the result.
    run.ending ??= this.progress(run)
    try {
      await place.chats.end(place.key, reason)
      run.ended = true
    } catch {
      // The chat shows it. The next attempt does not start before this works.
    }
  }

  /** Ends the chat of a run that belongs to somebody else, and says there why. */
  private lose({ place, ended }: Run) {
    if (place && !ended) place.chats.end(place.key, LOST).catch(() => {})
  }

  private tell() {
    // What cannot start has nothing to show.
    const runs = [...this.held.values()].filter((run) => run.place || !run.ending)
    this.window.onRuns(runs.map((run) => run.claimed))
  }
}

/** The runs of this window, and what looks after them. */
export function useDispatches(
  projects: Project[] | undefined,
  reload: () => Promise<void>,
  onError: (error: unknown) => void,
  onOver: (run: Claimed, result: Dispatch) => void,
): [Claimed[], Runner] {
  const [runs, setRuns] = useState<Claimed[]>([])
  const over = useRef(onOver)
  over.current = onOver
  const [runner] = useState(
    () => new Runner({ onRuns: setRuns, reload, onError, onOver: (run, result) => over.current(run, result) }),
  )
  useEffect(() => {
    runner.projects = projects
  }, [runner, projects])
  const known = projects !== undefined
  // The first claim also ends what an earlier page has left behind.
  useEffect(() => (known ? runner.start() : undefined), [runner, known])
  return [runs, runner]
}
