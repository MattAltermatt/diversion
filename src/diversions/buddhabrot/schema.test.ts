import { describe, it, expect, expectTypeOf } from 'vitest'
import { buddhabrotSchema, toneParams, BOUNDS, PALETTE_MIN, PALETTE_MAX, type BuddhabrotConfig } from './schema'
import type { ToneParams } from './tonemap'
import { readMeta } from '../../framework/fieldMeta'
import { walkFields, numberBounds } from '../../framework/sweepHelpers'

const meta = (k: keyof typeof buddhabrotSchema.shape) =>
  buddhabrotSchema.shape[k].meta() as Record<string, unknown>

describe('buddhabrot schema', () => {
  it('parse({}) yields the spec defaults', () => {
    expect(buddhabrotSchema.parse({})).toEqual({
      colorMode: 'Nebula',
      bandColors: { longColor: '#ff0000', midColor: '#00ff00', shortColor: '#0000ff' },
      palette: ['#050507', '#3c0c14', '#aa3214', '#f09632', '#fff0c8'],
      background: '#050507',
      gamma: 0.5,
      blackPoint: 0.6,
      brightness: 1,
      develop: true,
      reveal: 3,
      cycle: 10,
      motion: 'Drift',
      longOrbit: 5000,
      midOrbit: 500,
      shortOrbit: 50,
      seed: 1,
    })
  })

  it('sections follow the spec', () => {
    const want: Record<string, string> = {
      colorMode: 'Color', bandColors: 'Color', palette: 'Color', background: 'Color',
      gamma: 'Tone', blackPoint: 'Tone', brightness: 'Tone', develop: 'Tone',
      reveal: 'Exposure', cycle: 'Exposure', motion: 'Motion',
      longOrbit: 'Orbits', midOrbit: 'Orbits', shortOrbit: 'Orbits', seed: 'Advanced',
    }
    for (const k of Object.keys(buddhabrotSchema.shape) as (keyof typeof buddhabrotSchema.shape)[])
      expect(meta(k).section, k).toBe(want[k])
  })

  it('sliders carry the spec ranges and steps, and Zod bounds equal the meta bounds (#304)', () => {
    expect(BOUNDS).toEqual({
      gamma: { min: 0.2, max: 1.5, step: 0.05 },
      blackPoint: { min: 0, max: 0.95, step: 0.05 },
      brightness: { min: 0.5, max: 2, step: 0.05 },
      reveal: { min: 0.5, max: 20, step: 0.5 },
      cycle: { min: 2, max: 60, step: 1 },
      longOrbit: { min: 500, max: 20000, step: 100 },
      midOrbit: { min: 50, max: 5000, step: 10 },
      shortOrbit: { min: 5, max: 500, step: 5 },
    })
    let sliders = 0
    for (const f of walkFields(buddhabrotSchema)) {
      const m = readMeta(f.field)!
      if (m.ui !== 'slider') continue
      sliders++
      const b = BOUNDS[f.key as keyof typeof BOUNDS]
      expect([m.min, m.max, m.step], f.path).toEqual([b.min, b.max, b.step])
      expect(numberBounds(f.node), f.path).toEqual({ min: b.min, max: b.max })
    }
    expect(sliders).toBe(8)
  })

  it('the palette colorList surfaces its Zod length bounds (#304)', () => {
    expect(meta('palette')).toMatchObject({ ui: 'colorList', label: 'Palette', min: PALETTE_MIN, max: PALETTE_MAX })
    expect([PALETTE_MIN, PALETTE_MAX]).toEqual([2, 8])
    const base = buddhabrotSchema.parse({})
    expect(() => buddhabrotSchema.parse({ ...base, palette: ['#000000'] })).toThrow()
    expect(() => buddhabrotSchema.parse({ ...base, palette: Array(9).fill('#000000') })).toThrow()
    expect(() => buddhabrotSchema.parse({ ...base, palette: Array(8).fill('#000000') })).not.toThrow()
  })

  it('segmented fields declare options mirroring their enums', () => {
    expect(meta('colorMode')).toMatchObject({ ui: 'segmented', options: ['Nebula', 'Ramp'] })
    expect(buddhabrotSchema.shape.colorMode.unwrap().options).toEqual(['Nebula', 'Ramp'])
    expect(meta('motion')).toMatchObject({ ui: 'segmented', options: ['Still', 'Drift', 'Turn'] })
    expect(buddhabrotSchema.shape.motion.unwrap().options).toEqual(['Still', 'Drift', 'Turn'])
  })

  it('band colours show in Nebula, the palette in Ramp', () => {
    expect(meta('bandColors')).toMatchObject({ ui: 'group', showWhen: { field: 'colorMode', equals: 'Nebula' } })
    expect(meta('palette').showWhen).toEqual({ field: 'colorMode', equals: 'Ramp' })
    const band = buddhabrotSchema.shape.bandColors.unwrap().shape
    for (const k of ['longColor', 'midColor', 'shortColor'] as const)
      expect(band[k].meta(), k).toMatchObject({ ui: 'color' })
  })

  it('cycle shows ∞ at max and its help names the reveal + 1 min floor', () => {
    expect(meta('cycle').maxLabel).toBe('∞')
    expect(meta('cycle').help).toMatch(/Reveal \+ 1 minute/)
  })

  it('help on blackPoint, reveal, cycle, develop and the three orbits', () => {
    for (const k of ['blackPoint', 'reveal', 'cycle', 'develop', 'longOrbit', 'midOrbit', 'shortOrbit'] as const)
      expect((meta(k).help as string)?.length ?? 0, k).toBeGreaterThan(10)
    expect(meta('blackPoint').help).toMatch(/lifts the figure off the haze/)
    expect(meta('reveal').help).toMatch(/target/)
  })

  it('background and seed follow the canon', () => {
    expect(meta('background')).toMatchObject({ section: 'Color', ui: 'color', label: 'Background' })
    expect(meta('seed')).toMatchObject({
      section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true, randomizeOnFreshLoad: true,
    })
  })

  it('every field declares ui + label', () => {
    for (const f of walkFields(buddhabrotSchema)) {
      const m = readMeta(f.field)
      expect(m?.ui, f.path).toBeTruthy()
      expect(m?.label, f.path).toBeTruthy()
    }
  })

  it('toneParams flattens bandColors into ToneParams', () => {
    // Compile-time: the config's enums are exactly ToneParams' literals, and the result
    // is a ToneParams (tsc -b fails if either drifts).
    expectTypeOf<BuddhabrotConfig['colorMode']>().toEqualTypeOf<ToneParams['colorMode']>()
    expectTypeOf(toneParams).returns.toEqualTypeOf<ToneParams>()
    const cfg = buddhabrotSchema.parse({ bandColors: { longColor: '#112233', midColor: '#445566', shortColor: '#778899' } })
    const p: ToneParams = toneParams(cfg)
    expect(p).toEqual({
      colorMode: 'Nebula', longColor: '#112233', midColor: '#445566', shortColor: '#778899',
      palette: cfg.palette, background: '#050507', gamma: 0.5, blackPoint: 0.6, brightness: 1, develop: true,
    })
  })
})
