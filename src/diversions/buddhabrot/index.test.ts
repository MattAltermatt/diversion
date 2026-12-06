import { afterEach, describe, expect, it } from 'vitest'
import { harness, make2DContext, type Mock2DContext } from '../../test-setup'
import buddhabrot, { MASK_INNER, REDUCED_N, REDUCED_SAMPLES, type BuddhabrotState } from './index'
import { buddhabrotSchema, type BuddhabrotConfig } from './schema'
import { effectiveCycleMs, resolutionFor, samplesPerMs, TONE_INTERVAL_MS } from './pace'

// 256×256 CSS px at DPR 1 derives n = 256, the smallest resolution: fast and the cap never binds.
const SIZE = { width: 256, height: 256 }

function cfg(over: Partial<BuddhabrotConfig> = {}): BuddhabrotConfig {
  return { ...buddhabrotSchema.parse({ seed: 7 }), ...over }
}

function mount(c = cfg(), size = SIZE) {
  const ctx = make2DContext()
  const state = buddhabrot.setup(ctx as unknown as CanvasRenderingContext2D, c, size) as BuddhabrotState
  const frame = (dt: number) => buddhabrot.frame(state, ctx as unknown as CanvasRenderingContext2D, 0, dt)
  return { ctx, state, frame }
}

const calls = (c: CanvasRenderingContext2D) => (c as unknown as Mock2DContext).calls
const count = (c: CanvasRenderingContext2D, name: string) => calls(c).filter((x) => x === name).length

function isBackground(state: BuddhabrotState): boolean {
  const d = state.imageData.data
  const [r, g, b] = state.look.bg
  for (let i = 0; i < d.length; i += 4) if (d[i] !== r || d[i + 1] !== g || d[i + 2] !== b) return false
  return true
}

afterEach(() => { harness.reducedMotion = false })

