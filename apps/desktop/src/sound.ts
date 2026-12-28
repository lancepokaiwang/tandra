let own: AudioContext | undefined
/** The sound that can still be heard. */
let last: AudioNode | undefined

export const VOLUME = 70

/** The frequency, when it starts, and how long it can be heard, both in seconds. */
type Tone = [frequency: number, at: number, length: number]

type Voice = {
  wave: OscillatorType
  /** What sounds together: the multiple of the frequency, its loudness, and its part of the length. */
  parts: [multiple: number, loudness: number, length: number][]
  /** How long it takes to get loud, in seconds. */
  attack?: number
  /** The multiple of the frequency at which it ends. */
  glide?: number
}
const VOICES = {
  // It has overtones, so small speakers play it louder than a sine.
  soft: { wave: 'triangle', parts: [[1, 0.6, 1]] },
  bell: { wave: 'sine', parts: [[1, 0.5, 1], [2.76, 0.22, 0.6], [5.4, 0.1, 0.3]] },
  glass: { wave: 'sine', parts: [[1, 0.45, 1], [2, 0.12, 0.5], [4.2, 0.12, 0.25]] },
  wood: { wave: 'sine', parts: [[1, 0.7, 1], [3.9, 0.25, 0.3]] },
  flute: { wave: 'sine', parts: [[1, 0.5, 1], [2, 0.14, 0.9], [3, 0.06, 0.8]], attack: 0.05 },
  chip: { wave: 'square', parts: [[1, 0.4, 1]] },
  brass: { wave: 'sawtooth', parts: [[1, 0.5, 1]], attack: 0.03 },
  drop: { wave: 'sine', parts: [[1, 0.65, 1]], glide: 1.9 },
  fall: { wave: 'triangle', parts: [[1, 0.6, 1]], glide: 0.45 },
} satisfies Record<string, Voice>

type Sound = { voice: keyof typeof VOICES; tones: Tone[] }

/** One tone after the other. */
const row = (gap: number, length: number, ...all: number[]): Tone[] => all.map((f, i) => [f, i * gap, length])
/** All at once. */
const chord = (at: number, length: number, ...all: number[]): Tone[] => all.map((f) => [f, at, length])
/** The same again, later. */
const again = (after: number, tones: Tone[]): Tone[] => [...tones, ...tones.map(([f, at, length]): Tone => [f, at + after, length])]

