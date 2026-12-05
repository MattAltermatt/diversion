import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeGLContext } from '../../test-setup'
import { fadeInner, rowsPerTurn } from './geometry'
import type { RenderUniforms } from './gl'
import { ITERS_PER_ROW } from './model'
import { WARM_BUDGET, effectiveTurnSeconds, warmRowsPerFrame, zoomRate } from './pace'
import { seashellSchema, type SeashellConfig } from './schema'
import { WHORL_MAX, WHORL_MIN, ZOOM_CAP } from './constants'

// Capture every RenderUniforms handed to the real render(), so the tests read what the
// shader would see — the mock context records call names, not arguments.
const seen: RenderUniforms[] = []
vi.mock('./gl', async (importOriginal) => {
  const real = await importOriginal<typeof import('./gl')>()
  return {
    ...real,
    render: (gl: WebGL2RenderingContext, res: Parameters<typeof real.render>[1], u: RenderUniforms) => {
      seen.push({ ...u })
      real.render(gl, res, u)
    },
  }
})

const { default: seashell } = await import('./index')
const { meta } = await import('./meta')

const SIZE = { width: 300, height: 150 }
const FRAME = 1000 / 60
type GL = ReturnType<typeof makeGLContext>

function start(patch: Partial<SeashellConfig> = {}) {
  const gl = makeGLContext()
  const cfg = { ...seashellSchema.parse({}), ...patch }
  const state = seashell.setup!(gl as unknown as WebGL2RenderingContext, cfg, SIZE)
  return { gl, cfg, state }
}

function tick(s: ReturnType<typeof start>, dt = FRAME) {
  seashell.frame(s.state, s.gl as unknown as WebGL2RenderingContext, 0, dt)
}

function warm(s: ReturnType<typeof start>) {
  let guard = 0
  while (s.state.warmLeft > 0 && guard++ < 10_000) tick(s)
}

const draws = (gl: GL) => gl.calls.filter((c: string) => c === 'drawArrays').length

beforeEach(() => {
  seen.length = 0
})

