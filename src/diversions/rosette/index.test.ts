import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error tsconfig.app exposes only vite/client types (responsive.test.ts precedent).
import { readFileSync } from 'node:fs'
import { harness, make2DContext, makeGLContext, type Mock2DContext } from '../../test-setup'
import rosette, { __setFctx, type RosetteState } from './index'
import { rosetteSchema, type RosetteConfig } from './schema'
import { recording, type Entry } from './__fixtures__/record'
import { drawMoireMask, maskBase } from './draw'
import { stepWeather, EFFECTS } from './weather'

// A pass-through spy, so the moiré test can read what each layer is drawn with.
vi.mock('./draw', async (orig) => {
  const real = await orig<typeof import('./draw')>()
  return { ...real, drawMoireMask: vi.fn(real.drawMoireMask) }
})

const SIZE = { width: 800, height: 600 }
type Ctx = WebGL2RenderingContext
type C2D = CanvasRenderingContext2D

function stubDpr(v: number) {
  Object.defineProperty(window, 'devicePixelRatio', { value: v, configurable: true })
}

function cfg(over: Partial<RosetteConfig> = {}): RosetteConfig {
  return { ...rosetteSchema.parse({ seed: 7 }), ...over }
}

function mount(c = cfg(), size = SIZE) {
  const gl = makeGLContext()
  const state = rosette.setup(gl as unknown as Ctx, c, size) as RosetteState
  const frame = (dt: number, t = 0) => rosette.frame(state, gl as unknown as Ctx, t, dt)
  const ctx = state.fctx as unknown as Mock2DContext
  return { ctx, gl, state, frame }
}

const fills = (ctx: Mock2DContext) => ctx.calls.filter((c) => c === 'fill').length

afterEach(() => {
  harness.reducedMotion = false
  stubDpr(1)
})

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

  it('applies every structural key in place (GL kept, world rebuilt) and every live one', () => {
    const structural: Partial<RosetteConfig>[] = [
      { motion: 'Settle' }, { motion: 'Breathe' }, { seed: 8 }, { minCopies: '6' }, { maxCopies: '18' },
      { shapes: { ...cfg().shapes, lancet: true } },
    ]
    for (const over of structural) {
      const { state } = mount()
      const fx = state.fx
      const world = state.world
      expect(rosette.update!(state, cfg(over), SIZE), JSON.stringify(over)).toBe(true)
      expect(state.fx).toBe(fx)
      expect(state.world).not.toBe(world)
      expect(state.world.mode).toBe(state.cfg.motion)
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
    // leaving Settle rebuilds in place
    const { state } = mount(cfg({ motion: 'Settle' }))
    expect(rosette.update!(state, cfg({ motion: 'Bloom' }), SIZE)).toBe(true)
    expect(state.world.mode).toBe('Bloom')
  })

  it('a layer-count edit outside Bloom rebuilds the world in place', () => {
    const { state } = mount(cfg({ motion: 'Breathe' }))
    const fx = state.fx
    expect(rosette.update!(state, cfg({ motion: 'Breathe', layers: 5 }), SIZE)).toBe(true)
    expect(state.fx).toBe(fx)
    expect(state.world.layers).toHaveLength(5)
    expect(state.world.mode).toBe('Breathe')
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
    rosette.resize!(state, { width: 400, height: 300 }, makeGLContext() as unknown as Ctx)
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

  it('a layer-count edit on the static flower rebuilds the static flower in place', () => {
    harness.reducedMotion = true
    const { state } = mount()
    expect(rosette.update!(state, cfg({ layers: 5 }), SIZE)).toBe(true)
    expect(state.reduce).toBe(true)
    expect(state.world.layers).toHaveLength(5)
    for (const L of state.world.layers) { expect(L.r).toBe(L.R); expect(L.alpha).toBe(1) }
  })

  it('setup is pure: strict mode double-setup yields equal worlds', () => {
    const a = mount().state.world
    const b = mount().state.world
    expect(b.layers.map((L) => [L.shape, L.n, L.rot0, L.p])).toEqual(a.layers.map((L) => [L.shape, L.n, L.rot0, L.p]))
  })

  it('snaps the centre to a device pixel at the real dpr', () => {
    stubDpr(1.5)
    const translates: number[][] = []
    const size = { width: 1499, height: 1051 } // device px
    const { state, frame } = mount(cfg(), size)
    const ctx = make2DContext()
    const proxy = new Proxy(ctx as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (prop === 'translate') return (x: number, y: number) => { translates.push([x, y]) }
        const v = target[prop as string]
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
      set(target, prop, value) { target[prop as string] = value; return true },
    }) as unknown as C2D
    __setFctx(state, proxy)
    frame(16.7)
    expect(translates.length).toBeGreaterThan(0)
    for (const [x, y] of translates) {
      expect(Number.isInteger(Math.round(x * 1.5 * 1e9) / 1e9)).toBe(true)
      expect(Number.isInteger(Math.round(y * 1.5 * 1e9) / 1e9)).toBe(true)
    }
  })

  it('clears the flower canvas and sets globalAlpha to 1 before the first layer', () => {
    const { state, frame } = mount()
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
        if (prop === 'clearRect' || prop === 'fill') {
          return (...a: unknown[]) => { seen.push(prop); return (v as (...x: unknown[]) => unknown).apply(target, a) }
        }
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    }) as unknown as C2D
    ;(ctx as unknown as { globalAlpha: number }).globalAlpha = 0.3
    __setFctx(state, proxy)
    frame(16.7)
    const clear = seen.indexOf('clearRect')
    const fill = seen.indexOf('fill')
    expect(clear).toBe(0)
    expect(fill).toBeGreaterThan(clear)
    expect(seen.slice(clear, fill)).toContain('alpha=1')
  })
})

