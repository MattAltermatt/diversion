// Buddhabrot — the Mandelbrot set seen from the inside out. Random points c are iterated under
// z <- z^2 + c; every point an ESCAPING orbit visits is stamped into a histogram, and millions
// of orbits later a seated figure appears. Coloured by orbit length (long / middle / short)
// it is the Nebulabrot. Technique: Melinda Green, 1993; named by Lori Gardi
// (http://superliminal.com/fractals/bbrot/). Clean-room implementation; credit in README.
//
// The piece is the exposure: a paced CPU sampler (sampler.ts) fills three band histograms, a
// tone job (tonemap.ts) develops them into an off-screen image a slice per frame, and every
// frame blits that image — and a fading snapshot of the previous exposure — with the motion
// transform. Design: docs/superpowers/specs/2026-12-05-buddhabrot-design.md (#352).
import { defineDiversion } from '../../framework/types'
import { meta } from './meta'
import {
  MAX_ITERS_PER_FRAME, MotionClock, OWED_FRAMES, TONE_INTERVAL_MS, TONE_PIXELS_PER_FRAME,
  crispSamples, effectiveCycleMs, exposureSeed, orderedBands, resolutionFor, samplesPerMs,
  type MotionPose,
} from './pace'
import { buddhabrotPresets } from './presets'
import { createSampler, halveIfDue, maxBin, resetSampler, sampleBatch, setBands, type Sampler } from './sampler'
import { buddhabrotSchema, toneParams, type BuddhabrotConfig } from './schema'
import { buildLook, computeLevels, toneAll, type Levels, type Look, type ToneParams } from './tonemap'

/** Under prefers-reduced-motion the host paints exactly one frame (#39): a fixed pre-sample at
 *  a small resolution, never a timed loop (~65 ms measured; a slow phone ≲ 300 ms). */
export const REDUCED_N = 256
export const REDUCED_SAMPLES = 500_000

const FADE_CYCLE_MS = 12_000
const FADE_EDIT_MS = 1_500
/** Nominal frame for the owed clamp when dt is tiny. */
const NOMINAL_FRAME_MS = 1000 / 60
/** The image fades to background between this fraction of its half-side and the edge, so a
 *  turned image shows no straight edge even when a low black point lifts haze to it. The
 *  figure's farthest point, the spike tip at Re = −2, sits at 0.969 of the half-side, so
 *  0.97 leaves the whole figure untouched. */
export const MASK_INNER = 0.97
/** Resolution growth that starts a fresh exposure on resize. */
const RESIZE_REEXPOSE = 1.25

/** A drawable surface: the framework's canvases in the browser, a mock under test. */
interface Surface {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
}

export interface BuddhabrotState {
  cfg: BuddhabrotConfig
  sampler: Sampler
  n: number
  /** The toned exposure; updated only when a whole tone job completes. */
  image: Surface
  imageData: ImageData
  /** The previous exposure, fading out; `scratch` composites a re-snapshot. */
  snap: Surface
  scratch: Surface
  snapAlpha: number
  snapFadeMs: number
  look: Look
  levels: Levels | undefined
  /** Next pixel of the running tone job, or -1. */
  job: number
  owed: number
  clockMs: number
  ageMs: number
  nextToneMs: number
  exposure: number
  /** A look change waits for a re-tone. */
  dirty: boolean
  /** That re-tone must also recompute the levels (a tone knob changed, not only a colour). */
  relevel: boolean
  w: number
  h: number
  dpr: number
  motion: MotionClock
  pose: MotionPose
  reduceMotion: boolean
  /** The round edge mask, cached by side and background. */
  mask: { side: number; look: Look; fill: CanvasGradient } | undefined
}

function surface(n: number): Surface {
  const canvas = document.createElement('canvas')
  canvas.width = n
  canvas.height = n
  return { canvas, ctx: canvas.getContext('2d')! }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
}

