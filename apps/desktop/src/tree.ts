import { AGENTS, TOOL_OF } from './agents'
import type { Conversation, DispatchLink } from './api'

/** Where a conversation stands in the list. */
export type Node = {
  key: string
  /** When it or something below it was used last. */
  at: number
  children: Node[]
} & (
  | { type: 'conversation'; conversation: Conversation; link: DispatchLink | null }
  /** Stands for a dispatcher that is not known. */
  | { type: 'task'; id: number; title: string }
)

/** The newest first, also below each node. Sets how new a node is by what is below it. */
function sort(nodes: Node[]): Node[] {
  for (const node of nodes) {
    sort(node.children)
    node.at = Math.max(node.at, node.children[0]?.at ?? node.at)
  }
  return nodes.sort((a, b) => b.at - a.at)
}

/** How the messages of Tandra to an agent begin. See `takeOver`, `startRun` in agents.ts. */
const BEGINNING = /^(Take over|Review the finished work on) task #(\d+) "((?:[^"\\]|\\.)*)/

/**
 * What a conversation was started for, by its first words. Those of earlier
 * versions have no link, and nobody knows any more who has dispatched them.
 */
export function guessLink({ tool, id, title }: Conversation): DispatchLink | null {
  const [, start, task, name] = BEGINNING.exec(title ?? '') ?? []
  if (!start) return null
  return {
    dispatch_id: 0,
    task_id: Number(task),
    title: name!.replace(/\\(.)/g, '$1'),
    kind: start === 'Take over' ? 'work' : 'review',
    agent: AGENTS[tool],
    conversation: id,
    parent: null,
    status: null,
  }
}

/** Puts dispatched conversations below the one that dispatched them. Each is there once. */
export function buildTree(conversations: Conversation[], links: DispatchLink[]): Node[] {
  const linkOf = new Map(links.map((link) => [`${TOOL_OF[link.agent]} ${link.conversation}`, link]))
  const nodes = new Map<string, Node & { type: 'conversation' }>()
  for (const conversation of conversations) {
    const key = `${conversation.tool} ${conversation.id}`
    nodes.set(key, { type: 'conversation', key, at: conversation.at, children: [], conversation, link: linkOf.get(key) ?? guessLink(conversation) })
  }
  const parentOf = (key: string) => {
    const parent = linkOf.get(key)?.parent
    return parent ? nodes.get(`${TOOL_OF[parent.agent]} ${parent.conversation}`) : undefined
  }
  /** Links that go round lead nowhere. */
  const isAboveItself = (key: string) => {
    const seen = new Set<string>()
    let above = parentOf(key)
    while (above && above.key !== key && !seen.has(above.key)) {
      seen.add(above.key)
      above = parentOf(above.key)
    }
    return above?.key === key
  }
  const roots: Node[] = []
  const tasks = new Map<number, Node>()
  for (const node of nodes.values()) {
    const { key, link } = node
    if (!link) {
      roots.push(node)
      continue
    }
    let parent: Node | undefined = isAboveItself(key) ? undefined : parentOf(key)
    parent ??= tasks.get(link.task_id)
    if (!parent) {
      parent = { type: 'task', key: `task ${link.task_id}`, at: 0, children: [], id: link.task_id, title: link.title }
      tasks.set(link.task_id, parent)
      roots.push(parent)
    }
    parent.children.push(node)
  }
  return sort(roots)
}
