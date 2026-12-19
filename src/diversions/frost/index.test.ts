import { afterEach, describe, expect, it, vi } from 'vitest'
import { harness, make2DContext } from '../../test-setup'
import frost, { REDUCED_TICKS, TICK_US, type FrostState } from './index'
import { STRIDE } from './growth'
import * as render from './render'
import * as backdrop from './backdrop'
import { frostSchema } from './schema'

const SIZE = { width: 800, height: 600 }
const cfg = () => frostSchema.parse({ seed: 3 })

function fnv(s: FrostState): number {
  const b = new Uint8Array(s.g.segs.buffer, 0, s.g.segN * STRIDE * 4)
  let h = 0x811c9dc5
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193)
  return h >>> 0
}

function boot(c = cfg(), size = SIZE): { s: FrostState; ctx: CanvasRenderingContext2D } {
  const ctx = make2DContext()
  return { s: frost.setup(ctx, c, size) as FrostState, ctx }
}

afterEach(() => { vi.restoreAllMocks() })

describe('frost wiring', () => {
  it('runs the same sim at 30, 60 and 144 Hz over the same time', () => {
    const totalUs = 2_000_000
    const drive = (frames: number) => {
      const { s, ctx } = boot()
      const dt = totalUs / frames / 1000
      for (let i = 0; i < frames; i++) frost.frame(s, ctx, i * dt, dt)
      return s
    }
    const a = drive(120)
    const b = drive(288)
    expect(a.ticks).toBe(Math.floor(totalUs / TICK_US))
    const c = drive(60) // 30 Hz: two ticks per frame
    for (const r of [b, c]) {
      expect(r.ticks).toBe(a.ticks)
      expect(r.g.segN).toBe(a.g.segN)
      expect(fnv(r)).toBe(fnv(a))
    }
  })

  it('restarts only for shape and seed', () => {
    const { s } = boot()
    const c = s.cfg
    expect(frost.update!(s, { ...c, shape: 'Needles' }, SIZE)).toBeFalsy()
    expect(frost.update!(s, { ...c, seed: 9 }, SIZE)).toBeFalsy()
    for (const patch of [
      { speed: 2 }, { branch: 1.5 }, { cap: 0.5 }, { aniso: 0.2 }, { specks: 1 }, { hold: 5 }, { thaw: 20 },
      { fog: 0.3 }, { lights: 0.4 }, { scene: 'Plain' as const }, { background: '#000000' },
      { palette: ['#ffffff'] }, { colors: { frost: '#ffffff' } },
    ]) expect(frost.update!(s, { ...s.cfg, ...patch }, SIZE)).toBe(true)
  })

  it('redraws the ice in the new colour, once per frame however many edits land', () => {
    const { s, ctx } = boot()
    for (let i = 0; i < 300; i++) frost.frame(s, ctx, 0, 16.667)
    const spy = vi.spyOn(render, 'redrawAll')
    for (const c of ['#ffeedd', '#ffccbb', '#ff0000']) frost.update!(s, { ...s.cfg, colors: { frost: c } }, SIZE)
    expect(spy).not.toHaveBeenCalled() // a picker drag fires per input event; nothing restrokes there
    frost.frame(s, ctx, 0, 0)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][2]).toBe('#ff0000')
    expect(String(s.L.fctx.strokeStyle)).toMatch(/^rgba\(255,\s*0,\s*0,/)
    frost.frame(s, ctx, 0, 0)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('keeps the frost through a resize and restarts on a rotation', () => {
    const { s, ctx } = boot()
    for (let i = 0; i < 600; i++) frost.frame(s, ctx, 0, 16.667)
    const n = s.g.segN
    expect(s.g.tips.length).toBeGreaterThan(0)
    const extent = () => {
      let x = 0, y = 0
      for (let i = 0; i < s.g.segN; i++) {
        x = Math.max(x, s.g.segs[i * STRIDE], s.g.segs[i * STRIDE + 2])
        y = Math.max(y, s.g.segs[i * STRIDE + 1], s.g.segs[i * STRIDE + 3])
      }
      return [x, y]
    }
    const [x0, y0] = extent()
    const redraw = vi.spyOn(render, 'redrawAll')
    frost.resize!(s, { width: 900, height: 620 }, ctx)
    frost.frame(s, ctx, 0, 0)
    expect(s.w).toBe(900)
    expect(s.g.segN).toBe(n)
    expect(s.cycle.night).toBe(1)
    // the new layers got the whole store restroked, and the old fog rescaled into them
    expect(redraw).toHaveBeenCalledWith(s.L, s.g, s.cfg.colors.frost, Infinity)
    expect((s.L.fctx as unknown as { calls: string[] }).calls).toContain('stroke')
    expect((s.L.gctx as unknown as { calls: string[] }).calls).toContain('drawImage')
    // everything was remapped into the new bounds, the live tips with it
    const [x1, y1] = extent()
    expect(x1).toBeCloseTo((x0 * 900) / 800, 1)
    expect(y1).toBeCloseTo((y0 * 620) / 600, 1)
    // each live tip still sits on the end of its own stem (it was scaled with the ice)
    for (const t of s.g.tips) {
      let near = Infinity
      for (let i = 0; i < s.g.segN; i++) {
        const o = i * STRIDE
        near = Math.min(near, Math.hypot(s.g.segs[o + 2] - t.x, s.g.segs[o + 3] - t.y), Math.hypot(s.g.segs[o] - t.x, s.g.segs[o + 1] - t.y))
      }
      expect(near).toBeLessThan(3)
    }
    frost.resize!(s, { width: 300, height: 650 }, ctx)
    frost.frame(s, ctx, 0, 0)
    expect(s.cycle.night).toBe(2)
    expect(s.g.segN).toBe(0)
  })

  it('a new night resets the growth, bumps the night and clears both layers', () => {
    const { s, ctx } = boot()
    for (let i = 0; i < 300; i++) frost.frame(s, ctx, 0, 16.667)
    s.cycle = { phase: 'clear', t: 4.99, p: 1, night: 1 }
    const spy = vi.spyOn(render, 'clearLayers')
    frost.frame(s, ctx, 0, 16.667)
    expect(s.cycle.night).toBe(2)
    expect(s.cycle.phase).toBe('grow')
    expect(s.g.segN).toBeLessThan(50)
    expect(spy).toHaveBeenCalled()
  })

  it('reduced motion grows a finished pane in setup and holds it with no thaw', () => {
    harness.reducedMotion = true
    const { s, ctx } = boot(cfg(), { width: 400, height: 300 })
    expect(s.cycle.phase).toBe('hold')
    expect(s.g.done).toBe(true)
    expect(s.g.segN).toBeGreaterThan(0)
    expect(s.g.tips).toHaveLength(0)
    for (let i = 0; i < 600 * 20; i++) frost.frame(s, ctx, 0, 50)
    expect(s.cycle.phase).toBe('hold')
  })

  it('reduced motion finishes the pane at the slowest speed too, at the same picture', () => {
    harness.reducedMotion = true
    const slow = boot(frostSchema.parse({ seed: 3, speed: 0.25 }), { width: 400, height: 300 }).s
    const fast = boot(frostSchema.parse({ seed: 3, speed: 1 }), { width: 400, height: 300 }).s
    expect(slow.g.done).toBe(true)
    expect(slow.ticks).toBeLessThanOrEqual(REDUCED_TICKS)
    expect(fnv(slow)).toBe(fnv(fast))
  })

  it('reduced motion regrows once per frame on a growth edit, and not on a speed or colour edit', () => {
    harness.reducedMotion = true
    const { s, ctx } = boot(cfg(), { width: 400, height: 300 })
    const was = fnv(s)
    const t0 = s.ticks
    expect(frost.update!(s, { ...s.cfg, speed: 2 }, SIZE)).toBe(true)
    expect(frost.update!(s, { ...s.cfg, colors: { frost: '#ffffff' } }, SIZE)).toBe(true)
    frost.frame(s, ctx, 0, 0)
    expect(s.ticks).toBe(t0) // no regrow
    for (const b of [1.2, 1.4, 1.5]) expect(frost.update!(s, { ...s.cfg, branch: b }, SIZE)).toBe(true)
    expect(frost.update!(s, { ...s.cfg, specks: 2 }, SIZE)).toBe(true)
    expect(s.ticks).toBe(t0) // nothing grows inside update
    frost.frame(s, ctx, 0, 0)
    expect(s.g.done).toBe(true)
    expect(fnv(s)).not.toBe(was)
    const once = s.ticks
    frost.frame(s, ctx, 0, 0)
    expect(s.ticks).toBe(once) // and only once
    const fresh = boot(frostSchema.parse({ seed: 3, branch: 1.5, specks: 2 }), { width: 400, height: 300 }).s
    expect(fnv(s)).toBe(fnv(fresh)) // the same pane a fresh load with those values grows
  })

  it('re-bakes the backdrop for a palette, scene or ground change, and only then', () => {
    const { s } = boot()
    const bake = vi.spyOn(backdrop, 'bakeBackdrop')
    frost.update!(s, { ...s.cfg, fog: 0.5 }, SIZE)
    expect(bake).not.toHaveBeenCalled()
    for (const patch of [{ palette: ['#ff0000', '#00ff00'] }, { scene: 'Plain' as const }, { background: '#000000' }]) {
      frost.update!(s, { ...s.cfg, ...patch }, SIZE)
    }
    expect(bake).toHaveBeenCalledTimes(3)
  })

  it('each night is a different pane', () => {
    const { s, ctx } = boot()
    for (let i = 0; i < 300; i++) frost.frame(s, ctx, 0, 16.667)
    const night1 = fnv(s)
    s.cycle = { phase: 'clear', t: 4.99, p: 1, night: 1 }
    frost.frame(s, ctx, 0, 16.667) // clear -> night 2 (no growth tick)
    for (let i = 0; i < 300; i++) frost.frame(s, ctx, 0, 16.667)
    expect(s.cycle.night).toBe(2)
    expect(s.g.ticks).toBe(300)
    expect(fnv(s)).not.toBe(night1)
  })

  it('rebuilds the layers when only the device pixel ratio changes', () => {
    const { s, ctx } = boot()
    const was = window.devicePixelRatio
    const next = s.dpr === 2 ? 1 : 2
    Object.defineProperty(window, 'devicePixelRatio', { value: next, configurable: true })
    try {
      frost.resize!(s, SIZE, ctx)
      frost.frame(s, ctx, 0, 0)
      expect(s.dpr).toBe(next)
      expect(s.L.frost.width).toBe(Math.floor(SIZE.width * next))
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: was, configurable: true })
    }
  })

  it('judges a rotation against the current night, not the first', () => {
    const { s, ctx } = boot(cfg(), { width: 1600, height: 1000 })
    frost.resize!(s, { width: 1100, height: 1000 }, ctx) // 1.45x: kept
    frost.frame(s, ctx, 0, 0)
    expect(s.cycle.night).toBe(1)
    s.cycle = { phase: 'clear', t: 4.99, p: 1, night: 1 }
    frost.frame(s, ctx, 0, 16.667) // night 2 is born at 1.1
    frost.resize!(s, { width: 2300, height: 1000 }, ctx) // 2.09x its birth aspect
    frost.frame(s, ctx, 0, 0)
    expect(s.cycle.night).toBe(3)
  })

  it('a resize mid-thaw rebuilds the thaw buckets for the remapped ice', () => {
    const c = frostSchema.parse({ seed: 3, speed: 4, hold: 0, thaw: 60 })
    const { s, ctx } = boot(c, { width: 400, height: 300 })
    let guard = 0
    while (s.cycle.phase !== 'thaw' && guard++ < 20000) frost.frame(s, ctx, 0, 50)
    for (let i = 0; i < 100; i++) frost.frame(s, ctx, 0, 50)
    expect(s.cycle.phase).toBe('thaw')
    const before = s.buckets
    frost.resize!(s, { width: 440, height: 320 }, ctx)
    frost.frame(s, ctx, 0, 0)
    expect(s.buckets).not.toBe(before)
    expect(s.buckets!.order.length).toBe(s.g.segN)
  })

  it('thaws: each band clears and restrokes exactly the ice left, the fog retreats with it, then all clears', () => {
    const c = frostSchema.parse({ seed: 3, speed: 4, hold: 0, thaw: 15 })
    const { s, ctx } = boot(c, { width: 400, height: 300 })
    let guard = 0
    while (s.cycle.phase !== 'thaw' && guard++ < 20000) frost.frame(s, ctx, 0, 50)
    expect(s.cycle.phase).toBe('thaw')
    const fclear = vi.fn(); const frect = vi.fn(); const gclear = vi.fn()
    Object.assign(s.L.fctx, { clearRect: fclear, rect: frect })
    Object.assign(s.L.gctx, { clearRect: gclear })
    const band = vi.spyOn(render, 'redrawBand')
    const clears = vi.spyOn(render, 'clearLayers')
    const segs = s.g.segs
    const edge = (x: number, y: number) => Math.min(x, y, s.w - x, s.h - y)
    let prev = Infinity, bands = 0, fogs = 0
    while (s.cycle.phase === 'thaw') {
      const n0 = band.mock.calls.length, r0 = frect.mock.calls.length, g0 = gclear.mock.calls.length
      frost.frame(s, ctx, 0, 50)
      if (band.mock.calls.length === n0) continue
      if (frect.mock.calls.length === r0) continue // front past the centre: nothing to clear yet
      bands++
      const [, , , front, idx] = band.mock.calls.at(-1)!
      const picked = new Set(idx)
      const [px, py, rw, rh] = frect.mock.calls.at(-1)!.map((v: number) => v / s.dpr)
      expect(fclear).toHaveBeenCalled()
      for (let i = 0; i < s.g.segN; i++) {
        const o = i * STRIDE, key = segs[o + 5]
        const inRect = (x: number, y: number) => x >= px && y >= py && x <= px + rw && y <= py + rh
        const touches = inRect(segs[o], segs[o + 1]) || inRect(segs[o + 2], segs[o + 3])
        if (key < front && touches) expect(picked.has(i)).toBe(true) // kept ice in the cleared rect is restroked
        if (key >= front) expect(picked.has(i)).toBe(false)
        if (key >= front && key < prev && px > 0) { // px 0: the clip is the whole canvas
          // ice thawing now lies wholly inside the cleared rect, its stroke's half-width and all
          const half = render.WIDTH[segs[o + 4]] / 2
          expect(Math.min(edge(segs[o], segs[o + 1]), edge(segs[o + 2], segs[o + 3])) - half).toBeGreaterThanOrEqual(px - 1e-6)
        }
      }
      prev = front
      if (s.w - 2 * front <= 0 || s.h - 2 * front <= 0) continue // the fog's own rect is still empty
      fogs++
      expect(gclear.mock.calls.length).toBe(g0 + 1)
      const g = gclear.mock.calls.at(-1)!
      expect(g[0]).toBeCloseTo(front, 6) // the fog is erased from the front inward, not all at once
      expect(g[2]).toBeCloseTo(s.w - 2 * front, 6)
    }
    expect(bands).toBeGreaterThan(20)
    expect(fogs).toBeGreaterThan(10)
    expect(s.cycle.phase).toBe('clear')
    expect(clears).toHaveBeenCalledTimes(1) // the end of the thaw empties the pane
  })
})