function tone(state: BuddhabrotState): ToneParams {
  const p = toneParams(state.cfg)
  // Reduced motion shows one frozen frame of a partial exposure: develop would leave it dim.
  return state.reduceMotion ? { ...p, develop: false } : p
}

function fillImage(state: BuddhabrotState): void {
  const [r, g, b] = state.look.bg
  const d = state.imageData.data
  // A tone job writes every pixel before it puts, but a dt = 0 reduced-motion or empty
  // repaint shows imageData as is, so it must hold the background too.
  new Uint32Array(d.buffer, d.byteOffset, d.length >> 2).fill(new Uint32Array(new Uint8Array([r, g, b, 255]).buffer)[0])
  state.image.ctx.globalAlpha = 1
  state.image.ctx.fillStyle = `rgb(${r},${g},${b})`
  state.image.ctx.fillRect(0, 0, state.n, state.n)
}

/** The host caps its backing store at DPR 2 (AnimationHost.sizeOf); sampling past it is waste. */
function hostDpr(): number {
  return typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
}

/** Levels (after any halving) for the current histogram. */
function levelsNow(state: BuddhabrotState): Levels {
  const s = state.sampler
  let mx = maxBin(s)
  if (halveIfDue(s, mx)) mx = maxBin(s)
  state.levels = computeLevels(s, tone(state), crispSamples(state.n), state.levels, mx)
  return state.levels
}

/** Tone the whole image now: a look edit, or the reduced-motion frame. */
function toneWhole(state: BuddhabrotState): void {
  state.job = -1
  state.dirty = false
  const relevel = state.relevel || !state.levels
  state.relevel = false
  if (state.sampler.samples === 0) { fillImage(state); return }
  // A colour-only edit (mode, background, band colours, palette) keeps the levels: they
  // depend on the counts and the tone knobs alone. That skips ~3 ms per drag tick at n = 1024.
  const levels = relevel ? levelsNow(state) : state.levels!
  toneAll(state.imageData.data, state.sampler, levels, state.look)
  state.image.ctx.putImageData(state.imageData, 0, 0)
  state.nextToneMs = state.clockMs + TONE_INTERVAL_MS
}

function deriveN(state: BuddhabrotState): number {
  return state.reduceMotion ? REDUCED_N : resolutionFor(state.w, state.h, state.dpr)
}

/** A fresh exposure k on the current config: bins cleared and reseeded, image to background. */
function startExposure(state: BuddhabrotState): void {
  const n = deriveN(state)
  const seed = exposureSeed(state.cfg.seed, state.exposure)
  const bands = orderedBands(state.cfg)
  if (n !== state.n) {
    state.n = n
    state.sampler = createSampler(n, bands, seed)
    state.image = surface(n)
    state.imageData = new ImageData(new Uint8ClampedArray(4 * n * n), n, n)
    state.levels = undefined
  } else {
    setBands(state.sampler, bands)
    resetSampler(state.sampler, seed)
  }
  state.job = -1
  state.owed = 0
  state.ageMs = 0
  state.dirty = false
  state.relevel = true
  state.nextToneMs = state.clockMs + TONE_INTERVAL_MS
  fillImage(state)
  if (state.reduceMotion) {
    sampleBatch(state.sampler, REDUCED_SAMPLES, Infinity)
    toneWhole(state)
  }
}

/** Snapshot what is on screen, then start the next exposure beneath it. */
function newExposure(state: BuddhabrotState, kind: 'dissolve' | 'edit'): void {
  const side = state.image.canvas.width
  const { scratch } = state
  // Resizing reallocates the backing store; the opaque image overwrites every pixel anyway.
  if (scratch.canvas.width !== side) { scratch.canvas.width = side; scratch.canvas.height = side }
  // Exactly what draw() shows: the image, with the fading snapshot over it — so a second
  // drag tick keeps the old picture rather than the near-blank new one.
  scratch.ctx.globalAlpha = 1
  scratch.ctx.drawImage(state.image.canvas, 0, 0, side, side)
  if (state.snapAlpha > 0) {
    scratch.ctx.globalAlpha = state.snapAlpha
    scratch.ctx.drawImage(state.snap.canvas, 0, 0, side, side)
  }
  scratch.ctx.globalAlpha = 1
  state.scratch = state.snap
  state.snap = scratch
  state.snapAlpha = state.reduceMotion ? 0 : 1
  state.snapFadeMs = kind === 'dissolve' ? FADE_CYCLE_MS : FADE_EDIT_MS
  state.exposure++
  startExposure(state)
}

