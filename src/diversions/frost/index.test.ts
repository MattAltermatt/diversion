import { afterEach, describe, expect, it, vi } from 'vitest'
import { harness, make2DContext } from '../../test-setup'
import frost, { REDUCED_TICKS, TICK_US, type FrostState } from './index'
import { STRIDE } from './growth'
import * as render from './render'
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

  it('redraws the ice when its colour changes', () => {
    const { s, ctx } = boot()
    for (let i = 0; i < 300; i++) frost.frame(s, ctx, 0, 16.667)
    const spy = vi.spyOn(render, 'redrawAll')
    frost.update!(s, { ...s.cfg, colors: { frost: '#ffeedd' } }, SIZE)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('keeps the frost through a resize and restarts on a rotation', () => {
    const { s, ctx } = boot()
    for (let i = 0; i < 300; i++) frost.frame(s, ctx, 0, 16.667)
    const n = s.g.segN
    frost.resize!(s, { width: 900, height: 620 }, ctx)
    frost.frame(s, ctx, 0, 0)
    expect(s.w).toBe(900)
    expect(s.g.segN).toBe(n)
    expect(s.cycle.night).toBe(1)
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

  it('reduced motion grows a pane in setup and holds it with no thaw', () => {
    harness.reducedMotion = true
    const { s, ctx } = boot(cfg(), { width: 400, height: 300 })
    expect(s.cycle.phase).toBe('hold')
    expect(s.g.segN).toBeGreaterThan(0)
    expect(s.ticks).toBeLessThanOrEqual(REDUCED_TICKS)
    for (let i = 0; i < 600 * 20; i++) frost.frame(s, ctx, 0, 50)
    expect(s.cycle.phase).toBe('hold')
  })
})
