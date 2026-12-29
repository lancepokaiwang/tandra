import { mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, expect, test, vi } from 'vitest'
import { currentOutput, kindOf, volumeFor, withKind } from './output'

const EARS = { id: 'a', name: 'Buds', headphones: true }
const DAC = { id: 'b', name: 'USB', headphones: false }
const settings = { volume: 70, headphoneVolume: 20, outputs: {} }

afterEach(() => vi.useRealTimers())

test('each kind of device has its volume, and an unknown one counts as speakers', () => {
  expect([EARS, DAC, null].map((one) => volumeFor(settings, one))).toEqual([20, 70, 70])
})

test('what the user says about a device counts more, until they take it back', () => {
  const outputs = withKind({}, DAC, 'headphones')
  expect(volumeFor({ ...settings, outputs }, DAC)).toBe(20)
  expect(kindOf(EARS, outputs)).toBe('headphones')
  expect(withKind(outputs, DAC, undefined)).toEqual({})
  // A system that names no device.
  expect(volumeFor({ ...settings, outputs: withKind({}, null, 'headphones') }, null)).toBe(20)
})

test('without an answer, the last device counts', async () => {
  let answer: () => unknown = () => EARS
  mockIPC(() => answer())
  expect(await currentOutput()).toEqual(EARS)
  answer = () => {
    throw new Error('no sound')
  }
  expect(await currentOutput()).toEqual(EARS)
  vi.useFakeTimers()
  answer = () => new Promise(() => {})
  const late = currentOutput()
  await vi.advanceTimersByTimeAsync(500)
  expect(await late).toEqual(EARS)
})
