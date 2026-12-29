import { type AudioOutput, audioOutput } from './api'
import type { Settings } from './settings'

export type OutputKind = 'speakers' | 'headphones'
export const OUTPUT_KINDS: OutputKind[] = ['speakers', 'headphones']

/** What a device is called in the settings that nobody can name. */
export const UNKNOWN = ''
/** So long can a sound wait for the answer. */
const PATIENCE_MS = 500

const idOf = (output: AudioOutput | null) => output?.id ?? UNKNOWN
const guess = (output: AudioOutput | null): OutputKind => (output?.headphones ? 'headphones' : 'speakers')

export const chosenFor = (output: AudioOutput | null, outputs: Settings['outputs']): OutputKind | undefined =>
  outputs[idOf(output)]
/** What the user has said counts more than what the device says of itself. */
export const kindOf = (output: AudioOutput | null, outputs: Settings['outputs']): OutputKind =>
  chosenFor(output, outputs) ?? guess(output)

const MOST = 100
/** Without a kind, the device decides again. Only the newest devices stay. */
export function withKind(outputs: Settings['outputs'], output: AudioOutput | null, kind: OutputKind | undefined): Settings['outputs'] {
  const others = Object.entries(outputs).filter(([id]) => id !== idOf(output))
  return Object.fromEntries((kind ? [...others, [idOf(output), kind] as const] : others).slice(-MOST))
}

export const volumeFor = (settings: Pick<Settings, 'volume' | 'headphoneVolume' | 'outputs'>, output: AudioOutput | null) =>
  kindOf(output, settings.outputs) === 'headphones' ? settings.headphoneVolume : settings.volume

let last: AudioOutput | null = null

/** Where sounds come out now. Never fails: without an answer in time, it is the one of the last time. */
export async function currentOutput(): Promise<AudioOutput | null> {
  const asked = audioOutput().then(
    (output) => (last = output),
    () => last,
  )
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<AudioOutput | null>((done) => (timer = setTimeout(() => done(last), PATIENCE_MS)))
  return Promise.race([asked, late]).finally(() => clearTimeout(timer))
}
