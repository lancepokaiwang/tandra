import type { Now } from '../agents'
import { listConversations, type Project } from '../api'
import { useLoaded } from '../hooks'
import { timeAgo, useTexts } from '../i18n'
import { nameIn, useSettings } from '../settings'
import { Icon } from './Icon'

/** Titles change rarely, and three tools are asked for them. */
const TITLES_EVERY = 6

export function AgentState({ state }: { state: Now['state'] }) {
  const t = useTexts()
  return <span className={`agent-state ${state}`}>{t.agentStates[state]}</span>
}

/** What all agents do, also those outside of this window. */
export function AgentsPanel(props: {
  agents: Now[]
  projects: Project[]
  refresh: number
  onOpen: (agent: Now) => void
}) {
  const t = useTexts()
  const { names } = useSettings()
  const ids = [...new Set(props.agents.filter((a) => a.id).map((a) => a.project_id))]
    .filter((id) => props.projects.some((p) => p.id === id && p.exists))
    .sort((a, b) => a - b)
  const { value } = useLoaded(ids.join(), Math.floor(props.refresh / TITLES_EVERY), async () => {
    // One folder that cannot be read does not hide the titles of the others.
    const lists = await Promise.all(ids.map((id) => listConversations(id).catch(() => [])))
    return lists.flat().flatMap((tool) => tool.conversations)
  })
  return (
    <section className="agents-now" aria-label={t.agentsNow}>
      <h3>{t.agentsNow}</h3>
      {props.agents.length === 0 && <p className="empty">{t.noAgents}</p>}
      <ul>
        {props.agents.map((agent, i) => (
          <li key={`${agent.tool} ${agent.id ?? agent.chat ?? i}`}>
            <Row
              agent={agent}
              project={props.projects.find((p) => p.id === agent.project_id)}
              title={
                (agent.id && nameIn(names, { tool: agent.tool, id: agent.id })) ||
                value?.find((c) => c.tool === agent.tool && c.id === agent.id)?.title
              }
              onOpen={props.onOpen}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

function Row(props: {
  agent: Now
  project: Project | undefined
  title: string | null | undefined
  onOpen: (agent: Now) => void
}) {
  const t = useTexts()
  const { agent, project } = props
  return (
    <button className={agent.state} disabled={!project?.exists} onClick={() => props.onOpen(agent)}>
      <AgentState state={agent.state} />
      <span className={`by ${agent.tool}`} role="img" aria-label={t.programs[agent.tool]}>
        <Icon name={agent.tool} size={13} />
      </span>
      <strong title={props.title ?? undefined}>{props.title ?? t.programs[agent.tool]}</strong>
      <span className="project">{project?.name}</span>
      {agent.since !== null && <time>{timeAgo(agent.since, t)}</time>}
    </button>
  )
}
