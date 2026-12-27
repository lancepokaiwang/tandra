type Rgb = [number, number, number]

const rgbOf = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb
const hexOf = (rgb: number[]) => `#${rgb.map((one) => Math.round(one).toString(16).padStart(2, '0')).join('')}`

function light(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((one) => {
    const part = one / 255
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  }) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** From 1 to 21, as WCAG counts it. */
export function contrast(a: string, b: string): number {
  const [x, y] = [light(a), light(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

export const mix = (a: string, b: string, part: number): string => {
  const [x, y] = [rgbOf(a), rgbOf(b)]
  return hexOf(x.map((one, i) => one + (y[i]! - one) * part))
}

/** How much of the accent is behind the current item. The same as in the styles. */
export const SOFT = 0.09
const PANEL = { light: '#ffffff', dark: '#1a1d24' }
/** The backgrounds of all palettes on which it is hardest to read. */
const HARDEST = { light: ['#e9ede9', '#ece5da'], dark: ['#1d2c30', '#29231c'] }

/** The colour of the user, darker or lighter until it can be read on every palette. */
export function fitAccent(hex: string, scheme: 'light' | 'dark'): string {
  const end = scheme === 'light' ? '#000000' : '#ffffff'
  for (let part = 0; part < 1; part += 0.02) {
    const color = mix(hex, end, part)
    const soft = mix(PANEL[scheme], color, SOFT)
    if (HARDEST[scheme].every((back) => contrast(color, back) >= 4.6) && contrast(color, soft) >= 4.6) return color
  }
  return end
}

export const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
