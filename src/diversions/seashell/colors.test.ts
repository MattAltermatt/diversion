import { describe, it, expect } from 'vitest'
import { contrast, deriveTones, toLinear } from './colors'
import { palettePresets } from './presets'

type Case = { name: string; shell: string; pigment: string; background: string }

const cases: Case[] = [
  ...palettePresets.map((p) => ({ name: `preset ${p.name}`, ...p.patch.colors! })),
  { name: 'light shell on a light ground', shell: '#f4ecdc', pigment: '#6b3a1c', background: '#faf6ee' },
  { name: 'dark shell on a dark ground', shell: '#2a1d14', pigment: '#d8b070', background: '#0b0a09' },
  { name: 'mid shell on a mid ground', shell: '#8a7f70', pigment: '#2a1a10', background: '#6e675d' },
]

describe('deriveTones', () => {
  it('covers every preset plus the three hand-built extremes', () => {
    expect(cases.length).toBe(palettePresets.length + 3)
    expect(palettePresets.length).toBe(4)
  })

  for (const c of cases) {
    it(`${c.name}: suture and centre clear 1.5:1 vs shell and 1.3:1 vs background`, () => {
      const { suture, centre } = deriveTones(c.shell, c.pigment, c.background)
      const shell = toLinear(c.shell), bg = toLinear(c.background)
      for (const [label, tone] of [['suture', suture], ['centre', centre]] as const) {
        expect(contrast(tone, shell), `${label} vs shell`).toBeGreaterThanOrEqual(1.5)
        expect(contrast(tone, bg), `${label} vs background`).toBeGreaterThanOrEqual(1.3)
        for (const ch of tone) {
          expect(ch).toBeGreaterThanOrEqual(0)
          expect(ch).toBeLessThanOrEqual(1)
        }
      }
    })
  }

  it('darkens a light shell and lightens a dark one', () => {
    const lum = (v: [number, number, number]) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]
    const light = deriveTones('#eee2ce', '#783214', '#0b0a09')
    expect(lum(light.suture)).toBeLessThan(lum(toLinear('#eee2ce')))
    expect(lum(light.centre)).toBeLessThan(lum(toLinear('#eee2ce')))
    const dark = deriveTones('#1e1b21', '#c9a85c', '#ece5d8')
    expect(lum(dark.suture)).toBeGreaterThan(lum(toLinear('#1e1b21')))
    expect(lum(dark.centre)).toBeGreaterThan(lum(toLinear('#1e1b21')))
  })

  it('the centre takes a cast from the pigment, the suture does not', () => {
    const a = deriveTones('#eee2ce', '#783214', '#0b0a09')
    const b = deriveTones('#eee2ce', '#1440a0', '#0b0a09')
    expect(b.suture).toEqual(a.suture)
    expect(b.centre).not.toEqual(a.centre)
  })

  it('contrast is symmetric and 21:1 for black on white', () => {
    expect(contrast([0, 0, 0], [1, 1, 1])).toBeCloseTo(21, 5)
    expect(contrast([1, 1, 1], [0, 0, 0])).toBeCloseTo(21, 5)
  })
})
