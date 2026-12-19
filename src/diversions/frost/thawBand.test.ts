import { describe, expect, it } from 'vitest'
import { createGrowth, STRIDE, tick, type Growth, type GrowthParams } from './growth'
import { BAND_MARGIN, bandSelect, bucketByEdge, CLIP_MARGIN } from './thawBand'

const P: GrowthParams = { shape: 'Plumes', speed: 1, branch: 1, cap: 0.8, aniso: 0.5, specks: 5 }

function grown(): Growth {
  const g = createGrowth(800, 600, 3, 1, P)
  for (let i = 0; i < 2400; i++) tick(g, P)
  return g
}

const edge = (g: Growth, x: number, y: number) => Math.min(x, y, g.w - x, g.h - y)

function brute(g: Growth, front: number): number[] {
  const out: number[] = []
  for (let i = 0; i < g.segN; i++) {
    const o = i * STRIDE
    const s = g.segs
    const m = Math.max(0, Math.min(edge(g, s[o], s[o + 1]), edge(g, s[o + 2], s[o + 3])))
    if (Math.floor(m) >= Math.floor(front - BAND_MARGIN) && s[o + 5] < front) out.push(i)
  }
  return out
}

describe('thaw band', () => {
  const g = grown()
  const b = bucketByEdge(g)
  const fronts = Array.from({ length: 20 }, (_, k) => 5 + k * 15)

  it('selects exactly the brute-force set, and never a segment at or past the front', () => {
    expect(g.segN).toBeGreaterThan(5000)
    for (const f of fronts) {
      const sel = [...bandSelect(g, b, f)].sort((x, y) => x - y)
      expect(sel).toEqual(brute(g, f))
      for (const i of sel) expect(g.segs[i * STRIDE + 5]).toBeLessThan(f)
    }
  })

  it('restrokes every kept segment with a point inside the cleared rect', () => {
    for (const f of fronts) {
      const sel = new Set(bandSelect(g, b, f))
      const inset = f - CLIP_MARGIN
      for (let i = 0; i < g.segN; i++) {
        const o = i * STRIDE
        const s = g.segs
        if (s[o + 5] >= f) continue
        const deep = Math.max(edge(g, s[o], s[o + 1]), edge(g, s[o + 2], s[o + 3]))
        if (deep > inset) expect(sel.has(i)).toBe(true)
      }
    }
  })

  it('catches a segment whose start reaches the rect while its end sits outside the band', () => {
    // end point 29.2 px below the front, start point 1.5 px deeper: inside the cleared rect
    const h = createGrowth(800, 600, 1, 1, P)
    const front = 120
    const o = h.segN * STRIDE
    h.segs.set([front - 27.7, 300, front - 29.2, 300, 0, 10, 1], o)
    h.segN++
    const sel = bandSelect(h, bucketByEdge(h), front)
    expect([...sel]).toContain(h.segN - 1)
  })
})
