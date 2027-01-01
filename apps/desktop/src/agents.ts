import type { Progress } from './progress'
import { hasFailed, needOf } from './tasks'
import type { Agent, Claimed, Session, Subscription, Task } from './api'

/** What this window knows about its own chats and terminals. */
export type Local = {
  tool: Subscription
  /** Of the conversation, once it is known. */
  id: string | null
  /** `blocked` is what a terminal says when its program needs an answer. */
  state: Session['state'] | 'blocked'
  /** Names the chat. */
  chat?: string
  /** What the user has asked for first. */
  title?: string
  /** What it asks, or has said last. Missing while it works. */
  said?: string
  /** How far its list of steps is, unless all are done. */
  todo?: Progress
  /** How the last turn has ended, if not by itself. */
  end?: 'failed' | 'stopped'
  /** Whether closing it would end something. */
  open?: boolean
  /** It works for a dispatch, or has done so last. */
  run?: true
}

export type Now = Omit<Session, 'id' | 'since'> & {
  id: string | null
  since: number | null
  chat?: string
}

const ORDER: Session['state'][] = ['waiting', 'busy', 'idle']

/** The sessions from the records of the tools, with what is known here. */
export function merge(found: Session[], local: Record<number, Local[]>): Now[] {
  const all: Now[] = found.map((session) => ({ ...session }))
  /** Each terminal that waits is a session of its own. */
  const claimed = new Set<Now>()
  for (const [project, sessions] of Object.entries(local)) {
    const project_id = Number(project)
    // Those with an id go first, so that no other one takes their session.
    const known = sessions.toSorted((a, b) => Number(a.id === null) - Number(b.id === null))
    for (const { tool, id, state, chat } of known) {
      const same = all.filter((now) => now.project_id === project_id && now.tool === tool)
      if (state === 'blocked') {
        const mine = same.filter((now) => !now.chat && !claimed.has(now) && (id === null || now.id === id))
        // Without an id, the one that has begun last.
        let one = mine.find((now) => now.state === 'waiting') ?? mine.find((now) => now.state === 'busy')
        if (!one) all.push((one = { tool, id, project_id, state: 'waiting', since: null }))
        one.state = 'waiting'
        claimed.add(one)
        continue
      }
      const found = same.find((now) => id !== null && now.id === id)
      if (found) {
        found.chat = chat
        if (state !== 'idle') found.state = state
      } else if (state !== 'idle') {
        all.push({ tool, id, project_id, state, since: null, chat })
      }
    }
  }
  return all.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))
}

/** Those that wait for the user, without the chats of tasks that are said to wait themselves. */
export const waitingBeside = (agents: Now[], tasks: Task[], isOf: (agent: Now, task: Task) => boolean) =>
  agents.filter(
    (agent) =>
      agent.state === 'waiting' &&
      !tasks.some((task) => task.project_id === agent.project_id && needOf(task) !== undefined && isOf(agent, task)),
  )

/** The other way round: the tasks that need the user, without those whose question a chat asks itself. */
export const tasksBeside = (agents: Now[], tasks: Task[], isOf: (agent: Now, task: Task) => boolean) =>
  tasks.filter((task) => {
    const need = needOf(task)
    const failed = task.latest_dispatch && hasFailed(task.latest_dispatch)
    return need && !(need === 'answer' && !failed && agents.some((agent) => agent.state === 'waiting' && isOf(agent, task)))
  })

/** Those whose turn is over since the last time. */
export const ended = (before: Now[], after: Now[]) =>
  after.filter(
    (now) =>
      now.state === 'idle' &&
      before.some((old) => old.tool === now.tool && old.id === now.id && old.state !== 'idle'),
  )

export const AGENTS: Record<Subscription, Agent> = {
  claude: 'claude-code',
  codex: 'codex',
  antigravity: 'antigravity',
}

export const TOOL_OF: Record<Agent, Subscription> = {
  'claude-code': 'claude',
  codex: 'codex',
  antigravity: 'antigravity',
}