describe('rosette on webgl', () => {
  const FIX = JSON.parse(
    (readFileSync as (p: string, e: string) => string)('src/diversions/rosette/__fixtures__/frame-calls.json', 'utf8'),
  ) as { size: { width: number; height: number }; dpr: number; dt: number[]; frames: Entry[][] }

  it('parity: at zero strength the flower canvas receives exactly the 2D piece\'s draw calls', () => {
    stubDpr(FIX.dpr)
    const device = { width: FIX.size.width * FIX.dpr, height: FIX.size.height * FIX.dpr }
    const { state, frame } = mount(cfg(), device)
    const log: Entry[] = []
    __setFctx(state, recording(make2DContext(), log) as unknown as C2D)
    FIX.dt.forEach((dt, i) => {
      log.length = 0
      frame(dt)
      // branch prelude: reset transform, clear, dpr transform, alpha 1 (no background fill)
      expect(log.slice(0, 4).map((e) => e[0])).toEqual(['setTransform', 'clearRect', 'setTransform', '=globalAlpha'])
      expect(log[2]).toEqual(['setTransform', 2, 0, 0, 2, 0, 0])
      // fixture prelude: alpha 1, background fillStyle, background fillRect
      expect(FIX.frames[i].slice(0, 3).map((e) => e[0])).toEqual(['=globalAlpha', '=fillStyle', 'fillRect'])
      expect(log.slice(4)).toEqual(FIX.frames[i].slice(3))
    })
  })

  it('units: RMAX is computed from CSS px at dpr 2 in setup, update and resize', () => {
    stubDpr(2)
    const device = { width: 1600, height: 1200 }
    const { state } = mount(cfg({ motion: 'Settle' }), device)
    const want = (size: number, w: number, h: number) => (size * Math.min(w / 2, h / 2)) / 2
    expect(state.world.RMAX).toBeCloseTo(want(state.cfg.size, 1600, 1200), 9)
    rosette.update!(state, cfg({ motion: 'Settle', size: 0.5 }), device)
    expect(state.world.RMAX).toBeCloseTo(want(0.5, 1600, 1200), 9)
    rosette.resize!(state, { width: 1000, height: 800 }, makeGLContext() as unknown as Ctx)
    expect(state.world.RMAX).toBeCloseTo(want(0.5, 1000, 800), 9)
    expect(state.flower.width).toBe(1000)
  })

  it('uploads the flower and draws to the screen every frame; teardown frees the GL side', () => {
    const { gl, state, frame } = mount()
    gl.calls.length = 0
    frame(16)
    expect(gl.calls.filter((c) => c === 'texImage2D')).toHaveLength(1)
    expect(gl.calls.filter((c) => c === 'drawArrays')).toHaveLength(1)
    rosette.teardown!(state)
    expect(gl.calls).toContain('deleteProgram')
    expect(gl.calls).toContain('deleteTexture')
    expect(state.flower.width).toBe(0)
  })
})

