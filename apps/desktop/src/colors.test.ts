// @ts-expect-error The tests run in Node.js, but its types are not installed.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { contrast, fitAccent, mix, SOFT } from './colors'
import { PALETTES } from './settings'

const css: string = readFileSync('src/styles.css', 'utf8')
/** The colours of a palette in the styles, for light and dark. */
function colorsOf(palette: string) {
  const block = css.match(new RegExp(`\\[data-palette='${palette}'\\] \\{([^}]+)\\}`))![1]!
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): light-dark\((#\w{6})\w*, (#\w{6})\w*\)/g)].map(([, name, light, dark]) => [name!, { light: light!, dark: dark! }]),
  )
}

test('the contrast is counted as in WCAG', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21)
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 1)
})

/** Some palettes only name what they change. */
const allOf = (palette: string) => ({ ...colorsOf('indigo'), ...colorsOf(palette) })

test.each(PALETTES)('texts can be read in %s', (palette) => {
  const colors = allOf(palette)
  for (const scheme of ['light', 'dark'] as const) {
    const of = (name: string) => colors[name]![scheme]
    const readable = (name: string, back: string, where: string) =>
      expect(contrast(of(name), back), `${name} on ${where}, ${scheme}`).toBeGreaterThanOrEqual(4.5)
    for (const back of ['base', 'panel', 'raised', 'hover', 'active']) {
      expect(contrast(of('text'), of(back)), `text on ${back}, ${scheme}`).toBeGreaterThan(7)
      for (const name of ['muted', 'accent', 'amber', 'green', 'red']) readable(name, of(back), back)
    }
    for (const name of ['amber', 'green', 'red']) readable(name, of(`${name}-soft`), 'its own background')
    readable('muted', of('amber-soft'), 'amber-soft')
    // Marks in the colour of the accent have a little of it behind them.
    for (const back of ['base', 'panel']) readable('accent', mix(of(back), of('accent'), 0.12), `a mark on ${back}`)
    readable('accent', scheme === 'light' ? '#ffffff' : '#10201a', 'the text of a button')
  }
})

test.each(['#ffff00', '#000000', '#ffffff', '#808080', '#ff0000', '#0000ff', '#4f46e5', '#f0a578', '#ff00e1'])('%s as the accent can be read in all palettes', (hex) => {
  for (const scheme of ['light', 'dark'] as const) {
    const accent = fitAccent(hex, scheme)
    for (const palette of PALETTES) {
      const colors = colorsOf(palette)
      const panel = colors.panel![scheme]
      for (const back of [colors.base![scheme], panel, colors.raised![scheme], colors.hover![scheme], mix(panel, accent, SOFT)]) {
        expect(contrast(accent, back), `${palette} ${scheme} ${back}`).toBeGreaterThan(4.5)
      }
      expect(contrast(colors.muted![scheme], mix(panel, accent, SOFT)), `muted, ${palette} ${scheme}`).toBeGreaterThan(4.3)
    }
  }
})

test('a colour that can be read stays as it is', () => {
  expect(fitAccent('#4f46e5', 'light')).toBe('#4f46e5')
})