/** What there is to choose from. The first one of each is the one to start with. */
export const SOUNDS = {
  // Mostly up, or twice, because somebody waits.
  waiting: {
    rising: { voice: 'soft', tones: again(0.62, [[659, 0, 0.3], [880, 0.12, 0.3], [1319, 0.24, 0.45]]) },
    doubleBell: { voice: 'bell', tones: again(0.5, row(0.18, 0.7, 784, 988)) },
    knock: { voice: 'wood', tones: again(0.7, row(0.15, 0.16, 330, 330, 392)) },
    twinkle: { voice: 'glass', tones: row(0.11, 0.6, 1047, 1319, 1568, 2093) },
    cuckoo: { voice: 'flute', tones: again(0.75, [[784, 0, 0.28], [622, 0.28, 0.4]]) },
    twoDrops: { voice: 'drop', tones: again(0.5, row(0.16, 0.16, 520, 700)) },
    marimbaUp: { voice: 'wood', tones: row(0.13, 0.4, 523, 659, 784, 1047, 1319) },
    arcade: { voice: 'chip', tones: again(0.5, row(0.08, 0.12, 523, 659, 784, 1047)) },
    radar: { voice: 'flute', tones: again(0.8, [[1175, 0, 0.7]]) },
    question: { voice: 'flute', tones: [[440, 0, 0.22], [494, 0.2, 0.22], [698, 0.4, 0.6]] },
    brightChords: { voice: 'soft', tones: [...chord(0, 0.5, 523, 659, 784), ...chord(0.35, 0.9, 698, 880, 1047)] },
    bicycle: { voice: 'bell', tones: again(0.55, row(0.07, 0.35, 2093, 2349, 2093, 2349)) },
    telephone: { voice: 'chip', tones: again(0.7, row(0.05, 0.07, 880, 1109, 880, 1109, 880, 1109, 880, 1109)) },
    harpUp: { voice: 'soft', tones: row(0.07, 0.6, 523, 587, 659, 784, 880, 1047, 1175, 1319) },
    whistle: { voice: 'drop', tones: again(0.55, [[900, 0, 0.4]]) },
    crystal: { voice: 'glass', tones: [[1568, 0, 0.4], [1568, 0.18, 0.4], [2093, 0.36, 1]] },
    alarmClock: { voice: 'chip', tones: again(0.65, row(0.12, 0.11, 1760, 1760, 1760, 1760)) },
    bugle: { voice: 'brass', tones: [[392, 0, 0.18], [523, 0.16, 0.18], [659, 0.32, 0.18], [784, 0.48, 0.6]] },
    templeBell: { voice: 'bell', tones: again(0.9, [[330, 0, 1.6]]) },
    morse: { voice: 'chip', tones: [[988, 0, 0.09], [988, 0.15, 0.09], [988, 0.3, 0.26], [988, 0.65, 0.09], [988, 0.8, 0.26]] },
  },
  // Short, and it comes to rest.
  done: {
    // Like a bell at the door.
    doorbell: { voice: 'soft', tones: [[1047, 0, 0.6], [784, 0.2, 1]] },
    ding: { voice: 'bell', tones: [[1319, 0, 1.3]] },
    windChimes: { voice: 'glass', tones: row(0.13, 0.9, 2349, 1760, 2093, 1568, 1319) },
    marimbaHome: { voice: 'wood', tones: [[784, 0, 0.35], [659, 0.13, 0.35], [587, 0.26, 0.35], [523, 0.42, 0.7]] },
    waterDrop: { voice: 'drop', tones: [[560, 0, 0.3]] },
    warmChord: { voice: 'flute', tones: chord(0, 1.3, 392, 494, 587) },
    levelUp: { voice: 'chip', tones: [[523, 0, 0.09], [659, 0.08, 0.09], [784, 0.16, 0.09], [1047, 0.24, 0.35]] },
    thumbPiano: { voice: 'wood', tones: [[659, 0, 0.6], [988, 0.12, 0.6], [784, 0.3, 0.9]] },
    harpDown: { voice: 'soft', tones: row(0.07, 0.6, 1319, 1175, 1047, 880, 784, 659, 523) },
    bubbles: { voice: 'drop', tones: [[420, 0, 0.12], [560, 0.1, 0.12], [760, 0.19, 0.14]] },
    glassTap: { voice: 'glass', tones: [[1760, 0, 0.6]] },
    fanfare: { voice: 'brass', tones: [[523, 0, 0.12], [523, 0.13, 0.12], ...chord(0.27, 0.7, 523, 659, 784)] },
    counterBell: { voice: 'bell', tones: [[2093, 0, 0.9]] },
    vibraphone: { voice: 'glass', tones: [[698, 0, 1], [880, 0.14, 1], [1047, 0.28, 1.2]] },
    coin: { voice: 'chip', tones: [[988, 0, 0.09], [1319, 0.08, 0.5]] },
    sunrise: { voice: 'flute', tones: [[392, 0, 1.5], [523, 0.2, 1.3], [659, 0.4, 1.2], [784, 0.6, 1.2]] },
    musicBox: { voice: 'glass', tones: [[1319, 0, 0.5], [1047, 0.16, 0.5], [1175, 0.32, 0.5], [784, 0.48, 0.5], [1047, 0.7, 1]] },
    woodBlock: { voice: 'wood', tones: [[880, 0, 0.12], [587, 0.13, 0.16]] },
    cadence: { voice: 'soft', tones: [...chord(0, 0.6, 349, 440, 523), ...chord(0.4, 1.1, 330, 392, 523)] },
    churchBell: { voice: 'bell', tones: [[523, 0, 2.2]] },
  },
  // Down, low or rough.
  failed: {
    lowFall: { voice: 'soft', tones: [[392, 0, 0.35], [294, 0.22, 0.7]] },
    buzzer: { voice: 'brass', tones: again(0.28, [[147, 0, 0.22]]) },
    thud: { voice: 'fall', tones: [[180, 0, 0.45], [120, 0.03, 0.45]] },
    gameOver: { voice: 'chip', tones: [[523, 0, 0.14], [392, 0.15, 0.14], [330, 0.3, 0.14], [262, 0.45, 0.5]] },
    minorChord: { voice: 'flute', tones: chord(0, 1.2, 330, 392, 494) },
    sadHorn: { voice: 'brass', tones: [[311, 0, 0.28], [294, 0.3, 0.28], [277, 0.6, 0.28], [262, 0.9, 0.8]] },
    deepBell: { voice: 'bell', tones: [[196, 0, 2]] },
    marimbaDown: { voice: 'wood', tones: row(0.14, 0.4, 523, 440, 349, 294) },
    powerDown: { voice: 'fall', tones: [[520, 0, 0.9]] },
    twoLow: { voice: 'soft', tones: again(0.25, [[220, 0, 0.25]]) },
    harshChord: { voice: 'soft', tones: chord(0, 0.8, 294, 311, 440) },
    siren: { voice: 'chip', tones: row(0.18, 0.18, 440, 330, 440, 330) },
    timpani: { voice: 'wood', tones: [[131, 0, 0.5], [131, 0.16, 0.5], [98, 0.36, 1]] },
    sigh: { voice: 'fall', tones: [[700, 0, 0.35], [520, 0.35, 0.6]] },
    crackedGlass: { voice: 'glass', tones: [[1480, 0, 0.3], [1397, 0.06, 0.4], [988, 0.16, 0.8]] },
    computerSaysNo: { voice: 'chip', tones: [[247, 0, 0.12], [185, 0.13, 0.35]] },
    tritone: { voice: 'bell', tones: [[494, 0, 0.6], [349, 0.22, 1.1]] },
    harpLow: { voice: 'soft', tones: row(0.09, 0.6, 440, 392, 349, 294, 262, 220) },
    heavyKnock: { voice: 'wood', tones: row(0.22, 0.25, 165, 165, 147) },
    foghorn: { voice: 'brass', tones: chord(0, 1.1, 110, 165) },
  },
} satisfies Record<string, Record<string, Sound>>

