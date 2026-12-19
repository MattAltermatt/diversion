import { defineDiversion, type Size } from '../../framework/types'
import { frostSchema, type FrostConfig } from './schema'
import { presets } from './presets'
import { meta } from './meta'
import { createGrowth, END_AFTER, remap, tick, type Growth, type GrowthParams } from './growth'
import { advance, thawFront, type Cycle, type CycleParams } from './cycle'
import { bandSelect, bucketByEdge, type Buckets } from './thawBand'
import { bakeBackdrop, layoutLights, type Light } from './backdrop'
import {
  clearLayers, composite, createLayers, drawFresh, eraseFog, redrawAll, redrawBand, releaseLayers, strokeFog,
  type Layers,
} from './render'

/** Fixed sim tick in microseconds (the sim integrates with TICK = 1/60 s). */
export const TICK_US = 16667
const MAX_TICKS_PER_FRAME = 4
/** Thaw redraws are throttled to this much sim time (≤ 20 Hz). */
const THAW_REDRAW_MS = 50
/** Reduced motion: the most ticks pre-grown inside setup, always at speed 1 (speed sets the pace,
 * not the picture). END_AFTER at speed 1, so the pane is always finished. Measured in Chrome at
 * 1728x1080, seed 7: Plumes 43 ms per 14400 ticks, Needles done in 60 ms; worst
 * shipped form (Needles, Branchiness 1.3, depth 0.95) 89 ms tick-only in node. */
export const REDUCED_TICKS = Math.ceil(END_AFTER * 60)
/** An aspect change past this ratio (a phone rotation) starts a new night instead of stretching. */
const ROTATE_RATIO = 1.5

export interface FrostState {
  cfg: FrostConfig
  w: number
  h: number
  dpr: number
  L: Layers
  lights: Light[]
  g: Growth
  cycle: Cycle
  frozen: boolean
  accUs: number
  ticks: number
  aspect0: number
  pending: Size | null
  buckets: Buckets | null
  sinceRedraw: number
  /** Ice colour changed: restroke the whole store at the next frame (once, however many edits). */
  recolor: boolean
  /** Reduced motion and a growth edit: grow the held pane again at the next frame (once per drag frame). */
  regrow: boolean
}

const growthParams = (c: FrostConfig): GrowthParams => ({
  shape: c.shape, speed: c.speed, branch: c.branch, cap: c.cap, aniso: c.aniso, specks: c.specks,
})
const cycleParams = (s: FrostState): CycleParams => ({ hold: s.cfg.hold, thaw: s.cfg.thaw, frozen: s.frozen })

function dprNow(): number {
  return Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2)
}

function bake(s: FrostState): void {
  bakeBackdrop(s.L.backdrop, s.lights, s.cfg, s.w, s.h, s.dpr)
}

/** The thaw front for the current phase: everything is kept until the thaw, nothing after it. */
function frontNow(s: FrostState): number {
  if (s.cycle.phase === 'thaw') return thawFront(s.w, s.h, s.cycle.p)
  if (s.cycle.phase === 'clear') return 0
  return Infinity
}

function newWorld(cfg: FrostConfig, w: number, h: number, night: number): FrostState {
  const dpr = dprNow()
  const s: FrostState = {
    cfg, w, h, dpr,
    L: createLayers(w, h, dpr),
    lights: layoutLights(cfg.seed, w, h, cfg.palette.length, cfg.lights),
    g: createGrowth(w, h, cfg.seed, night, growthParams(cfg)),
    cycle: { phase: 'grow', t: 0, p: 0, night },
    frozen: false,
    accUs: 0, ticks: 0, aspect0: w / h, pending: null, buckets: null, sinceRedraw: 0, recolor: false, regrow: false,
  }
  bake(s)
  return s
}

function startNight(s: FrostState): void {
  s.g = createGrowth(s.w, s.h, s.cfg.seed, s.cycle.night, growthParams(s.cfg))
  s.buckets = null
  s.aspect0 = s.w / s.h // a rotation is judged against the night's own birth aspect
  clearLayers(s.L)
}

/** One fixed tick of the whole piece. */
function step(s: FrostState): void {
  s.ticks++
  const before = s.cycle.phase
  if (before === 'grow') {
    tick(s.g, growthParams(s.cfg))
    strokeFog(s.L, s.g, s.cfg.colors.frost)
  }
  const r = advance(s.cycle, 1 / 60, s.g.done, cycleParams(s))
  const now = s.cycle.phase
  if (now === 'thaw' && before !== 'thaw') {
    s.buckets = bucketByEdge(s.g)
    s.sinceRedraw = 0
  }
  if (now === 'thaw') s.sinceRedraw += 1000 / 60
  if (before === 'thaw' && now !== 'thaw') clearLayers(s.L) // the final redraw at front 0
  if (r === 'newNight') startNight(s)
}

