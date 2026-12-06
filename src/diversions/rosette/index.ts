import { defineDiversion, type Size } from '../../framework/types'
import { rosetteSchema, enabledShapes, type RosetteConfig } from './schema'
import { formPresets, palettePresets } from './presets'
import { initWorld, paintOrder, setRMax, staticLayout, stepWorld, type World } from './layers'
import { drawLayer, drawMoireMask, hexToRgb, isDrawn, isMoireLayer, maskBase, MOIRE_SLOTS } from './draw'
import type { Look, MotionCfg } from './types'
import { meta } from './meta'
import { disposeFx, initFx, renderFx, resizeFx, type FxGL, type FxUniforms, type MoireIn, type Strengths } from './gl'
import { initWeather, stepWeather, strengths, type Weather, type WeatherCfg } from './weather'

export interface RosetteState {
  cfg: RosetteConfig
  /** The canvas in CSS px (the host hands a webgl piece device px; the world works in CSS px). */
  cssSize: Size
  /** Device px per CSS px, as the host sized the backing store. */
  dpr: number
  world: World
  look: Look
  /** `motionCfg(cfg)`, rebuilt only when the config changes (update swaps it). */
  m: MotionCfg
  /** Showing the reduced-motion static flower. Cleared by the first dt > 0 frame (▶). */
  reduce: boolean
  /** Kept so teardown (which gets no context) can free GL resources. */
  gl: WebGL2RenderingContext
  fx: FxGL
  /** The transparent offscreen canvas the flower is painted into, at device px. */
  flower: HTMLCanvasElement | OffscreenCanvas
  fctx: CanvasRenderingContext2D
  /** The moiré index mask (same size as the flower), made on first use. */
  mask: HTMLCanvasElement | OffscreenCanvas | null
  mctx: CanvasRenderingContext2D | null
  /** Reused every frame: the slot table and the record handed to `renderFx`. */
  moire: MoireIn & { slots: Float32Array }
  st: Strengths
  /** The effects weather. Kept across every live and structural edit; only setup makes one. */
  weather: Weather
  /** `weatherCfgOf(cfg, fx.float)`, rebuilt on every update. */
  wcfg: WeatherCfg
  u: FxUniforms
  /** Effect clock in seconds of piece time (integrated, never `t`). */
  clock: number
}

const dprOf = () => Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2)

/** jsdom has no OffscreenCanvas, so the fallback is what the suite exercises. Prefer the
 *  OffscreenCanvas: it is never read back, only uploaded. */
function offscreen(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

const ctx2d = (c: HTMLCanvasElement | OffscreenCanvas): CanvasRenderingContext2D =>
  c.getContext('2d') as unknown as CanvasRenderingContext2D

const cssOf = (size: Size, dpr: number): Size => ({ width: size.width / dpr, height: size.height / dpr })

/** Make (first use) and clear this frame's moiré mask, and point `state.moire` at it. */
function openMask(state: RosetteState, flower: RosetteState['flower'], dpr: number, cx: number, cy: number): CanvasRenderingContext2D {
  if (!state.mask) {
    state.mask = offscreen(flower.width, flower.height)
    state.mctx = ctx2d(state.mask)
  }
  const mctx = state.mctx!
  mctx.setTransform(1, 0, 0, 1, 0, 0)
  mctx.clearRect(0, 0, state.mask.width, state.mask.height)
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const mo = state.moire
  mo.mask = state.mask as TexImageSource
  mo.cx = cx
  mo.cy = cy
  mo.dpr = dpr
  return mctx
}

const zeroStrengths = (): Strengths => ({ tracers: 0, fringe: 0, sheen: 0, moire: 0, stream: 0, glow: 0 })

/** The weather's view of the config. Without float buffers tracers and stream cannot run, so
 *  their caps are 0 and the weather never schedules them. */
export function weatherCfgOf(cfg: RosetteConfig, float: boolean): WeatherCfg {
  return {
    mode: cfg.effects,
    caps: {
      tracers: float ? cfg.tracers : 0, fringe: cfg.fringe, sheen: cfg.sheen, moire: cfg.moire,
      stream: float ? cfg.stream : 0, glow: cfg.glow,
    },
    pace: cfg.weatherPace,
    most: cfg.mostAtOnce,
  }
}

/** Test seam: route the flower's 2D calls through a recording context. */
export function __setFctx(state: RosetteState, ctx: CanvasRenderingContext2D): void {
  state.fctx = ctx
}

// The effect clock wraps where every periodic term in the shaders completes whole cycles.
const WRAP = 2 * Math.PI * 1000

function lookOf(cfg: RosetteConfig): Look {
  return { inks: cfg.palette.map(hexToRgb), bg: hexToRgb(cfg.background), outline: cfg.outline, width: cfg.width }
}

/** Read live every step, so timing, spin and Bloom's layer count apply mid-run without a jump
 *  (every time-like quantity in the world is integrated state). */
export function motionCfg(cfg: RosetteConfig): MotionCfg {
  return {
    count: cfg.layers,
    timing: { life: cfg.life, grow: cfg.grow, stagger: cfg.stagger, hold: cfg.hold, fade: cfg.fade },
    spinKnob: cfg.spin,
    opts: { shapes: enabledShapes(cfg), minCopies: Number(cfg.minCopies), maxCopies: Number(cfg.maxCopies) },
  }
}

const rmaxOf = (cfg: RosetteConfig, size: Size) => (cfg.size * Math.min(size.width, size.height)) / 2

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
}

