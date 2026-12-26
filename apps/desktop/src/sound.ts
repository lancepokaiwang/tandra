let context: AudioContext | undefined

/** Two soft tones: up when the user is needed, down when something is over. */
export function chime(kind: 'waiting' | 'done' | 'failed') {
  try {
    context ??= new AudioContext()
    void context.resume()
    const tones = { waiting: [660, 880], done: [784, 587], failed: [330, 262] }[kind]
    tones.forEach((frequency, i) => {
      const start = context!.currentTime + i * 0.13
      const tone = context!.createOscillator()
      const volume = context!.createGain()
      tone.type = 'sine'
      tone.frequency.value = frequency
      // Without a fade, the start and the end would click.
      volume.gain.setValueAtTime(0, start)
      volume.gain.linearRampToValueAtTime(0.14, start + 0.015)
      volume.gain.exponentialRampToValueAtTime(0.001, start + 0.32)
      tone.connect(volume).connect(context!.destination)
      tone.start(start)
      tone.stop(start + 0.35)
    })
  } catch {
    // Without a device for sound there is none.
  }
}
