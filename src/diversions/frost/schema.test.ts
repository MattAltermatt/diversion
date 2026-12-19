import { describe, expect, it } from 'vitest'
import { frostSchema } from './schema'
import { presets } from './presets'

const defaults = frostSchema.parse({})

describe('frost schema', () => {
  it('parses {} to the listed defaults', () => {
    expect(defaults).toEqual({
      shape: 'Plumes', scene: 'Night window', speed: 1, branch: 1, cap: 0.8, aniso: 0.5,
      specks: 5, hold: 25, thaw: 45, colors: { frost: '#e8f4ff' }, fog: 1, lights: 1,
      palette: ['#ffb060', '#ffdea0', '#78aaff'], background: '#0b1634', seed: 1,
    })
  })

  it('every slider has min < max, a step, and meta bounds inside the Zod bounds', () => {
    let sliders = 0
    for (const [key, field] of Object.entries(frostSchema.shape)) {
      const meta = (field as { meta(): Record<string, unknown> | undefined }).meta()
      if (meta?.ui !== 'slider') continue
      sliders++
      const min = meta.min as number
      const max = meta.max as number
      expect(min, key).toBeLessThan(max)
      expect(meta.step, key).toBeGreaterThan(0)
      const lowOk = frostSchema.safeParse({ [key]: min })
      const highOk = frostSchema.safeParse({ [key]: max })
      expect(lowOk.success, `${key} min`).toBe(true)
      expect(highOk.success, `${key} max`).toBe(true)
      // The meta bounds are the Zod bounds exactly: one step outside must fail.
      const eps = (meta.step as number)
      expect(frostSchema.safeParse({ [key]: min - eps }).success, `${key} below`).toBe(false)
      expect(frostSchema.safeParse({ [key]: max + eps }).success, `${key} above`).toBe(false)
    }
    expect(sliders).toBe(9)
  })

  it('segmented options equal the enum members in order', () => {
    expect(frostSchema.shape.shape.meta()?.options).toEqual(frostSchema.shape.shape.unwrap().options)
    expect(frostSchema.shape.scene.meta()?.options).toEqual(frostSchema.shape.scene.unwrap().options)
  })
})

describe('frost presets', () => {
  for (const group of presets) {
    describe(group.label, () => {
      it('options share one key set', () => {
        const keys = Object.keys(group.options[0].patch).sort()
        for (const o of group.options) expect(Object.keys(o.patch).sort(), o.name).toEqual(keys)
      })
      it('no two options are equal', () => {
        const seen = new Set(group.options.map(o => JSON.stringify(o.patch)))
        expect(seen.size).toBe(group.options.length)
      })
      it('every patch parses when merged over the defaults', () => {
        for (const o of group.options) {
          const r = frostSchema.safeParse({ ...defaults, ...o.patch })
          expect(r.success, o.name).toBe(true)
        }
      })
    })
  }

  it('Streetlights and Fern window equal the defaults on their keys', () => {
    const pick = (name: string) => presets.flatMap(g => g.options).find(o => o.name === name)!.patch
    for (const name of ['Streetlights', 'Fern window']) {
      const patch = pick(name) as Record<string, unknown>
      for (const k of Object.keys(patch)) {
        expect(patch[k], `${name}.${k}`).toEqual((defaults as Record<string, unknown>)[k])
      }
    }
  })
})