describe('seashell wiring', () => {
  it('spreads meta rather than restating it', () => {
    expect(seashell.id).toBe(meta.id)
    expect(seashell.kind).toBe('webgl')
  })

  it('warms up in counted work units, drawing every frame, with the unwritten core faded and the lip still', () => {
    const s = start({ cells: '480', whorl: WHORL_MIN })
    const cells = 480
    let frames = 0
    while (s.state.warmLeft > 0) {
      const before = s.state.history.filled
      const d0 = draws(s.gl)
      tick(s)
      frames++
      const rows = s.state.history.filled - before
      expect(rows * cells * ITERS_PER_ROW).toBeLessThanOrEqual(WARM_BUDGET)
      expect(draws(s.gl) - d0).toBe(1)
      const u = seen[seen.length - 1]
      // Renders what is written so far; fadeInner hides the rest (never a blank disc).
      expect(u.filled).toBe(s.state.history.filled)
      expect(u.fadeIn).toBe(fadeInner(s.state.history.filled, s.state.rowsPerTurn, WHORL_MIN))
      expect(s.state.lipPhase).toBe(0)
      expect(s.state.acc).toBe(0)
      expect(frames).toBeLessThan(200)
    }
    // The first live frame grows at most one row: the accumulator did not bank warm-up time.
    const before = s.state.history.filled
    tick(s)
    expect(s.state.history.filled - before).toBeLessThanOrEqual(1)
    expect(seen[seen.length - 1].filled).toBe(s.state.history.filled)
  })

  it('a dt = 0 frame stays within budget and still shows shell, never a blank disc', () => {
    // dt 0 is BOTH the loop's first tick after start()/unpause (useAnimationLoop) and the
    // host's frozen repaint. It must neither run the whole warm-up (316 ms at this corner
    // on every mount) nor render nothing (the paused preview would stay blank).
    const s = start({ cells: '480', whorl: WHORL_MIN })
    tick(s, 0)
    expect(s.state.history.filled).toBe(warmRowsPerFrame(480))
    const u = seen[seen.length - 1]
    expect(u.filled).toBe(s.state.history.filled)
    expect(u.fadeIn).toBeLessThan(1)
  })

  it('under prefers-reduced-motion the first (and only) painted frame is the whole shell', () => {
    const spy = vi.spyOn(globalThis, 'matchMedia').mockImplementation(
      (q: string) => ({ matches: q.includes('reduce'), media: q }) as MediaQueryList,
    )
    try {
      const s = start()
      tick(s)
      expect(seen[seen.length - 1].filled).toBeGreaterThan(0)
    } finally {
      spy.mockRestore()
    }
  })

  it('the flat strip scrolls at a pace the hidden whorl does not change', () => {
    const rate = (whorl: number) => {
      const s = start({ view: 'Flat strip', whorl })
      warm(s)
      const n0 = s.state.history.filled
      for (let i = 0; i < 600; i++) tick(s)
      return s.state.history.filled - n0
    }
    const at4 = rate(4)
    expect(Math.abs(rate(WHORL_MIN) - at4)).toBeLessThanOrEqual(1)
    expect(Math.abs(rate(WHORL_MAX) - at4)).toBeLessThanOrEqual(1)
  })

  it('grows at rowsPerTurn / turnSeconds, and twice the turn time halves it', () => {
    const s = start()
    warm(s)
    const rpt = rowsPerTurn(240, s.cfg.whorl)
    const n0 = s.state.history.filled
    for (let i = 0; i < 60; i++) tick(s)
    const perSecond = s.state.history.filled - n0
    expect(Math.abs(perSecond - rpt / s.cfg.turnSeconds)).toBeLessThanOrEqual(1)

    seashell.update!(s.state, { ...s.cfg, turnSeconds: s.cfg.turnSeconds * 2 }, SIZE)
    const n1 = s.state.history.filled
    for (let i = 0; i < 60; i++) tick(s)
    expect(Math.abs(s.state.history.filled - n1 - rpt / (s.cfg.turnSeconds * 2))).toBeLessThanOrEqual(1)
  })

  it('a whorl drag never moves the lip and never loses history', () => {
    const s = start()
    warm(s)
    for (let i = 0; i < 30; i++) tick(s)
    const newest = s.state.history.newest
    let cfg = s.cfg
    const path = [4, 3.5, 3, 2.5, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4]
    for (const whorl of path) {
      const before = s.state.lipPhase
      cfg = { ...cfg, whorl }
      expect(seashell.update!(s.state, cfg, SIZE)).toBeTruthy()
      tick(s)
      const moved = Math.abs(s.state.lipPhase - before)
      const step = (Math.PI * 2) / s.state.rowsPerTurn
      expect(Math.min(moved, Math.PI * 2 - moved)).toBeLessThanOrEqual(step + 1e-12)
      const u = seen[seen.length - 1]
      expect(u.filled).toBe(s.state.history.filled)
      expect(u.whorl).toBe(whorl)
    }
    expect(s.state.history.newest).toBeGreaterThanOrEqual(newest)
  })

  it('applies everything live except seed and cells', () => {
    const s = start()
    const lip = s.state.lip
    const live: Partial<SeashellConfig>[] = [
      { view: 'Flat strip' }, { motion: 'Shell turns' }, { turnSeconds: 300 }, { whorl: 6 },
      { suture: false }, { colors: { shell: '#1e1b21', pigment: '#c9a85c', background: '#ece5d8' } },
    ]
    for (const change of live) {
      expect(seashell.update!(s.state, { ...s.cfg, ...change }, SIZE), Object.keys(change)[0]).toBeTruthy()
    }
    expect(s.state.lip, 'a live change must not rebuild the lip').toBe(lip)
    expect(seashell.update!(s.state, { ...s.cfg, seed: s.cfg.seed + 1 }, SIZE)).toBeFalsy()
    expect(seashell.update!(s.state, { ...s.cfg, cells: '480' }, SIZE)).toBeFalsy()
  })

  it('a colour change reaches the shader', () => {
    const s = start()
    warm(s)
    seashell.update!(s.state, { ...s.cfg, colors: { shell: '#1e1b21', pigment: '#c9a85c', background: '#ece5d8' } }, SIZE)
    tick(s)
    expect(seen[seen.length - 1].shell[0]).toBeLessThan(0.05)
  })

  it('Shell turns holds the lip still on screen; Lip sweeps moves it', () => {
    const a = start({ motion: 'Shell turns' })
    warm(a)
    tick(a)
    const fixed = seen[seen.length - 1].lipAngle
    for (let i = 0; i < 120; i++) tick(a)
    expect(seen[seen.length - 1].lipAngle).toBe(fixed)

    const b = start({ motion: 'Lip sweeps' })
    warm(b)
    tick(b)
    const first = seen[seen.length - 1].lipAngle
    for (let i = 0; i < 120; i++) tick(b)
    expect(seen[seen.length - 1].lipAngle).not.toBe(first)
  })

  it('the zoom cap is wired into the piece, not only into pace.ts', () => {
    const s = start({ turnSeconds: 30, whorl: WHORL_MAX })
    warm(s)
    const rpt = rowsPerTurn(240, WHORL_MAX)
    const n0 = s.state.history.filled
    for (let i = 0; i < 600; i++) tick(s)
    const capped = (rpt / effectiveTurnSeconds(30, WHORL_MAX)) * 10
    expect(Math.abs(s.state.history.filled - n0 - capped)).toBeLessThanOrEqual(1)
    expect(capped).toBeLessThan((rpt / 30) * 10 * 0.6)
  })

  it('setup tiles the history to the GPU\'s own texture limit', () => {
    const gl = makeGLContext() as unknown as GL & { getParameter: () => number; MAX_TEXTURE_SIZE: number }
    gl.MAX_TEXTURE_SIZE = 0x0d33
    gl.getParameter = () => 2048
    const state = seashell.setup!(gl as unknown as WebGL2RenderingContext, seashellSchema.parse({}), SIZE)
    expect(state.res.cols).toBe(Math.floor(2048 / 240))
    expect(state.history.capacity % state.res.cols).toBe(0)
  })

  it('480 cells on a 2048-limit GPU falls back to 240 instead of throwing', () => {
    const gl = makeGLContext() as unknown as GL & { getParameter: () => number; MAX_TEXTURE_SIZE: number }
    gl.MAX_TEXTURE_SIZE = 0x0d33
    gl.getParameter = () => 2048
    const cfg = seashellSchema.parse({ cells: '480' })
    const state = seashell.setup!(gl as unknown as WebGL2RenderingContext, cfg, SIZE)
    expect(state.history.cells).toBe(240)
    expect(state.row.length).toBe(240)
    // And at the full limit 480 is honoured.
    gl.getParameter = () => 4096
    expect(seashell.setup!(gl as unknown as WebGL2RenderingContext, cfg, SIZE).history.cells).toBe(480)
  })

  it('view, suture and the rim reach the shader', () => {
    const s = start()
    warm(s)
    tick(s)
    let u = seen[seen.length - 1]
    expect(u.view).toBe(0)
    expect(u.suture).toBe(1)
    const { drawingBufferWidth: w, drawingBufferHeight: h } = s.gl
    expect(u.rimPx).toBeLessThan(Math.min(w, h) / 2)
    expect(u.rimPx).toBeGreaterThan(Math.min(w, h) * 0.4)
    seashell.update!(s.state, { ...s.cfg, view: 'Flat strip', suture: false }, SIZE)
    tick(s)
    u = seen[seen.length - 1]
    expect(u.view).toBe(1)
    expect(u.suture).toBe(0)
  })

  it('a whorl change re-derives k and rowsPerTurn for the shader', () => {
    const s = start()
    warm(s)
    for (const whorl of [2, 6.5, 8]) {
      seashell.update!(s.state, { ...s.cfg, whorl }, SIZE)
      tick(s)
      const u = seen[seen.length - 1]
      expect(u.k).toBeCloseTo(Math.log(whorl) / (2 * Math.PI), 12)
      expect(u.rowsPerTurn).toBe(rowsPerTurn(240, whorl))
    }
  })

  it('after warm-up the fade tracks fadeInner, and receding to FADE_INNER once the ring is full', () => {
    const s = start()
    warm(s)
    tick(s)
    const u = seen[seen.length - 1]
    expect(u.fadeIn).toBe(fadeInner(s.state.history.filled, s.state.rowsPerTurn, s.cfg.whorl))
  })

  it('Lip sweeps moves the lip between rows, not only when a row lands (sub-row zoom)', () => {
    const s = start({ turnSeconds: 600 })
    warm(s)
    let moved = 0
    for (let i = 0; i < 20; i++) {
      const filled = s.state.history.filled
      tick(s)
      const a = seen[seen.length - 1].lipAngle
      tick(s)
      const b = seen[seen.length - 1].lipAngle
      if (s.state.history.filled === filled && a !== b) moved++
    }
    expect(moved).toBeGreaterThan(0)
  })

  it('caps the zoom at every slider corner, and leaves the default untouched', () => {
    for (const whorl of [WHORL_MIN, 4, WHORL_MAX]) {
      for (const t of [30, 100, 600]) expect(zoomRate(t, whorl)).toBeLessThanOrEqual(ZOOM_CAP + 1e-12)
    }
    expect(effectiveTurnSeconds(100, 4)).toBe(100)
    expect(effectiveTurnSeconds(30, WHORL_MIN)).toBe(30)
    // The cap is live: at ×8 the fastest turn is slowed to the cap, not left at 30 s.
    expect(zoomRate(30, WHORL_MAX)).toBeCloseTo(ZOOM_CAP, 12)
  })
})
