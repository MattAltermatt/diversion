import { describe, it, expect } from 'vitest'
import { buddhabrotSchema } from './schema'
import { buddhabrotPresets, palettePresets } from './presets'
import { applyPreset, matchPresets } from '../../framework/presets'
import { freshLoadKeys } from '../../framework/urlCodec'

const ignore = freshLoadKeys(buddhabrotSchema)
const defaults = buddhabrotSchema.parse({})

describe('Palette presets', () => {
  it('one group, labelled Palette, with the four named options', () => {
    expect(buddhabrotPresets.map((g) => g.label)).toEqual(['Palette'])
    expect(palettePresets.map((o) => o.name)).toEqual(['Nebula', 'Ember', 'Ice', 'Moonlight'])
  })

  it('opens on Nebula at defaults (#311)', () => {
    expect(matchPresets(buddhabrotPresets, defaults, ignore)).toEqual(['Nebula'])
  })

  it('every option patches the same four keys', () => {
    for (const o of palettePresets)
      expect(Object.keys(o.patch).sort(), o.name).toEqual(['background', 'bandColors', 'colorMode', 'palette'])
  })

  it('every option parses, round-trips to its own name, and keeps 2-8 palette stops', () => {
    for (const o of palettePresets) {
      const cfg = buddhabrotSchema.parse(applyPreset(defaults, o.patch))
      expect(matchPresets(buddhabrotPresets, cfg, ignore), o.name).toEqual([o.name])
      expect(cfg.palette.length, o.name).toBeGreaterThanOrEqual(2)
      expect(cfg.palette.length, o.name).toBeLessThanOrEqual(8)
    }
  })

  it('a manual drift reads Custom', () => {
    expect(matchPresets(buddhabrotPresets, { ...defaults, background: '#101010' }, ignore)).toEqual([null])
  })

  it('ramp palettes run dark to bright over a dark ground (contrast, invariant 5)', () => {
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    }
    for (const o of palettePresets) {
      const p = o.patch.palette!
      const bg = lum(o.patch.background!)
      expect(bg, o.name).toBeLessThan(0.01)
      for (let i = 1; i < p.length; i++) expect(lum(p[i]), `${o.name} stop ${i}`).toBeGreaterThan(lum(p[i - 1]))
      expect((lum(p[p.length - 1]) + 0.05) / (bg + 0.05), o.name).toBeGreaterThan(15)
    }
  })
})
