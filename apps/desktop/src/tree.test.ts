import { expect, test } from 'vitest'
import type { Agent, Conversation, DispatchLink, Subscription } from './api'
import { buildTree, type Node } from './tree'

const talk = (id: string, at: number, tool: Subscription = 'claude'): Conversation => ({
  tool, id, title: id, at, origin: 'unknown', resumable: true,
})
const link = (conversation: string, parent: string | null, more: Partial<DispatchLink> = {}): DispatchLink => ({
  dispatch_id: 1, task_id: 21, title: 'Login API', kind: 'work', agent: 'codex', conversation, status: 'todo',
  parent: parent === null ? null : { agent: 'claude-code' as Agent, conversation: parent },
  ...more,
})
/** Names with what is below them, for example "a(b c)". */
const draw = (nodes: Node[]): string =>
  nodes
    .map((node) => {
      const name = node.type === 'task' ? `#${node.id}` : node.conversation.id
      return node.children.length > 0 ? `${name}(${draw(node.children)})` : name
    })
    .join(' ')

test('without dispatches the newest comes first, as before', () => {
  expect(draw(buildTree([talk('old', 1), talk('new', 3), talk('mid', 2)], []))).toBe('new mid old')
})

test('work and its review are below the one that dispatched it, whatever their tools', () => {
  const all = [talk('boss', 1), talk('worker', 2, 'codex'), talk('reviewer', 3), talk('other', 2)]
  const links = [link('worker', 'boss'), link('reviewer', 'boss', { kind: 'review', agent: 'claude-code' })]
  const tree = buildTree(all, links)
  expect(draw(tree)).toBe('boss(reviewer worker) other')
  // A group is as new as the newest in it.
  expect(tree[0]!.at).toBe(3)
  expect(tree[0]!.children[1]).toMatchObject({ link: { task_id: 21, kind: 'work' } })
})

test('the same id with another tool is another conversation', () => {
  const all = [talk('boss', 2), talk('boss', 1, 'codex'), talk('worker', 3, 'codex')]
  const tree = buildTree(all, [link('worker', 'boss')])
  expect(tree.map((node) => [node.type === 'conversation' && node.conversation.tool, node.children.length])).toEqual([['claude', 1], ['codex', 0]])
})

test('dispatched work can dispatch more', () => {
  const all = [talk('a', 1), talk('b', 2, 'codex'), talk('c', 3, 'antigravity')]
  const links = [link('b', 'a'), link('c', 'b', { agent: 'antigravity', parent: { agent: 'codex', conversation: 'b' } })]
  expect(draw(buildTree(all, links))).toBe('a(b(c))')
})

test('work whose dispatcher is not known or not listed is below its task', () => {
  const all = [talk('one', 1, 'codex'), talk('two', 2, 'codex'), talk('three', 3, 'codex')]
  const links = [link('one', null), link('two', 'deleted'), link('three', null, { task_id: 22, title: 'Tables' })]
  const tree = buildTree(all, links)
  expect(draw(tree)).toBe('#22(three) #21(two one)')
  expect(tree[1]).toMatchObject({ type: 'task', title: 'Login API', at: 2 })
})

test('each conversation is there once, even if the links go round or repeat', () => {
  const codex = (conversation: string) => ({ agent: 'codex' as Agent, conversation })
  const all = ['a', 'b', 'below', 'self'].map((id, i) => talk(id, i, 'codex'))
  const links = [
    link('a', null, { parent: codex('b') }),
    link('b', null, { parent: codex('a') }),
    link('b', null, { parent: codex('a') }),
    link('below', null, { parent: codex('a') }),
    link('self', null, { parent: codex('self') }),
  ]
  const names = draw(buildTree(all, links)).match(/[a-z]+/g)!.sort()
  expect(names).toEqual(['a', 'b', 'below', 'self'])
})

test('conversations from before there were links are grouped by their first words', () => {
  const old = (id: string, at: number, title: string) => ({ ...talk(id, at), title })
  const all = [
    old('a', 1, 'Take over task #13 "Say \\"hi\\" to all" of this project.'),
    old('b', 3, 'Review the finished work on task #13 "Say'),
    old('c', 2, 'Take over task #14 "x" of this project.'),
    old('d', 4, 'Please take over task #13 "x"'),
  ]
  const tree = buildTree(all, [])
  expect(draw(tree)).toBe('d #13(b a) #14(c)')
  expect(tree[1]!.children[1]).toMatchObject({ link: { title: 'Say "hi" to all', kind: 'work' } })
  expect(tree[1]!.children[0]).toMatchObject({ link: { kind: 'review' } })
})

test('a link that was written down counts more than the first words', () => {
  const worker = { ...talk('worker', 2, 'codex'), title: 'Take over task #21 "Login API" of this project.' }
  expect(draw(buildTree([talk('boss', 1), worker], [link('worker', 'boss')]))).toBe('boss(worker)')
})