function lookChanged(a: BuddhabrotConfig, b: BuddhabrotConfig): boolean {
  return a.colorMode !== b.colorMode || a.background !== b.background
    || a.gamma !== b.gamma || a.blackPoint !== b.blackPoint || a.brightness !== b.brightness
    || a.develop !== b.develop
    || a.bandColors.longColor !== b.bandColors.longColor
    || a.bandColors.midColor !== b.bandColors.midColor
    || a.bandColors.shortColor !== b.bandColors.shortColor
    || a.palette.length !== b.palette.length || a.palette.some((c, i) => c !== b.palette[i])
}

function levelsChanged(a: BuddhabrotConfig, b: BuddhabrotConfig): boolean {
  return a.gamma !== b.gamma || a.blackPoint !== b.blackPoint || a.brightness !== b.brightness
    || a.develop !== b.develop
}

function bandsChanged(a: BuddhabrotConfig, b: BuddhabrotConfig): boolean {
  const x = orderedBands(a), y = orderedBands(b)
  return x.some((v, i) => v !== y[i])
}

function edgeMask(state: BuddhabrotState, ctx: CanvasRenderingContext2D, side: number): CanvasGradient {
  if (state.mask?.side !== side || state.mask.look.bg !== state.look.bg) {
    const [r, g, b] = state.look.bg
    const fill = ctx.createRadialGradient(0, 0, (MASK_INNER * side) / 2, 0, 0, side / 2)
    fill.addColorStop(0, `rgba(${r},${g},${b},0)`)
    fill.addColorStop(1, `rgb(${r},${g},${b})`)
    state.mask = { side, look: state.look, fill }
  }
  return state.mask.fill
}

function draw(state: BuddhabrotState, ctx: CanvasRenderingContext2D): void {
  const { w, h, pose } = state
  const side = Math.min(w, h)
  ctx.globalAlpha = 1
  ctx.fillStyle = state.cfg.background
  ctx.fillRect(0, 0, w, h)
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.rotate(pose.angle)
  ctx.scale(pose.scale, pose.scale)
  // The new exposure is opaque (background where nothing has landed), so it goes UNDER the
  // fading snapshot — drawn the other way round, an edit is a hard cut to black.
  ctx.globalAlpha = 1
  ctx.drawImage(state.image.canvas, -side / 2, -side / 2, side, side)
  if (state.snapAlpha > 0) {
    ctx.globalAlpha = state.snapAlpha
    ctx.drawImage(state.snap.canvas, -side / 2, -side / 2, side, side)
  }
  ctx.globalAlpha = 1
  ctx.fillStyle = edgeMask(state, ctx, side)
  ctx.fillRect(-side / 2, -side / 2, side, side)
  ctx.restore()
  ctx.globalAlpha = 1
}

