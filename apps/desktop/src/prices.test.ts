import { expect, test } from 'vitest'
import type { Spent } from './api'
import { cost, series } from './prices'

const M = 1_000_000
const spent = (model: string, more: Partial<Spent>): Spent => ({
  tool: 'claude',
  project_id: 1,
  month: '2026-12',
  model,
  long: false,
  fast: false,
  input: 0,
  cached: 0,
  write_short: 0,
  write_long: 0,
  output: 0,
  ...more,
})

test('every kind of token has its own price', () => {
  const all = { input: M, cached: M, write_short: M, write_long: M, output: M }
  // 4 + 0.2 + 5 + 8 + 20, as in the list of Anthropic.
  expect(cost(spent('claude-opus-5-6', all), {})).toBeCloseTo(37.2)
  expect(cost(spent('claude-opus-5-5', { output: M, fast: true }), {})).toBeCloseTo(40)
  expect(cost(spent('claude-haiku-4-5-20251001', { output: M }), {})).toBeCloseTo(5)
})

test('long prompts cost more', () => {
  const all = { input: M, cached: M, output: M, long: true }
  expect(cost(spent('claude-haiku-5-5', all), {})).toBeCloseTo(0.5 + 0.05 + 2.5)
  expect(cost(spent('gemini-4-neon', { ...all, long: false }), {})).toBeCloseTo(3 + 0.15 + 15)
  expect(cost(spent('gpt-6.3-astra', all), {})).toBeCloseTo(16 + 0.8 + 60)
})

test('an unknown model has no price until the user gives one', () => {
  const some = spent('codex-auto-review', { input: M })
  expect(cost(some, {})).toBeUndefined()
  expect(cost(some, { 'codex-auto-review': { input: 3, cached: 0, output: 0 } })).toBeCloseTo(3)
})

test('models of all versions belong to one series', () => {
  expect(['claude-opus-5-6', 'claude-opus-5', 'claude-3-opus-20240229'].map(series)).toEqual(
    Array(3).fill('Claude Opus'),
  )
  expect(['gpt-6.3-astra', 'gemini-4-neon', 'gemini-helium', 'gpt-7'].map(series)).toEqual([
    'GPT Astra',
    'Gemini Neon',
    'Gemini Helium',
    'GPT',
  ])
})