describe('rosette effects weather', () => {
  const all1 = { tracers: 1, fringe: 1, sheen: 1, moire: 1, stream: 1, glow: 1 }
  /** Run the weather (not the drawing) forward to the first moment some effect is fully on. */
  function untilSomethingHolds(state: RosetteState) {
    for (let i = 0; i < 6000 && !EFFECTS.some((e) => state.weather.lives[e].phase === 'hold'); i++) {
      stepWeather(state.weather, 0.1, state.wcfg)
    }
    expect(EFFECTS.some((e) => state.weather.lives[e].phase === 'hold')).toBe(true)
  }

  it('without float buffers the weather never starts tracers or stream (1 h)', () => {
    for (const over of [{ getExtension: () => null }, { checkFramebufferStatus: () => 0 }]) {
      const gl = Object.assign(makeGLContext(), over)
      const state = rosette.setup(gl as unknown as Ctx, cfg(), SIZE) as RosetteState
      expect(state.fx.float).toBe(false)
      for (let i = 0; i < 3600; i++) stepWeather(state.weather, 1, state.wcfg)
      expect(state.weather.lives.tracers.starts).toBe(0)
      expect(state.weather.lives.stream.starts).toBe(0)
      expect(state.weather.solos + state.weather.handoffs).toBeGreaterThan(10) // the other four ran
      rosette.update!(state, cfg({ effects: 'Fixed', ...all1 }), SIZE)
      rosette.frame(state, gl as unknown as Ctx, 0, 16)
      expect([state.st.tracers, state.st.stream, state.st.glow]).toEqual([0, 0, 1])
    }
  })

  it('a paused repaint after a Fixed edit shows the new cap and does not advance the weather', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 20; i++) frame(16)
    const { ticks, acc } = state.weather
    rosette.update!(state, cfg({ effects: 'Fixed', sheen: 0.5 }), SIZE)
    frame(0)
    expect(state.st.sheen).toBe(0.5)
    expect([state.weather.ticks, state.weather.acc]).toEqual([ticks, acc])
  })

  it('reduced motion: every strength is 0, Fixed included, until the first dt > 0 frame', () => {
    harness.reducedMotion = true
    const { state, frame } = mount(cfg({ effects: 'Fixed', ...all1 }))
    frame(0)
    expect(Object.values(state.st)).toEqual([0, 0, 0, 0, 0, 0])
    frame(16)
    expect(state.st).toEqual(all1)
  })

  it('every effects or structural edit keeps the same weather, with no strength jump', () => {
    const edits: Partial<RosetteConfig>[] = [
      { weatherPace: 2 }, { mostAtOnce: 5 }, { seed: 8 }, { motion: 'Settle' }, { motion: 'Breathe' },
      { minCopies: '6' }, { shapes: { ...cfg().shapes, lancet: true } }, { layers: 3 },
    ]
    for (const over of edits) {
      const { state, frame } = mount()
      untilSomethingHolds(state)
      frame(0)
      const before = { ...state.st }
      const w = state.weather
      expect(rosette.update!(state, cfg(over), SIZE), JSON.stringify(over)).toBe(true)
      frame(0)
      expect(state.weather, JSON.stringify(over)).toBe(w)
      expect(state.st, JSON.stringify(over)).toEqual(before)
    }
  })

  it('resize mid-weather: buffers dropped, canvas and dpr re-read, strengths unchanged', () => {
    const { state, frame, gl } = mount()
    untilSomethingHolds(state)
    frame(16)
    const before = { ...state.st }
    expect(Object.values(before).some((v) => v > 0)).toBe(true)
    stubDpr(2)
    rosette.resize!(state, { width: 1000, height: 700 }, gl as unknown as Ctx)
    expect([state.fx.tracers, state.fx.stream, state.fx.glow, state.fx.post]).toEqual([null, null, null, null])
    expect([state.flower.width, state.flower.height]).toEqual([1000, 700])
    expect(state.dpr).toBe(2)
    expect(state.cssSize).toEqual({ width: 500, height: 350 })
    frame(0)
    expect(state.st).toEqual(before)
  })

  it('teardown frees the GL side; a fresh setup starts with nothing on', () => {
    const { state, frame, gl } = mount()
    untilSomethingHolds(state)
    frame(16)
    expect(Object.values(state.st).some((v) => v > 0)).toBe(true)
    rosette.teardown!(state)
    expect(gl.calls).toContain('deleteProgram')
    const again = mount()
    again.frame(16)
    expect(Object.values(again.state.st)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it("moiré: each drawn moiré layer gets a slot with its angle, step, own swing and strength", () => {
    const { state, frame, gl } = mount(cfg({ effects: 'Fixed', ...all1, moire: 0.6 }))
    for (let i = 0; i < 40; i++) frame(16)
    const spy = vi.mocked(drawMoireMask)
    spy.mockClear()
    gl.calls.length = 0
    frame(16)
    // every layer goes into the mask in paint order: moiré layers by slot, the rest as cutters
    const drawn = spy.mock.calls.map((c) => [c[1], c[7]] as const)
    const moireLayers = drawn.filter(([, slot]) => slot >= 0)
    expect(moireLayers.length).toBeGreaterThan(0)
    expect(state.moire.count).toBe(moireLayers.length)
    moireLayers.forEach(([L, slot], i) => {
      expect(slot).toBe(i)
      expect(L.serial % 3).toBe(1)
      const o = slot * 8
      expect(state.moire.slots[o]).toBeCloseTo(maskBase(L, 0), 5)
      expect(state.moire.slots[o + 1]).toBeCloseTo(maskBase(L, 1), 5)
      expect(state.moire.slots[o + 2]).toBeCloseTo((2 * Math.PI) / L.n, 6)
      expect(state.moire.slots[o + 3]).toBeCloseTo(0.035 + 0.03 * Math.sin(0.12 * state.clock + L.phase), 6)
      expect(state.moire.slots[o + 4]).toBeCloseTo(0.55 * 0.9 * 0.6 * L.alpha, 6)
    })
    expect(drawn.filter(([, slot]) => slot < 0).every(([L]) => L.serial % 3 !== 1)).toBe(true)
    expect(gl.calls.filter((c) => c === 'texImage2D' || c === 'texSubImage2D')).toHaveLength(2) // flower + mask
  })

  it('Tempo scales the effect clock (sheen drift, moiré swing) like everything else', () => {
    const one = mount(cfg({ tempo: 1 }))
    const two = mount(cfg({ tempo: 2 }))
    for (let i = 0; i < 10; i++) { one.frame(16); two.frame(16) }
    expect(one.state.clock).toBeCloseTo(0.16, 9)
    expect(two.state.clock).toBeCloseTo(0.32, 9)
    expect(one.state.u.phase).toBe(one.state.clock)
  })

  it('moiré going to 0 drops the mask canvas; coming back makes a fresh one', () => {
    const { state, frame } = mount(cfg({ effects: 'Fixed', ...all1, moire: 1 }))
    frame(16)
    const first = state.mask
    expect(first).not.toBe(null)
    rosette.update!(state, cfg({ effects: 'Fixed', ...all1, moire: 0 }), SIZE)
    frame(16)
    expect(state.mask).toBe(null)
    expect(first!.width).toBe(0)
    rosette.update!(state, cfg({ effects: 'Fixed', ...all1, moire: 1 }), SIZE)
    frame(16)
    expect(state.mask).not.toBe(null)
    expect(state.mask!.width).toBe(state.flower.width)
  })

  it('moiré on but no moiré layer in the world: no mask, no mask work, flower upload only (#425)', () => {
    const { state, frame, gl } = mount(cfg({ effects: 'Fixed', ...all1, moire: 1 }))
    frame(16)
    expect(state.mask).not.toBe(null)
    const first = state.mask!
    // serial % 3 === 1 marks a moiré layer; move every layer off it
    for (const L of state.world.layers) if (L.serial % 3 === 1) L.serial += 1
    const spy = vi.mocked(drawMoireMask)
    spy.mockClear()
    gl.calls.length = 0
    frame(16)
    expect(spy).not.toHaveBeenCalled()
    expect(state.mask).toBe(null)
    expect(first.width).toBe(0)
    expect(state.moire.count).toBe(0)
    // that frame also shrank the GL mask to one texel; from here on only the flower uploads
    gl.calls.length = 0
    frame(16)
    expect(spy).not.toHaveBeenCalled()
    expect(gl.calls.filter((c) => c === 'texImage2D' || c === 'texSubImage2D')).toHaveLength(1)
  })

  it('moiré at 0 paints no mask and uploads only the flower', () => {
    const { state, frame, gl } = mount(cfg({ effects: 'Fixed', ...all1, moire: 0 }))
    frame(16) // the first frame also allocates the effect buffers
    const spy = vi.mocked(drawMoireMask)
    spy.mockClear()
    gl.calls.length = 0
    frame(16)
    expect(spy).not.toHaveBeenCalled()
    expect(state.mask).toBe(null)
    expect(gl.calls.filter((c) => c === 'texImage2D' || c === 'texSubImage2D')).toHaveLength(1)
  })
})
