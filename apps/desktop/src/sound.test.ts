import { expect, test } from 'vitest'
import { texts } from './i18n'
import { DEFAULT_SOUNDS, lengthOf, SOUND_KINDS, soundsOf } from './sound'

test('each moment has 20 sounds, and starts with the first', () => {
  expect(SOUND_KINDS).toEqual(['waiting', 'done', 'failed'])
  for (const kind of SOUND_KINDS) {
    expect(soundsOf(kind)).toHaveLength(20)
    expect(soundsOf(kind)[0]).toBe(DEFAULT_SOUNDS[kind])
  }
})

test('no two sounds share an id or a name, and none is long', () => {
  const ids = SOUND_KINDS.flatMap(soundsOf)
  expect(new Set(ids).size).toBe(60)
  for (const { soundNames } of Object.values(texts)) expect(new Set(ids.map((id) => soundNames[id])).size).toBe(60)
  for (const id of ids) expect(lengthOf(id), id).toBeLessThanOrEqual(3)
})
