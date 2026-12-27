import { invoke } from '@tauri-apps/api/core'
import type { Subscription } from './api'

/** Stands for a hidden value. Sent back, it means that the value stays. */
export const MASK = '••••'

export type Server = {
  command: string | null
  args: string[]
  env: Record<string, string>
  url: string | null
  headers: Record<string, string>
}
export type FoundServer = { tool: Subscription; name: string; on: boolean; own: boolean; server: Server }
export type Place = 'claude' | 'codex' | 'shared' | 'antigravity'
export type Skill = {
  place: Place
  id: string
  name: string
  description: string
  on: boolean
  path: string
  link: boolean
  /** Other places whose folder is really the same one. */
  also: Place[]
  key: string | null
  source: { url: string; path: string; commit: string; hash: string } | null
}
export type Extra = { tool: Subscription; name: string; on: boolean; skills: string[]; servers: string[] }
export type Extensions = {
  servers: FoundServer[]
  problems: { tool: Subscription; detail: string }[]
  skills: Skill[]
  extras: Extra[]
}

export type Change =
  | { kind: 'set'; tools: Subscription[]; name: string; server: Server; new: boolean }
  | { kind: 'copy'; from: Subscription; to: Subscription; name: string }
  | { kind: 'turn'; tool: Subscription; name: string; on: boolean }
  | { kind: 'remove'; tool: Subscription; name: string }
  | { kind: 'turn_skill'; tool: Subscription; skill: string; on: boolean }
export type Plan = {
  changes: { path: string; is_new: boolean; preview: string; reformats: boolean }[]
  digest: string
  lost: string[]
}

export type Candidate = {
  path: string
  id: string
  name: string
  description: string
  files: string[]
  text: string
  hash: string
  problem: string | null
}
export type Offer = { url: string | null; found: Candidate[] }

const ask = <T>(request: object) => invoke<T>('extensions', { request })
type One = { place: Place; id: string }

export const readExtensions = () => ask<Extensions>({ do: 'list' })
export const planChange = (change: Change) => ask<Plan>({ do: 'plan', change })
/** Fails if other changes would be needed now than those that were shown. */
export const applyChange = (change: Change, digest: string) => ask<null>({ do: 'apply', change, digest })
export const fetchSkills = (source: string) => ask<Offer>({ do: 'skill_fetch', source })
export const openSkills = (folder: string) => ask<Offer>({ do: 'skill_open', folder })
export const installSkill = (folder: string | null, one: Candidate, places: Place[], replace: boolean) =>
  ask<null>({ do: 'skill_install', folder, path: one.path, id: one.id, hash: one.hash, places, replace })
export const turnSkill = ({ place, id }: One, on: boolean) => ask<null>({ do: 'skill_turn', place, id, on })
export const readSkill = ({ place, id }: One) => ask<{ text: string; hash: string }>({ do: 'skill_read', place, id })
export const writeSkill = ({ place, id }: One, text: string, hash: string) =>
  ask<null>({ do: 'skill_write', place, id, text, hash })
/** Compares it with what was just downloaded for it. */
export const compareSkill = ({ place, id }: One) =>
  ask<{ same: boolean; changed_here: boolean; path: string }>({ do: 'skill_compare', place, id })
export const deleteSkill = ({ place, id }: One) => invoke<void>('skill_delete', { place, id })

/** Lines like `NAME=value` or `Name: value`. Gives nothing if one is wrong. */
export function pairsIn(text: string, between: '=' | ':'): Record<string, string> | undefined {
  const all: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const at = line.indexOf(between)
    if (at < 1) return undefined
    all[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return all
}

export const pairsOut = (all: Record<string, string>, between: '=' | ': ') =>
  Object.entries(all)
    .map(([name, value]) => name + between + value)
    .join('\n')

/** One argument in each line. One that would not fit there is in quotes, as in JSON. */
export const argsOut = (args: string[]) =>
  args.map((arg) => (!arg.trim() || /[\r\n]/.test(arg) || arg.startsWith('"') ? JSON.stringify(arg) : arg)).join('\n')

export const argsIn = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      if (!line.startsWith('"')) return line
      try {
        const arg: unknown = JSON.parse(line)
        return typeof arg === 'string' ? arg : line
      } catch {
        return line
      }
    })
