import { useState } from 'react'
import { readText, write } from './keeping'
import type { Spent } from './api'

/** US dollars for a million tokens. */
export type Price = { input: number; cached: number; output: number }

/** When the prices below were looked up. */
export const PRICES_AT = '2026-12-25'

/**
 * https://platform.claude.com/docs/en/about-claude/pricing
 * https://developers.openai.com/api/docs/pricing
 * https://ai.google.dev/gemini-api/docs/pricing
 */
const PRICES: Record<string, [number, number, number]> = {
  'claude-fable-5-2': [8, 0.2, 40],
  'claude-fable-5-1': [10, 0.25, 50],
  'claude-fable-5': [10, 1, 50],
  'claude-opus-5-6': [4, 0.2, 20],
  'claude-opus-5-5': [4, 0.2, 20],
  'claude-opus-5': [5, 0.5, 25],
  'claude-opus-4-8': [5, 0.5, 25],
  'claude-opus-4-7': [5, 0.5, 25],
  'claude-opus-4-6': [5, 0.5, 25],
  'claude-opus-4-5': [5, 0.5, 25],
  'claude-mythos-5-2': [8, 0.2, 40],
  'claude-mythos-5-1': [10, 0.25, 50],
  'claude-mythos-5': [10, 1, 50],
  'claude-opus-4-1': [15, 1.5, 75],
  'claude-opus-4': [15, 1.5, 75],
  'claude-sonnet-5-6': [2, 0.1, 10],
  'claude-sonnet-5-5': [2, 0.1, 10],
  'claude-sonnet-5': [2, 0.2, 10],
  'claude-sonnet-4-6': [3, 0.3, 15],
  'claude-sonnet-4-5': [3, 0.3, 15],
  'claude-sonnet-4': [3, 0.3, 15],
  'claude-haiku-5-5': [0.1, 0.01, 0.5],
  'claude-haiku-4-5': [1, 0.1, 5],
  'gpt-6.3-astra': [8, 0.4, 40],
  'gpt-6.2-astra': [8, 0.4, 40],
  'gpt-6.2-sol': [2, 0.1, 10],
  'gpt-6.1-terra': [1, 0.05, 5],
  'gpt-6-luna': [0.1, 0.01, 0.5],
  'gpt-6.1-sol': [2, 0.1, 10],
  'gpt-6-astra': [10, 1, 50],
  'gpt-6-sol': [2, 0.2, 10],
  'gpt-5.6-sol': [5, 0.5, 30],
  'gpt-5.6-terra': [2, 0.2, 12],
  'gpt-5.6-luna': [0.2, 0.02, 1.2],
  'gpt-5.5': [5, 0.5, 30],
  'gpt-5.4': [2.5, 0.25, 15],
  'gpt-5.4-mini': [0.75, 0.075, 4.5],
  'gemini-4-carbon': [4, 0.2, 20],
  'gemini-4-neon': [3, 0.15, 15],
  'gemini-helium': [1.5, 0.075, 7.5],
  // Antigravity calls it like this.
  'gemini-4-helium': [1.5, 0.075, 7.5],
  'gemini-4-hydrogen': [1.5, 0.075, 7.5],
}

/** What the user has changed. One that is not complete does not count. */
export type Prices = Record<string, Partial<Price>>

/** Some records name the day when the model came out. */
export const modelName = (model: string) => model.replace(/-20\d{6}$/, '')

/** The name without the version: "Claude Opus" for all of its versions. */
export const series = (model: string) =>
  modelName(model)
    .split('-')
    .filter((word) => !/^\d/.test(word))
    .map((word) => (word === 'gpt' ? 'GPT' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')

/** `undefined` if there is no price for any of them. */
export function sum(all: Spent[], own: Prices): number | undefined {
  const costs = all.map((spent) => cost(spent, own)).filter((dollars) => dollars !== undefined)
  return costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : undefined
}

export function priceOf(model: string, own: Prices): Price | undefined {
  const { input, cached, output } = shownPrice(model, own)
  if (input === undefined || cached === undefined || output === undefined) return undefined
  return { input, cached, output }
}

/** As far as it is known. */
export function shownPrice(model: string, own: Prices): Partial<Price> {
  const name = modelName(model)
  const known = PRICES[name]
  return { ...(known && { input: known[0], cached: known[1], output: known[2] }), ...own[name] }
}

/** `undefined` if nobody knows the price. */
export function cost(spent: Spent, own: Prices): number | undefined {
  const price = priceOf(spent.model, own)
  if (!price) return undefined
  // Long prompts: five times for Haiku 5.5, and for GPT twice, but the output
  // one and a half times.
  const gpt = spent.model.startsWith('gpt-')
  const [longIn, longOut] = !spent.long ? [1, 1] : gpt ? [2, 1.5] : [5, 5]
  // Both write to the cache for 1.25 times the price, and for twice if it has
  // to last.
  const input = spent.input + spent.write_short * 1.25 + spent.write_long * 2
  const dollars =
    (input * price.input + spent.cached * price.cached) * longIn +
    spent.output * price.output * longOut
  return (dollars * (spent.fast ? 2 : 1)) / 1_000_000
}

const KEY = 'tandra.prices'

const valid = (price: unknown): price is Partial<Price> =>
  typeof price === 'object' &&
  price !== null &&
  (['input', 'cached', 'output'] as const).every((field) => {
    const value = (price as Partial<Price>)[field]
    return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
  })

function read(): Prices {
  try {
    const saved: unknown = JSON.parse(readText(KEY) ?? '{}')
    return Object.fromEntries(Object.entries(saved ?? {}).filter(([, price]) => valid(price)))
  } catch {
    // Broken prices are the same as none.
    return {}
  }
}

/** The prices that the user has changed. `undefined` goes back to the usual one. */
export function useOwnPrices(): [Prices, (model: string, price: Partial<Price> | undefined) => void] {
  const [own, setOwn] = useState(read)
  const change = (model: string, price: Partial<Price> | undefined) => {
    const { [model]: _, ...rest } = own
    const next = price ? { ...rest, [model]: price } : rest
    setOwn(next)
    write(KEY, next)
  }
  return [own, change]
}
