import { describe, expect, it } from 'vitest'
import { make2DContext, type Mock2DContext } from '../../test-setup'
import { bakeBackdrop, layoutLights, paletteWeights } from './backdrop'
import { frostSchema } from './schema'

describe('frost backdrop', () => {
  it('weights the first colour 0.6 and splits the rest geometrically', () => {
    expect(paletteWeights(1)).toEqual([1])
    const w3 = paletteWeights(3)
    expect(w3[0]).toBeCloseTo(0.6)
    expect(w3[1]).toBeCloseTo(0.25)
    expect(w3[2]).toBeCloseTo(0.15)
    expect(paletteWeights(8).reduce((a, b) => a + b, 0)).toBeCloseTo(1)
  })

  it('is deterministic per seed and scales with area and the Lights knob', () => {
    expect(layoutLights(4, 800, 600, 3, 1)).toEqual(layoutLights(4, 800, 600, 3, 1))
    expect(layoutLights(5, 800, 600, 3, 1)).not.toEqual(layoutLights(4, 800, 600, 3, 1))
    const n = layoutLights(4, 800, 600, 3, 1).length
    expect(Math.abs(layoutLights(4, 1600, 1200, 3, 1).length - 4 * n)).toBeLessThanOrEqual(2)
    expect(Math.abs(layoutLights(4, 800, 600, 3, 2).length - 2 * n)).toBeLessThanOrEqual(1)
    expect(layoutLights(4, 800, 600, 3, 0)).toHaveLength(0)
  })

  it('draws the palette in its weights', () => {
    const L = layoutLights(1, 10000, 13000, 3, 1)
    expect(L.length).toBeGreaterThan(4000)
    const share = [0, 1, 2].map((c) => L.filter((l) => l.color === c).length / L.length)
    expect(share[0]).toBeCloseTo(0.6, 1)
    expect(Math.abs(share[1] - 0.25)).toBeLessThan(0.03)
    expect(Math.abs(share[2] - 0.15)).toBeLessThan(0.03)
  })

  it('bakes lights only for the night window', () => {
    const cfg = frostSchema.parse({})
    const L = layoutLights(1, 400, 300, 3, 1)
    // the jsdom stub hands out a fresh mock per getContext call; pin one per canvas
    const pinned = () => {
      const c = document.createElement('canvas')
      const m = make2DContext()
      c.getContext = (() => m) as unknown as typeof c.getContext
      return { c, m }
    }
    const night = pinned()
    bakeBackdrop(night.c, L, cfg, 400, 300, 1)
    const plain = pinned()
    bakeBackdrop(plain.c, L, { ...cfg, scene: 'Plain' }, 400, 300, 1)
    const arcs = (m: Mock2DContext) => m.calls.filter((x) => x === 'arc').length
    expect(L.length).toBeGreaterThan(0)
    expect(arcs(night.m)).toBe(L.length)
    expect(arcs(plain.m)).toBe(0)
  })
})