function buildWorld(cfg: RosetteConfig, size: Size, reduce: boolean): World {
  const RMAX = rmaxOf(cfg, size)
  // Reduced motion: the Settle set, fully grown and still — a whole flower in the one frame the
  // host paints, rather than Bloom's half-faded edge or an empty Settle start.
  return reduce
    ? staticLayout(initWorld('Settle', motionCfg(cfg), RMAX, cfg.seed))
    : initWorld(cfg.motion, motionCfg(cfg), RMAX, cfg.seed)
}

/** The keys a live edit cannot apply to layers already alive: the world is rebuilt in place, the
 *  GL resources are kept. */
const STRUCTURAL = ['motion', 'seed', 'shapes', 'minCopies', 'maxCopies'] as const

const rosette = defineDiversion<typeof rosetteSchema, RosetteState, 'webgl'>({
  ...meta,
  schema: rosetteSchema,
  presets: [
    { label: 'Palette', options: palettePresets },
    { label: 'Form', options: formPresets },
  ],

  setup(gl, cfg, size) {
    const reduce = prefersReducedMotion()
    const dpr = dprOf()
    const cssSize = cssOf(size, dpr)
    const flower = offscreen(size.width, size.height)
    const fx = initFx(gl, size.width, size.height)
    const look = lookOf(cfg)
    const state: RosetteState = {
      cfg, cssSize, dpr, world: buildWorld(cfg, cssSize, reduce), look, m: motionCfg(cfg), reduce,
      gl, fx, flower, fctx: ctx2d(flower), mask: null, mctx: null,
      moire: { mask: flower as TexImageSource, slots: new Float32Array(MOIRE_SLOTS * 8), count: 0, cx: 0, cy: 0, dpr },
      st: zeroStrengths(),
      weather: initWeather(cfg.seed), wcfg: weatherCfgOf(cfg, fx.float),
      u: { s: 0, phase: 0, bg: [look.bg[0] / 255, look.bg[1] / 255, look.bg[2] / 255] }, clock: 0,
    }
    if (import.meta.env.DEV && typeof window !== 'undefined') {
      ;(window as unknown as { __rosetteFx?: RosetteState }).__rosetteFx = state
    }
    return state
  },

  frame(state, gl, _t, dt) {
    const { cfg, cssSize, dpr, fctx, flower } = state
    const s = (dt / 1000) * cfg.tempo
    if (dt > 0) {
      if (state.reduce) {
        // ▶ under reduced motion: the viewer opted in, so start the chosen motion.
        state.reduce = false
        state.world = buildWorld(cfg, cssSize, false)
      } else {
        stepWorld(state.world, s, state.m)
      }
    }
    stepWeather(state.weather, s, state.wcfg)
    // Reduced motion shows the plain still flower; ▶ (the first dt > 0 frame) brings effects in.
    if (state.reduce) Object.assign(state.st, zeroStrengths())
    else strengths(state.weather, state.wcfg, state.st)
    state.clock = (state.clock + s) % WRAP

    // The flower canvas is transparent: the background is the composite's, so effects can sit
    // between the two.
    fctx.setTransform(1, 0, 0, 1, 0, 0)
    fctx.clearRect(0, 0, flower.width, flower.height)
    fctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    fctx.globalAlpha = 1
    // Centre on a device-pixel boundary: the two half-plane clips then meet without an
    // antialiased seam row.
    const cx = Math.round((cssSize.width / 2) * dpr) / dpr
    const cy = Math.round((cssSize.height / 2) * dpr) / dpr
    const strength = state.st.moire
    const mo = state.moire
    mo.count = 0
    const order = paintOrder(state.world)
    // No moiré strength, or no moiré layer in the world: hold no mask and do no mask work (#425).
    const wantMask = strength > 0 && order.some(isMoireLayer)
    if (!wantMask && state.mask) {
      // Off holds no memory (see gl.ts `drop`).
      state.mask.width = state.mask.height = 0
      state.mask = state.mctx = null
    }
    // The mask is cleared only once a moiré layer is about to paint: a cutter has nothing to cut
    // before that, so a frame with no drawn moiré layer touches the mask not at all.
    let mctx: CanvasRenderingContext2D | null = null
    for (const L of order) {
      drawLayer(fctx, L, cx, cy, state.look, cssSize.width, cssSize.height)
      if (!wantMask) continue
      let slot = -1
      if (isMoireLayer(L) && isDrawn(L) && mo.count < MOIRE_SLOTS) {
        if (!mctx) mctx = openMask(state, flower, dpr, cx, cy)
        slot = mo.count++
        // The second stripe set swings a few degrees and back, slowly, each layer on its own phase.
        const o = slot * 8
        mo.slots[o] = maskBase(L, 0)
        mo.slots[o + 1] = maskBase(L, 1)
        mo.slots[o + 2] = (2 * Math.PI) / L.n
        mo.slots[o + 3] = 0.035 + 0.03 * Math.sin(0.12 * state.clock + L.phase)
        mo.slots[o + 4] = 0.55 * 0.9 * strength * L.alpha
      }
      if (mctx) drawMoireMask(mctx, L, cx, cy, state.look, cssSize.width, cssSize.height, slot)
    }
    fctx.globalAlpha = 1

    state.u.s = s
    state.u.phase = state.clock
    renderFx(gl, state.fx, flower as TexImageSource, state.st, state.u, mo.count > 0 ? mo : null)
  },

  update(state, cfg, size) {
    const prev = state.cfg
    const structural = STRUCTURAL.some((key) => JSON.stringify(prev[key]) !== JSON.stringify(cfg[key]))
    // Bloom re-reads its layer count every step; a fixed set (or the static flower) cannot.
    const rebuild = structural || (prev.layers !== cfg.layers && (cfg.motion !== 'Bloom' || state.reduce))
    const cssSize = cssOf(size, state.dpr)
    state.cfg = cfg
    state.cssSize = cssSize
    state.look = lookOf(cfg)
    state.u.bg = [state.look.bg[0] / 255, state.look.bg[1] / 255, state.look.bg[2] / 255]
    state.m = motionCfg(cfg)
    state.wcfg = weatherCfgOf(cfg, state.fx.float)
    if (!rebuild) {
      setRMax(state.world, rmaxOf(cfg, cssSize))
      return true
    }
    if (!state.reduce && prev.motion === 'Settle' && cfg.motion === 'Settle') {
      // A rebuilt Settle set starts bare and takes ~30 s to regrow, so every toggle or Layers tick
      // would strip the Config preview under the cursor. Show the edited set whole instead and carry
      // on from Hold. (Bloom rebuilds pre-aged and Breathe rebuilds whole, so neither needs this.)
      const world = staticLayout(initWorld('Settle', state.m, rmaxOf(cfg, cssSize), cfg.seed))
      world.stage = 'hold'
      world.stageT = 0
      state.world = world
      return true
    }
    // Rebuilt in place: the GL resources (and the effects with them) carry on.
    state.world = buildWorld(cfg, cssSize, state.reduce)
    return true
  },

  resize(state, size, gl) {
    state.dpr = dprOf()
    state.cssSize = cssOf(size, state.dpr)
    setRMax(state.world, rmaxOf(state.cfg, state.cssSize))
    state.flower.width = size.width
    state.flower.height = size.height
    state.fctx = ctx2d(state.flower)
    if (state.mask) {
      state.mask.width = size.width
      state.mask.height = size.height
      state.mctx = ctx2d(state.mask)
    }
    resizeFx(gl, state.fx, size.width, size.height)
  },

  teardown(state) {
    disposeFx(state.gl, state.fx)
    state.flower.width = 0
    state.flower.height = 0
    if (state.mask) state.mask.width = state.mask.height = 0
  },
})

export default rosette