describe('buddhabrot lifecycle', () => {
  it('derives n = 256 at this size and draws within 5 frames', () => {
    const { ctx, state, frame } = mount()
    expect(state.n).toBe(256)
    for (let i = 0; i < 5; i++) frame(16)
    expect(calls(ctx)).toContain('drawImage')
    expect(state.sampler.samples).toBeGreaterThan(0)
  })

  it('paces in absolute dt: one second of frames draws one second of samples', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 40; i++) frame(25)
    const want = 1000 * samplesPerMs(state.cfg, 256)
    expect(Math.abs(state.sampler.samples - want)).toBeLessThanOrEqual(1)
  })

  it('splitting dt dyadically changes nothing', () => {
    const a = mount(), b = mount()
    for (let i = 0; i < 32; i++) a.frame(32)
    for (let i = 0; i < 128; i++) b.frame(8)
    expect(b.state.sampler.samples).toBe(a.state.sampler.samples)
    for (let k = 0; k < 3; k++) expect(b.state.sampler.h[k]).toEqual(a.state.sampler.h[k])
  })

  it('only a seed change asks for a restart', () => {
    const { state } = mount()
    expect(buddhabrot.update!(state, cfg({ seed: 8 }), SIZE)).toBe(false)
    expect(buddhabrot.update!(state, cfg({ gamma: 0.8 }), SIZE)).toBe(true)
    expect(buddhabrot.update!(state, cfg({ longOrbit: 6000 }), SIZE)).toBe(true)
    expect(buddhabrot.update!(state, cfg({ motion: 'Turn' }), SIZE)).toBe(true)
  })

  it('an orbit change starts a new exposure under a snapshot, without setup', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16)
    expect(isBackground(state)).toBe(false) // a tone job has landed
    const k = state.exposure
    buddhabrot.update!(state, cfg({ longOrbit: 6000 }), SIZE)
    expect(state.exposure).toBe(k + 1)
    expect(state.snapAlpha).toBe(1)
    expect(state.sampler.samples).toBe(0)
    expect(state.sampler.bands[0]).toBe(6000)
    expect(state.snapFadeMs).toBe(1_500) // an edit stays quick
    frame(16)
    expect(isBackground(state)).toBe(true)
  })

  it('a second orbit change keeps the original picture in the snapshot', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16)
    buddhabrot.update!(state, cfg({ longOrbit: 6000 }), SIZE)
    const first = state.snap.ctx
    // The first snapshot had nothing fading: it copies only the image.
    expect(count(first, 'drawImage')).toBe(1)
    frame(16)
    expect(state.snapAlpha).toBeGreaterThan(0)
    const fading = state.snap.canvas
    // The second composites what draw() shows: the (near-blank) image, then the fading
    // snapshot over it — so the original picture survives a drag. Record the sources.
    const sources: unknown[] = []
    const target = state.scratch.ctx as unknown as { drawImage: (...a: unknown[]) => void }
    const orig = target.drawImage.bind(target)
    target.drawImage = (...a: unknown[]) => { sources.push(a[0]); orig(...a) }
    const image = state.image.canvas
    buddhabrot.update!(state, cfg({ longOrbit: 6100 }), SIZE)
    expect(sources).toHaveLength(2)
    expect(sources[0]).toBe(image)
    expect(sources[1]).toBe(fading)
    expect(state.scratch.canvas).toBe(fading)
  })

  it('cycle end starts a new exposure the same way', () => {
    const { state, frame } = mount(cfg({ cycle: 2, reveal: 0.5 }))
    for (let i = 0; i < 30; i++) frame(16)
    state.ageMs = effectiveCycleMs(state.cfg) - 1
    const k = state.exposure
    frame(16)
    expect(state.exposure).toBe(k + 1)
    expect(state.snapAlpha).toBe(1)
    expect(state.snapFadeMs).toBe(12_000)
  })

  it('never cycles at the ∞ setting', () => {
    const { state, frame } = mount(cfg({ cycle: 60 }))
    state.ageMs = 1e12
    frame(16)
    expect(state.exposure).toBe(0)
  })

  it('leaves globalAlpha at 1 during a snapshot fade, and sets it before every draw', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 20; i++) frame(16)
    buddhabrot.update!(state, cfg({ midOrbit: 600 }), SIZE)
    frame(16)
    expect(state.snapAlpha).toBeGreaterThan(0)
    expect(state.snapAlpha).toBeLessThan(1)

    const seen: string[] = []
    const drawn: unknown[] = []
    const base = make2DContext()
    const proxy = new Proxy(base as unknown as Record<string, unknown>, {
      set(target, prop, value) {
        if (prop === 'globalAlpha') seen.push('alpha')
        ;(target as Record<string | symbol, unknown>)[prop] = value
        return true
      },
      get(target, prop) {
        const v = (target as Record<string | symbol, unknown>)[prop]
        if (typeof v === 'function' && (prop === 'fillRect' || prop === 'drawImage')) {
          return (...args: unknown[]) => {
            seen.push(String(prop))
            if (prop === 'drawImage') drawn.push(args[0])
            return (v as (...a: unknown[]) => unknown).apply(target, args) }
        }
        return v
      },
    }) as unknown as CanvasRenderingContext2D
    buddhabrot.frame(state, proxy, 0, 16)
    expect(proxy.globalAlpha).toBe(1)
    // The opaque new exposure goes under the fading snapshot; the other order is a hard cut.
    expect(drawn).toHaveLength(2)
    expect(drawn[0]).toBe(state.image.canvas)
    expect(drawn[1]).toBe(state.snap.canvas)
    const draws = seen.filter((x) => x !== 'alpha')
    expect(draws.filter((x) => x === 'drawImage').length).toBe(2) // snapshot + image
    // Background, then the round edge mask over both images.
    expect(draws).toEqual(['fillRect', 'drawImage', 'drawImage', 'fillRect'])
    seen.forEach((x, i) => { if (x !== 'alpha') expect(seen[i - 1]).toBe('alpha') })
  })

  it('a static repaint with nothing dirty neither samples nor tones', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16)
    const samples = state.sampler.samples
    const puts = count(state.image.ctx, 'putImageData')
    const pixels = state.imageData.data.slice()
    state.owed = 100 // a banked debt must still wait for real time
    frame(0)
    expect(state.sampler.samples).toBe(samples)
    expect(count(state.image.ctx, 'putImageData')).toBe(puts)
    expect(state.imageData.data).toEqual(pixels)
  })

  it('a look change re-tones the whole image on the next frame, even paused', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16)
    const puts = count(state.image.ctx, 'putImageData')
    const before = state.imageData.data.slice()
    buddhabrot.update!(state, cfg({ gamma: 1.2 }), SIZE)
    expect(state.dirty).toBe(true)
    frame(0)
    expect(state.dirty).toBe(false)
    expect(state.levels!.gamma).toBe(1.2) // a tone knob re-levels, even paused
    expect(count(state.image.ctx, 'putImageData')).toBe(puts + 1)
    expect(state.imageData.data).not.toEqual(before)
  })

  it('tones on the piece clock, a slice at a time, and puts only whole images', () => {
    const { state, frame } = mount()
    let t = 0
    while (t < TONE_INTERVAL_MS - 16) { frame(16); t += 16 }
    expect(count(state.image.ctx, 'putImageData')).toBe(0) // setup fills by fillRect
    frame(16); frame(16)
    expect(count(state.image.ctx, 'putImageData')).toBe(1) // n=256 is one slice
    expect(isBackground(state)).toBe(false)
  })

  it('caps DPR at the host\'s 2: no sampling past the backing store', () => {
    const was = window.devicePixelRatio
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true })
    try {
      const { state } = mount(cfg(), { width: 400, height: 400 })
      expect(state.n).toBe(resolutionFor(400, 400, 2))
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { value: was, configurable: true })
    }
  })

  it('teardown frees the backing stores', () => {
    const { state } = mount()
    buddhabrot.teardown!(state)
    expect(state.image.canvas.width).toBe(0)
    expect(state.snap.canvas.width).toBe(0)
    expect(state.scratch.canvas.width).toBe(0)
  })

  it('a small resize keeps the exposure', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 10; i++) frame(16)
    const samples = state.sampler.samples
    buddhabrot.resize!(state, { width: 300, height: 280 }, make2DContext() as unknown as CanvasRenderingContext2D)
    expect(state.sampler.samples).toBe(samples)
    expect(state.w).toBe(300)
    expect(state.exposure).toBe(0)
  })

  it('a large resize starts a sharper exposure under a fading snapshot', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 10; i++) frame(16)
    buddhabrot.resize!(state, { width: 800, height: 600 }, make2DContext() as unknown as CanvasRenderingContext2D)
    expect(state.exposure).toBe(1)
    expect(state.n).toBeGreaterThan(256 * 1.25)
    expect(state.snapAlpha).toBe(1)
    expect(state.snapFadeMs).toBe(12_000) // the slow dissolve, not the edit fade
  })

  it('draws the round edge mask from MASK_INNER of the half-side to the edge, clear inside', () => {
    const { state, frame } = mount()
    frame(16)
    const args: number[][] = []
    const stops: [number, string][] = []
    const base = make2DContext()
    const ctx = new Proxy(base as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (prop === 'createRadialGradient') {
          return (...a: number[]) => {
            args.push(a)
            return { addColorStop: (o: number, c: string) => { stops.push([o, c]) } }
          }
        }
        return (target as Record<string | symbol, unknown>)[prop]
      },
      set(target, prop, value) { (target as Record<string | symbol, unknown>)[prop] = value; return true },
    }) as unknown as CanvasRenderingContext2D
    state.mask = undefined
    buddhabrot.frame(state, ctx, 0, 0)
    const side = Math.min(state.w, state.h)
    expect(args).toEqual([[0, 0, (MASK_INNER * side) / 2, 0, 0, side / 2]])
    expect(MASK_INNER).toBeGreaterThanOrEqual(0.969) // the spike tip at Re = −2
    expect(stops[0][0]).toBe(0)
    expect(stops[0][1]).toMatch(/,0\)$/) // transparent at the inner radius
    expect(stops[1][0]).toBe(1)
  })

  it('halves the counts through the frame loop before a Uint32 could wrap', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 5; i++) frame(16)
    state.sampler.h[0][123] = 2 ** 31
    let t = 0
    while (t < TONE_INTERVAL_MS + 32) { frame(16); t += 16 }
    expect(state.sampler.h[0][123]).toBeLessThan(2 ** 31)
  })

  it('clamps the owed debt to a few frames of quota', () => {
    const { state, frame } = mount()
    state.owed = 1e12
    frame(16)
    const spm = samplesPerMs(state.cfg, state.n)
    expect(state.owed).toBeLessThanOrEqual(3 * (1000 / 60) * spm + 1)
  })

  it('a two-slice tone job puts nothing until it completes — never a wipe', () => {
    const { state, frame } = mount(cfg(), { width: 512, height: 512 })
    expect(state.n).toBe(512)
    let t = 0
    let puts = count(state.image.ctx, 'putImageData')
    while (state.job < 0) {
      puts = count(state.image.ctx, 'putImageData')
      frame(16); t += 16; expect(t).toBeLessThan(2000)
    }
    expect(state.job).toBeGreaterThan(0) // first slice toned, job still running
    expect(count(state.image.ctx, 'putImageData')).toBe(puts) // ...and nothing shown yet
    expect(isBackground(state)).toBe(false)
    frame(16)
    expect(state.job).toBe(-1)
    expect(count(state.image.ctx, 'putImageData')).toBe(puts + 1)
  })

  it('a colour edit re-tones without re-levelling; a tone-knob edit re-levels', () => {
    const { state, frame } = mount()
    for (let i = 0; i < 30; i++) frame(16)
    frame(0)
    buddhabrot.update!(state, cfg({ palette: ['#000000', '#ffffff'] }), SIZE)
    expect(state.dirty).toBe(true)
    expect(state.relevel).toBe(false)
    const levels = state.levels
    frame(0)
    expect(state.levels).toBe(levels)
    buddhabrot.update!(state, cfg({ palette: ['#000000', '#ffffff'], develop: false }), SIZE)
    expect(state.dirty).toBe(true)
    expect(state.relevel).toBe(true)
  })

  it('advances the motion pose from the chosen motion', () => {
    const { state, frame } = mount(cfg({ motion: 'Turn' }))
    for (let i = 0; i < 30; i++) frame(16)
    expect(state.pose.angle).not.toBe(0)
    const still = mount(cfg({ motion: 'Still' }))
    for (let i = 0; i < 30; i++) still.frame(16)
    expect(still.state.pose).toEqual({ angle: 0, scale: 1 })
  })

  it('reduced motion: a fixed pre-sample at n=256, toned, and no fading snapshot', () => {
    harness.reducedMotion = true
    const { state } = mount()
    expect(state.reduceMotion).toBe(true)
    expect(state.n).toBe(REDUCED_N)
    expect(state.sampler.samples).toBe(REDUCED_SAMPLES)
    expect(isBackground(state)).toBe(false)
    buddhabrot.update!(state, cfg({ longOrbit: 6000 }), SIZE)
    expect(state.snapAlpha).toBe(0)
    expect(state.sampler.samples).toBe(REDUCED_SAMPLES)
  })

  it('reduced motion: pressing play (a dt > 0 tick) opts into full motion and resolution', () => {
    harness.reducedMotion = true
    const { state, frame } = mount(cfg({ motion: 'Turn' }), { width: 512, height: 512 })
    expect(state.n).toBe(REDUCED_N)
    frame(0) // the host's one reduced-motion paint
    expect(state.reduceMotion).toBe(true)
    frame(16)
    expect(state.reduceMotion).toBe(false)
    expect(state.n).toBe(512)
    expect(state.snapAlpha).toBeGreaterThan(0.9) // cross-fades from the frozen frame
    expect(state.snapFadeMs).toBe(12_000)
    for (let i = 0; i < 10; i++) frame(16)
    expect(state.pose.angle).not.toBe(0)
  })
})
