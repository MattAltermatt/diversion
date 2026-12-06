import { afterEach, describe, expect, it } from 'vitest'
import { harness, make2DContext, type Mock2DContext } from '../../test-setup'
import rosette, { type RosetteState } from './index'
import { rosetteSchema, type RosetteConfig } from './schema'

const SIZE = { width: 800, height: 600 }
type Ctx = CanvasRenderingContext2D

function cfg(over: Partial<RosetteConfig> = {}): RosetteConfig {
  return { ...rosetteSchema.parse({ seed: 7 }), ...over }
}

function mount(c = cfg(), size = SIZE) {
  const ctx = make2DContext()
  const state = rosette.setup(ctx as unknown as Ctx, c, size) as RosetteState
  const frame = (dt: number, t = 0) => rosette.frame(state, ctx as unknown as Ctx, t, dt)
  return { ctx, state, frame }
}

const fills = (ctx: Mock2DContext) => ctx.calls.filter((c) => c === 'fill').length

afterEach(() => { harness.reducedMotion = false })

describe('rosette lifecycle', () => {
  it('dt is milliseconds: one 16.7 ms frame at tempo 1 advances a Bloom layer by 0.0167/life', () => {
    const { state, frame } = mount()
    const L = state.world.layers[0]
    const before = L.p
    frame(16.7)
    expect(L.p - before).toBeCloseTo(0.0167 / state.cfg.life, 9)
  })

  it('tempo integrates: a tempo edit changes the next step, not where layers already are', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16.7)
    const L = state.world.layers[1]
    const p0 = L.p
    const ang0 = L.ang
    expect(rosette.update!(state, cfg({ tempo: 2.5 }), SIZE)).toBe(true)
    expect(L.p).toBe(p0) // the edit alone moves nothing
    expect(L.ang).toBe(ang0)
    // A large framework t: a `t * tempo` implementation would land far away.
    frame(16.7, 10_000)
    expect(L.p - p0).toBeCloseTo((0.0167 * 2.5) / state.cfg.life, 9)
  })

  it('spin integrates: an edit moves no layer, the next step turns at the new rate', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16.7)
    const L = state.world.layers[2]
    const a0 = L.ang
    rosette.update!(state, cfg({ spin: 3 }), SIZE)
    expect(L.ang).toBe(a0)
    frame(16.7)
    expect(L.ang - a0).toBeCloseTo(0.0167 * L.spin * 3, 9)
  })

  it('returns false for every structural key and true for live ones', () => {
    const structural: Partial<RosetteConfig>[] = [
      { motion: 'Settle' }, { seed: 8 }, { minCopies: '6' }, { maxCopies: '18' },
      { shapes: { ...cfg().shapes, lancet: true } },
    ]
    for (const over of structural) {
      const { state } = mount()
      expect(rosette.update!(state, cfg(over), SIZE), JSON.stringify(over)).toBe(false)
    }
    const live: Partial<RosetteConfig>[] = [
      { palette: ['#ffffff', '#000000'] }, { background: '#101010' }, { spin: 2 }, { width: 1.4 },
      { size: 0.7 }, { life: 80 }, { hold: 3 }, { outline: false }, { tempo: 0.5 }, { layers: 12 },
    ]
    for (const over of live) {
      const { state } = mount()
      expect(rosette.update!(state, cfg(over), SIZE), JSON.stringify(over)).toBe(true)
    }
  })

  it('a live colour, outline or width edit reaches what is drawn', () => {
    for (const over of [{ palette: ['#ffffff', '#000000'] }, { background: '#204060' }, { outline: false }, { width: 1.4 }]) {
      const { state } = mount()
      const before = JSON.stringify(state.look)
      rosette.update!(state, cfg(over), SIZE)
      expect(JSON.stringify(state.look), JSON.stringify(over)).not.toBe(before)
    }
  })

  it('a structural edit in Settle shows the edited set whole and carries on from Hold', () => {
    for (const over of [{ layers: 5 }, { shapes: { ...cfg().shapes, lancet: true } }, { maxCopies: '12' as const }]) {
      const { state, frame } = mount(cfg({ motion: 'Settle' }))
      frame(16.7)
      expect(rosette.update!(state, cfg({ motion: 'Settle', ...over }), SIZE), JSON.stringify(over)).toBe(true)
      expect(state.world.stage).toBe('hold')
      expect(state.world.layers).toHaveLength(state.cfg.layers)
      for (const L of state.world.layers) { expect(L.r).toBe(L.R); expect(L.alpha).toBe(1) }
      frame(16.7) // and the cycle carries on: still whole while holding
      for (const L of state.world.layers) expect(L.alpha).toBe(1)
    }
    // leaving Settle is still a rebuild
    const { state } = mount(cfg({ motion: 'Settle' }))
    expect(rosette.update!(state, cfg({ motion: 'Bloom' }), SIZE)).toBe(false)
  })

  it('a layer-count edit outside Bloom rebuilds', () => {
    const { state } = mount(cfg({ motion: 'Breathe' }))
    expect(rosette.update!(state, cfg({ motion: 'Breathe', layers: 5 }), SIZE)).toBe(false)
  })

  it('a size edit in Settle rescales every target radius', () => {
    const { state } = mount(cfg({ motion: 'Settle' }))
    const R0 = state.world.layers.map((L) => L.R)
    rosette.update!(state, cfg({ motion: 'Settle', size: 0.475 }), SIZE)
    state.world.layers.forEach((L, i) => expect(L.R).toBeCloseTo(R0[i] / 2, 9))
  })

  it('a resize keeps the flower and rescales it', () => {
    const { state } = mount()
    const n = state.world.layers.length
    rosette.resize!(state, { width: 400, height: 300 }, make2DContext() as unknown as Ctx)
    expect(state.world.layers.length).toBe(n)
    expect(state.world.RMAX).toBeCloseTo((0.95 * 300) / 2, 9)
  })

  it('reduced motion paints a whole, still flower; ▶ starts the motion', () => {
    harness.reducedMotion = true
    const { ctx, state, frame } = mount()
    expect(state.reduce).toBe(true)
    frame(0)
    const first = fills(ctx)
    expect(state.world.layers).toHaveLength(state.cfg.layers)
    for (const L of state.world.layers) {
      expect(L.r).toBe(L.R)
      expect(L.alpha).toBe(1)
      expect(L.ang).toBe(L.rot0)
    }
    frame(0)
    expect(fills(ctx)).toBe(2 * first) // the same picture again, nothing advanced
    frame(16.7)
    expect(state.reduce).toBe(false)
    expect(state.world.mode).toBe('Bloom')
  })

  it('a layer-count edit on the static flower rebuilds even in Bloom', () => {
    harness.reducedMotion = true
    const { state } = mount()
    expect(rosette.update!(state, cfg({ layers: 5 }), SIZE)).toBe(false)
  })

  it('setup is pure: strict mode double-setup yields equal worlds', () => {
    const a = mount().state.world
    const b = mount().state.world
    expect(b.layers.map((L) => [L.shape, L.n, L.rot0, L.p])).toEqual(a.layers.map((L) => [L.shape, L.n, L.rot0, L.p]))
  })

  it('snaps the centre to a device pixel using the real transform scale', () => {
    const ctx = make2DContext()
    const translates: number[][] = []
    const proxy = new Proxy(ctx as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (prop === 'getTransform') return () => ({ a: 1.5, b: 0, c: 0, d: 1.5, e: 0, f: 0 })
        if (prop === 'translate') return (x: number, y: number) => { translates.push([x, y]) }
        const v = target[prop as string]
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
      set(target, prop, value) { target[prop as string] = value; return true },
    }) as unknown as Ctx
    const size = { width: 999, height: 701 }
    const state = rosette.setup(proxy, cfg(), size) as RosetteState
    rosette.frame(state, proxy, 0, 16.7)
    expect(translates.length).toBeGreaterThan(0)
    for (const [x, y] of translates) {
      expect(Number.isInteger(Math.round(x * 1.5 * 1e9) / 1e9)).toBe(true)
      expect(Number.isInteger(Math.round(y * 1.5 * 1e9) / 1e9)).toBe(true)
    }
  })

  it('sets globalAlpha to 1 before the background fill', () => {
    const ctx = make2DContext()
    const seen: string[] = []
    const proxy = new Proxy(ctx as unknown as Record<string, unknown>, {
      set(target, prop, value) {
        if (prop === 'globalAlpha') seen.push(`alpha=${value}`)
        target[prop as string] = value
        return true
      },
      get(target, prop) {
        const v = target[prop as string]
        if (prop === 'fillRect') return (...a: unknown[]) => { seen.push('fillRect'); return (v as (...x: unknown[]) => unknown).apply(target, a) }
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    }) as unknown as Ctx
    ;(ctx as unknown as { globalAlpha: number }).globalAlpha = 0.3
    const state = rosette.setup(proxy, cfg(), SIZE) as RosetteState
    rosette.frame(state, proxy, 0, 16.7)
    const i = seen.indexOf('fillRect')
    expect(i).toBeGreaterThan(0)
    expect(seen[i - 1]).toBe('alpha=1')
  })
})