const buddhabrot = defineDiversion<typeof buddhabrotSchema, BuddhabrotState, '2d'>({
  ...meta,
  schema: buddhabrotSchema,
  presets: buddhabrotPresets,

  setup(ctx, config, size) {
    ctx.fillStyle = config.background
    ctx.fillRect(0, 0, size.width, size.height)
    const reduceMotion = prefersReducedMotion()
    const dpr = hostDpr()
    const look = buildLook(toneParams(config))
    const state: BuddhabrotState = {
      cfg: config,
      // Placeholders: startExposure sizes everything for the real n.
      sampler: createSampler(1, orderedBands(config), 0),
      n: 0,
      image: surface(1),
      imageData: new ImageData(new Uint8ClampedArray(4), 1, 1),
      snap: surface(1),
      scratch: surface(1),
      snapAlpha: 0,
      snapFadeMs: FADE_CYCLE_MS,
      look,
      levels: undefined,
      job: -1,
      owed: 0,
      clockMs: 0,
      ageMs: 0,
      nextToneMs: TONE_INTERVAL_MS,
      exposure: 0,
      dirty: false,
      relevel: true,
      w: size.width,
      h: size.height,
      dpr,
      motion: new MotionClock(),
      pose: { angle: 0, scale: 1 },
      reduceMotion,
      mask: undefined,
    }
    startExposure(state)
    return state
  },

  frame(state, ctx, _t, dt) {
    const { cfg } = state
    if (dt > 0 && state.reduceMotion) {
      // Under reduced motion the host paints one dt = 0 frame; a dt > 0 tick means the viewer
      // pressed play to opt into motion. Leave the frozen pre-sample for a full exposure.
      state.reduceMotion = false
      newExposure(state, 'dissolve') // the piece's own slow dissolve, not an edit's quick one
    }
    if (dt > 0) {
      state.clockMs += dt
      state.ageMs += dt
      const spm = samplesPerMs(cfg, state.n)
      state.owed = Math.min(state.owed + dt * spm, OWED_FRAMES * Math.max(dt, NOMINAL_FRAME_MS) * spm)
      if (state.snapAlpha > 0) state.snapAlpha = Math.max(0, state.snapAlpha - dt / state.snapFadeMs)
      if (!state.reduceMotion) state.pose = state.motion.advance(dt, cfg.motion)
      if (state.ageMs >= effectiveCycleMs(cfg)) newExposure(state, 'dissolve')
    }

    if (state.dirty) {
      toneWhole(state)
    } else if (dt > 0) {
      const s = state.sampler
      if (state.job < 0 && state.clockMs >= state.nextToneMs && s.samples > 0) {
        state.nextToneMs = state.clockMs + TONE_INTERVAL_MS
        levelsNow(state)
        state.relevel = false
        state.job = 0
      }
      // A look edit sets dirty, and the next frame's whole re-tone cancels any running job, so a
      // job never spans two looks.
      if (state.job >= 0 && state.levels) {
        const total = state.n * state.n
        const end = Math.min(total, state.job + TONE_PIXELS_PER_FRAME)
        toneAll(state.imageData.data, s, state.levels, state.look, state.job, end)
        if (end >= total) {
          state.image.ctx.putImageData(state.imageData, 0, 0)
          state.job = -1
        } else {
          state.job = end
        }
      }
      const want = Math.floor(state.owed)
      if (want > 0) state.owed -= sampleBatch(s, want, MAX_ITERS_PER_FRAME)
    }

    draw(state, ctx)
  },

  update(state, config) {
    if (config.seed !== state.cfg.seed) return false
    const prev = state.cfg
    state.cfg = config
    if (lookChanged(prev, config)) {
      state.look = buildLook(toneParams(config))
      state.dirty = true
      if (levelsChanged(prev, config)) state.relevel = true
    }
    if (bandsChanged(prev, config)) newExposure(state, 'edit')
    return true
  },

  teardown(state) {
    // Free the three backing stores now rather than at GC: gallery tiles mount and unmount on
    // scroll, and each holds ~12 MB of canvas at n = 1024.
    for (const sf of [state.image, state.snap, state.scratch]) { sf.canvas.width = 0; sf.canvas.height = 0 }
  },

  resize(state, size) {
    state.w = size.width
    state.h = size.height
    state.dpr = hostDpr()
    // n is re-derived at each new exposure; a big enough growth (going fullscreen from a small
    // window, a zoom) starts one now rather than staying soft until the cycle — forever at ∞.
    if (deriveN(state) > state.n * RESIZE_REEXPOSE) newExposure(state, 'dissolve')
  },
})

export default buddhabrot
