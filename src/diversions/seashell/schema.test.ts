import { describe, it, expect } from 'vitest'
import { seashellSchema } from './schema'
import { palettePresets } from './presets'
import { CELL_OPTIONS, TURN_SECONDS_MAX, TURN_SECONDS_MIN, WHORL_MAX, WHORL_MIN } from './constants'
import { matchPresets } from '../../framework/presets'

const meta = (k: keyof typeof seashellSchema.shape) =>
  seashellSchema.shape[k].meta() as Record<string, unknown>

describe('seashell schema', () => {
  it('parse({}) yields the spec defaults', () => {
    expect(seashellSchema.parse({})).toEqual({
      view: 'Spiral',
      motion: 'Lip sweeps',
      turnSeconds: 100,
      whorl: 4,
      suture: true,
      colors: { shell: '#eee2ce', pigment: '#783214', background: '#0b0a09' },
      cells: '240',
      seed: 1,
    })
  })

  it('slider bounds come from constants.ts', () => {
    expect([meta('whorl').min, meta('whorl').max]).toEqual([WHORL_MIN, WHORL_MAX])
    expect([meta('turnSeconds').min, meta('turnSeconds').max]).toEqual([TURN_SECONDS_MIN, TURN_SECONDS_MAX])
    expect(meta('cells').options).toEqual([...CELL_OPTIONS])
    expect(() => seashellSchema.parse({ whorl: WHORL_MIN - 0.01 })).toThrow()
  })

  it('motion, whorl and suture show only in the Spiral view', () => {
    for (const k of ['motion', 'whorl', 'suture'] as const)
      expect(meta(k).showWhen, k).toEqual({ field: 'view', equals: 'Spiral' })
  })

  it('help on every non-obvious field; cells help is the pinned text', () => {
    for (const k of ['whorl', 'suture', 'cells', 'motion', 'turnSeconds'] as const)
      expect(typeof meta(k).help, k).toBe('string')
    expect(meta('cells').help).toBe('How many pattern features fit across the lip — not sharpness. Restarts the shell.')
  })

  it('colour group and seed follow the canon', () => {
    expect(meta('colors')).toMatchObject({ section: 'Color', ui: 'group', label: 'Shell & pigment' })
    expect(seashellSchema.shape.colors.unwrap().shape.background.meta()).toMatchObject({ ui: 'color', label: 'Background' })
    expect(meta('seed')).toMatchObject({ section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true, randomizeOnFreshLoad: true })
    expect(meta('cells').section).toBe('Advanced')
  })
})

describe('Palette presets', () => {
  const group = [{ label: 'Palette', options: palettePresets }]

  it('opens on a named option at defaults (#311)', () => {
    expect(matchPresets(group, seashellSchema.parse({}))).toEqual(['Porphyry'])
  })

  it('every option parses, patches the whole colour group, and round-trips to its own name', () => {
    const names = new Set<string>()
    for (const opt of palettePresets) {
      names.add(opt.name)
      expect(Object.keys(opt.patch)).toEqual(['colors'])
      expect(Object.keys(opt.patch.colors!).sort()).toEqual(['background', 'pigment', 'shell'])
      const cfg = seashellSchema.parse({ ...seashellSchema.parse({}), ...opt.patch })
      expect(matchPresets(group, cfg)).toEqual([opt.name])
    }
    expect(names.size).toBe(4)
  })
})
