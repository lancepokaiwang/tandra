import type { Agent, Session, Subscription } from './api'

/** What this window knows about its own chats and terminals. */
export type Local = {
  tool: Subscription
  /** Of the conversation, once it is known. */
  id: string | null
  /** `blocked` is what a terminal says when its program needs an answer. */
  state: Session['state'] | 'blocked'
  /** Names the chat. */
  chat?: string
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

/**
 * What the next agent is told. The rest is in the records of Tandra. Another
 * agent may have written the title, so it must not look like instructions.
 */
export const takeOver = (task: { id: number; title: string }, to: Subscription, language: string) =>
  `Take over task #${task.id} ${JSON.stringify(task.title.replace(/\s+/g, ' ').trim().slice(0, 200))} of this project.

1. Call get_project_context of the tandra MCP server with this folder as project_path, and read the status and the latest handoff of the task.
2. If the task is waiting, or the handoff says that an answer from me is missing, check in the records and the project whether that is settled. If it is not settled, or you cannot tell, keep the task waiting (set it to waiting if it is not), do not reassign it, do not start the work, and ask me for what is missing. Go on with step 3 once I have answered.
3. Otherwise set the task to in_progress and assign it to ${AGENTS[to]} with update_task.
4. Go on with the next step. Ask me if something is not clear.

Answer in ${language}.`

/** What the current agent is told before. The handoff is found again by the code. */
export const writeHandoff = (from: Subscription, to: Subscription, request: string, language: string) =>
  `Another agent will go on with this work. Hand it over now, and do nothing else.

1. Find the task of this conversation with list_tasks of the tandra MCP server. If there is none, create it with create_task.
2. Call add_handoff for it with from "${AGENTS[from]}", to "${AGENTS[to]}" and request "${request}". The other agent does not see this conversation, so write down what is done, which files matter, and what comes next.

Answer in ${language}.`