export type SoundKind = keyof typeof SOUNDS
export type SoundId = { [K in SoundKind]: keyof (typeof SOUNDS)[K] }[SoundKind]
export const SOUND_KINDS = Object.keys(SOUNDS) as SoundKind[]
export const soundsOf = (kind: SoundKind) => Object.keys(SOUNDS[kind]) as SoundId[]
export const DEFAULT_SOUNDS: Record<SoundKind, SoundId> = { waiting: 'rising', done: 'doorbell', failed: 'lowFall' }

const ALL = Object.assign({}, ...Object.values(SOUNDS)) as Record<SoundId, Sound>

/** In seconds. */
export const lengthOf = (id: SoundId) => Math.max(...ALL[id].tones.map(([, at, length]) => at + length))

/** Ends the sound before it. The volume goes from 0 to 100. */
export function chime(id: SoundId, volume: number, into?: BaseAudioContext) {
  if (volume <= 0) return
  try {
    const context = into ?? (own ??= new AudioContext())
    if (!into) void own!.resume()
    last?.disconnect()
    // Tones that ring at the same time must not distort.
    const all = context.createDynamicsCompressor()
    all.connect(context.destination)
    last = all
    const { voice, tones } = ALL[id]
    const { wave, parts, attack = 0.01, glide }: Voice = VOICES[voice]
    for (const [frequency, at, whole] of tones) {
      const start = context.currentTime + at
      for (const [multiple, loudness, part] of parts) {
        const length = whole * part
        const tone = context.createOscillator()
        const gain = context.createGain()
        tone.type = wave
        tone.frequency.value = frequency * multiple
        if (glide) {
          tone.frequency.setValueAtTime(frequency * multiple, start)
          tone.frequency.exponentialRampToValueAtTime(frequency * multiple * glide, start + length)
        }
        // Without a fade, the start and the end would click.
        gain.gain.setValueAtTime(0, start)
        gain.gain.linearRampToValueAtTime((loudness * volume) / 100, start + attack)
        gain.gain.exponentialRampToValueAtTime(0.001, start + length)
        tone.connect(gain).connect(all)
        tone.start(start)
        tone.stop(start + length + 0.03)
      }
    }
  } catch {
    // Without a device for sound there is none.
  }
}