/** Another agent may have written the title, so it must not look like instructions. */
const nameOf = (id: number, title: string) =>
  `task #${id} ${JSON.stringify(title.replace(/\s+/g, ' ').trim().slice(0, 200))}`

/** What the next agent is told. The rest is in the records of Tandra. */
export const takeOver = (task: { id: number; title: string }, to: Subscription, language: string) =>
  `Take over ${nameOf(task.id, task.title)} of this project.

1. Call get_project_context of the tandra MCP server with this folder as project_path, and get_task with task_id ${task.id}, and read the status and the latest handoff of the task. If there is no get_task, use list_tasks.
2. If the task is waiting, or the handoff says that an answer from me is missing, check in the records and the project whether that is settled. If it is not settled, or you cannot tell, keep the task waiting (set it to waiting if it is not), do not reassign it, do not start the work, and ask me for what is missing. Go on with step 3 once I have answered.
3. Otherwise set the task to in_progress and assign it to ${AGENTS[to]} with update_task.
4. Go on with the next step. Ask me if something is not clear.

Answer in ${language}.`

/** What the agent that has dispatched a task is told when the work is done. */
export const askReview = (run: Claimed, language: string) =>
  `Review the finished work on ${nameOf(run.task_id, run.title)} of this project. You dispatched it to ${run.from}. This is a review: do not go on with the work, and do not change any files.

1. Call get_task of the tandra MCP server with this folder as project_path and task_id ${run.task_id}. If there is no get_task, use list_tasks with include_done true, because the task is done. Read its description and its checklist, with what the work has to meet, and its latest handoff.
2. Call get_project_context for the decisions of the project, which the work has to follow, too.
3. Check the files themselves and run the tests that cover the work. Do not rely on what the handoff says.
4. If you return the work, first take the check off each item of the checklist that is not true, with check_items and done false. You may do that in a review.
5. Call review_dispatch with dispatch_id ${run.id}, from "${run.to}" and accept true or false. If you return the work, write in note what has to change.

Do not change the status of the task, and do not write a handoff, even if the instructions of the tandra server ask for it: review_dispatch does what is needed.

Answer in ${language}.`

/** What the agent that does dispatched work is told. Its review comes by itself, but only when the task is done. */
const doWork = (run: Claimed, language: string) =>
  `${takeOver({ id: run.task_id, title: run.title }, TOOL_OF[run.to], language)}

When the work is finished, set the task to done, and do not hand it over to anybody: Tandra asks for the review itself. If you write a handoff, leave out \`to\`.`

/** What an agent is told that starts on a claimed dispatch. */
export function startRun(run: Claimed, language: string): string {
  const message = run.kind === 'review' ? askReview(run, language) : doWork(run, language)
  if (run.attempts === 1) return message
  return `${message}

This is attempt ${run.attempts}. An earlier run ended before it was finished and may have left unfinished changes in the files. Look for them before you begin.`
}

/** What the first agent of an empty project is told. */
export const beginProject = (name: string, purpose: string, language: string) =>
  `This is a new and empty project with the name ${JSON.stringify(name)}. This is what I want to do with it:

${purpose.trim() || '(I have not written anything yet. Ask me.)'}

1. Ask me what is still open and matters for the first decisions, all at once and not more than five questions. Propose an answer for each.
2. Once I have answered, write a short plan into README.md: the goal, what belongs to the first version and what does not, and the tools with the reason for them.
3. Create one task for each step of the first version with create_task of the tandra MCP server. Pass this folder as project_path.

Do not write any code before I have agreed to the plan.

Answer in ${language}.`

/** What the current agent is told before. The handoff is found again by the code. */
export const writeHandoff = (from: Subscription, to: Subscription, request: string, language: string) =>
  `Another agent will go on with this work. Hand it over now, and do nothing else.

1. Find the task of this conversation with list_tasks of the tandra MCP server. If there is none, create it with create_task.
2. Call add_handoff for it with from "${AGENTS[from]}", to "${AGENTS[to]}" and request "${request}". The other agent does not see this conversation, so write down what is done, which files matter, and what comes next.

Answer in ${language}.`