function applyResize(s: FrostState, size: Size): void {
  const { width: w, height: h } = size
  if (w < 1 || h < 1 || (w === s.w && h === s.h && dprNow() === s.dpr)) return
  const ar = w / h
  if (Math.max(ar / s.aspect0, s.aspect0 / ar) > ROTATE_RATIO) {
    const night = s.cycle.night + 1
    releaseLayers(s.L)
    Object.assign(s, newWorld(s.cfg, w, h, night), { ticks: s.ticks, frozen: s.frozen })
    if (s.frozen) preGrow(s)
    return
  }
  const old = s.L
  s.w = w
  s.h = h
  s.dpr = dprNow()
  s.L = createLayers(w, h, s.dpr)
  remap(s.g, w, h)
  // the fog is a blur, so rescaling it is faithful
  s.L.gctx.setTransform(1, 0, 0, 1, 0, 0)
  s.L.gctx.drawImage(old.fog, 0, 0, s.L.fog.width, s.L.fog.height)
  releaseLayers(old)
  redrawAll(s.L, s.g, s.cfg.colors.frost, frontNow(s))
  s.lights = layoutLights(s.cfg.seed, w, h, s.cfg.palette.length, s.cfg.lights)
  bake(s)
  if (s.cycle.phase === 'thaw') s.buckets = bucketByEdge(s.g)
}

/** Reduced motion: grow a whole pane inside setup, then hold it with no thaw. */
function preGrow(s: FrostState): void {
  const p = { ...growthParams(s.cfg), speed: 1 }
  for (let i = 0; i < REDUCED_TICKS && !s.g.done; i++) {
    tick(s.g, p)
    strokeFog(s.L, s.g, s.cfg.colors.frost)
    s.ticks++
  }
  s.cycle = { phase: 'hold', t: 0, p: 0, night: s.cycle.night }
  drawFresh(s.L, s.g, s.cfg.colors.frost)
}

const frost = defineDiversion<typeof frostSchema, FrostState, '2d'>({
  ...meta,
  schema: frostSchema,

  setup(_ctx, config, size) {
    const s = newWorld(config, Math.max(1, size.width), Math.max(1, size.height), 1)
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      s.frozen = true
      preGrow(s)
    }
    return s
  },

  frame(s, ctx, _t, dt) {
    if (s.pending) {
      applyResize(s, s.pending)
      s.pending = null
    }
    // exact, not rounded per frame: rounding a 6944.44 µs frame loses a tick every ~38k frames at 144 Hz
    s.accUs += dt * 1000
    let n = 0
    while (s.accUs >= TICK_US && n < MAX_TICKS_PER_FRAME) {
      step(s)
      s.accUs -= TICK_US
      n++
    }
    if (s.accUs >= TICK_US) s.accUs %= TICK_US // a long hitch: drop the excess rather than catch up
    if (s.regrow) {
      s.regrow = false
      s.recolor = false
      s.g = createGrowth(s.w, s.h, s.cfg.seed, s.cycle.night, growthParams(s.cfg))
      clearLayers(s.L)
      preGrow(s)
    }
    if (s.recolor) {
      redrawAll(s.L, s.g, s.cfg.colors.frost, frontNow(s))
      s.recolor = false
    }
    drawFresh(s.L, s.g, s.cfg.colors.frost)
    if (s.cycle.phase === 'thaw' && s.buckets && s.sinceRedraw >= THAW_REDRAW_MS) {
      const front = thawFront(s.w, s.h, s.cycle.p)
      redrawBand(s.L, s.g, s.cfg.colors.frost, front, bandSelect(s.g, s.buckets, front))
      eraseFog(s.L, front)
      s.sinceRedraw = 0
    }
    composite(ctx, s.L, s.cfg.fog)
  },

  teardown(s) {
    releaseLayers(s.L)
  },

  resize(s, size) {
    s.pending = { width: size.width, height: size.height }
  },

  update(s, config) {
    const prev = s.cfg
    if (config.shape !== prev.shape || config.seed !== prev.seed) return false
    // reduced motion shows one pre-grown pane: a growth edit has to grow it again
    // (not speed: it sets the pace, and the pre-grow always runs at speed 1)
    const shape = (c: FrostConfig) => JSON.stringify({ ...growthParams(c), speed: 0 })
    const regrow = s.frozen && shape(config) !== shape(prev)
    s.cfg = config
    if (regrow) s.regrow = true // a slider drag fires per input event: regrow once, in frame
    if (config.palette.length !== prev.palette.length || config.lights !== prev.lights) {
      s.lights = layoutLights(config.seed, s.w, s.h, config.palette.length, config.lights)
    }
    if (
      config.palette.join() !== prev.palette.join() || config.lights !== prev.lights ||
      config.scene !== prev.scene || config.background !== prev.background
    ) bake(s)
    if (config.colors.frost !== prev.colors.frost) s.recolor = true // a picker drag fires per input event
    return true
  },

  presets,
})

export default frost
