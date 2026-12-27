let context: AudioContext | undefined

export const VOLUME = 70

/** The frequency, when it starts, and how long it can be heard, both in seconds. */
type Tone = [frequency: number, at: number, length: number]
const TONES: Record<'waiting' | 'done' | 'failed', Tone[]> = {
  // Up, and once more, because somebody waits.
  waiting: [0, 0.62].flatMap((at): Tone[] => [[659, at, 0.3], [880, at + 0.12, 0.3], [1319, at + 0.24, 0.45]]),
  // Like a bell at the door.
  done: [[1047, 0, 0.6], [784, 0.2, 1]],
  failed: [[392, 0, 0.35], [294, 0.22, 0.7]],
}

/** Up when the user is needed, down when something is over. The volume goes from 0 to 100. */
export function chime(kind: keyof typeof TONES, volume: number) {
  if (volume <= 0) return
  try {
    context ??= new AudioContext()
    void context.resume()
    // Tones that ring at the same time must not distort.
    const all = context.createDynamicsCompressor()
    all.connect(context.destination)
    for (const [frequency, at, length] of TONES[kind]) {
      const start = context.currentTime + at
      const tone = context.createOscillator()
      const gain = context.createGain()
      // It has overtones, so small speakers play it louder than a sine.
      tone.type = 'triangle'
      tone.frequency.value = frequency
      // Without a fade, the start and the end would click.
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime((0.6 * volume) / 100, start + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.001, start + length)
      tone.connect(gain).connect(all)
      tone.start(start)
      tone.stop(start + length + 0.03)
    }
  } catch {
    // Without a device for sound there is none.
  }
}
