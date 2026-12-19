import { describe, expect, it } from 'vitest'
import { make2DContext, type Mock2DContext } from '../../test-setup'
import { createGrowth, STRIDE, tick, type Growth, type GrowthParams } from './growth'
import { clearLayers, composite, createLayers, drawFresh, eraseFog, redrawAll, strokeFog, type Layers } from './render'
import { thawFront } from './cycle'

const P: GrowthParams = { shape: 'Plumes', speed: 1, branch: 1, cap: 0.8, aniso: 0.5, specks: 5 }
const ICE = '#e8f4ff'
const moves = (c: CanvasRenderingContext2D) => (c as Mock2DContext).calls.filter((n) => n === 'moveTo').length
const reset = (c: CanvasRenderingContext2D) => { (c as Mock2DContext).calls.length = 0 }

function setup(ticks = 1200): { g: Growth; L: Layers } {
  const g = createGrowth(400, 300, 2, 1, P)
  for (let i = 0; i < ticks; i++) tick(g, P)
  return { g, L: createLayers(400, 300, 2) }
}

describe('frost render', () => {
  it('drawFresh strokes exactly the new segments and advances fresh', () => {
    const { g, L } = setup()
    g.fresh = 100
    drawFresh(L, g, ICE)
    expect(moves(L.fctx)).toBe(g.segN - 100)
    expect(g.fresh).toBe(g.segN)
    reset(L.fctx)
    drawFresh(L, g, ICE)
    expect(moves(L.fctx)).toBe(0)
  })

  it('strokeFog strokes only generations 0 and 1', () => {
    const { g, L } = setup()
    let want = 0
    for (let i = 0; i < g.segN; i++) if (g.segs[i * STRIDE + 4] <= 1) want++
    expect(want).toBeLessThan(g.segN)
    strokeFog(L, g, ICE)
    expect(moves(L.gctx)).toBe(want)
    expect(g.fogFresh).toBe(g.segN)
  })

  it('redrawAll keeps exactly the segments below the front, shrinking to none', () => {
    const { g, L } = setup(2400)
    const keyBelow = (f: number) => { let n = 0; for (let i = 0; i < g.segN; i++) if (g.segs[i * STRIDE + 5] < f) n++; return n }
    // a front equal to a stored key: kills a <= mutant
    const front = g.segs[((g.segN / 3) | 0) * STRIDE + 5]
    reset(L.fctx)
    redrawAll(L, g, ICE, front)
    expect(moves(L.fctx)).toBe(keyBelow(front))
    expect(g.fresh).toBe(g.segN)
    let last = Infinity
    for (let k = 0; k <= 10; k++) {
      reset(L.fctx)
      redrawAll(L, g, ICE, thawFront(g.w, g.h, k / 10))
      const n = moves(L.fctx)
      expect(n).toBeLessThanOrEqual(last)
      last = n
    }
    expect(last).toBe(0)
  })

  it('composite sets alpha and blend mode before every blit and ends clean', () => {
    const { L } = setup(10)
    const base = make2DContext()
    const log: string[] = []
    const ctx = new Proxy(base, {
      set(t, k, v) { if (k === 'globalAlpha' || k === 'globalCompositeOperation') log.push(`${String(k)}=${v}`); (t as unknown as Record<string, unknown>)[k as string] = v; return true },
      get(t, k) {
        const v = (t as unknown as Record<string, unknown>)[k as string]
        if (typeof v === 'function') return (...a: unknown[]) => { log.push(String(k)); return (v as (...x: unknown[]) => unknown)(...a) }
        return v
      },
    }) as unknown as CanvasRenderingContext2D
    composite(ctx, L, 1.5)
    const first = log.indexOf('drawImage')
    expect(log.slice(0, first)).toEqual(expect.arrayContaining(['globalAlpha=1', 'globalCompositeOperation=source-over']))
    // every blit after the first sets its own alpha since the previous one
    let since = 0
    for (let i = first + 1; i < log.length; i++) {
      if (log[i].startsWith('globalAlpha')) since++
      if (log[i] === 'drawImage') { expect(since).toBeGreaterThan(0); since = 0 }
    }
    expect(log.filter((x) => x === 'drawImage')).toHaveLength(4) // backdrop, fog, fog again (>1), frost
    const lastAlpha = log.filter((x) => x.startsWith('globalAlpha')).pop()
    expect(lastAlpha).toBe('globalAlpha=1')
    expect(log.at(-1)).toBe('restore')
  })

  it('blurs the fog at quarter resolution when the context supports filter', () => {
    const { L } = setup(10)
    ;(L.sctx as unknown as { filter: string }).filter = 'none'
    composite(make2DContext(), L, 1)
    expect((L.sctx as Mock2DContext).calls).toContain('drawImage')
  })

  it('skips the blur pass where filter is unsupported (Safari)', () => {
    const { L } = setup(10)
    composite(make2DContext(), L, 1)
    expect((L.sctx as Mock2DContext).calls).not.toContain('drawImage')
  })

  it('re-blurs the fog only when the fog layer changed', () => {
    const { g, L } = setup(60)
    const sctx = L.sctx as unknown as Mock2DContext & { filter: string }
    sctx.filter = 'none' // the jsdom mock has no filter: give it one so the blur branch runs
    const blurs = () => sctx.calls.filter((c) => c === 'drawImage').length
    const ctx = make2DContext() as unknown as CanvasRenderingContext2D
    composite(ctx, L, 1)
    expect(blurs()).toBe(1)
    composite(ctx, L, 1) // nothing changed: the soft copy is reused
    composite(ctx, L, 1)
    expect(blurs()).toBe(1)
    strokeFog(L, g, ICE)
    composite(ctx, L, 1)
    expect(blurs()).toBe(2)
    eraseFog(L, 20)
    composite(ctx, L, 1)
    expect(blurs()).toBe(3)
    clearLayers(L) // an emptied fog must not keep showing its last blurred copy
    composite(ctx, L, 1)
    expect(blurs()).toBe(4)
  })

  it('without ctx.filter (Safari) the fog is still softened, through the half-size layer', () => {
    const { g, L } = setup(60)
    const tiny = L.tctx as unknown as Mock2DContext
    const log: unknown[] = []
    const base = make2DContext()
    const ctx = new Proxy(base, {
      get(t, k) {
        const v = (t as unknown as Record<string, unknown>)[k as string]
        if (k === 'drawImage') return (...a: unknown[]) => { log.push(a[0]); return (v as (...x: unknown[]) => unknown)(...a) }
        return v
      },
    }) as unknown as CanvasRenderingContext2D
    strokeFog(L, g, ICE)
    composite(ctx, L, 1)
    expect(tiny.calls.filter((c) => c === 'drawImage')).toHaveLength(1)
    expect(log).toContain(L.fogTiny) // the softened copy is what reaches the screen
    expect(log).not.toContain(L.fog)
    composite(ctx, L, 1)
    expect(tiny.calls.filter((c) => c === 'drawImage')).toHaveLength(1) // and only re-made on change
  })
})
