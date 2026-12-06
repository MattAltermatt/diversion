// Pacing and motion: resolution, sample rate, cycle length, exposure seeds, motion clock.
// Pure. Every time here is MILLISECONDS of the piece's own clock (a sum of the
// framework's dt), never wall clock.
import { mulberry32 } from '../../framework/rng'
import { BOUNDS, type Motion } from './schema'

export const RES_MIN = 256
export const RES_MAX = 1024

/** Histogram side: the canvas's short side in device px, clamped (derived, not a knob). */
export function resolutionFor(w: number, h: number, dpr: number): number {
  const side = Math.round(Math.min(w, h) * dpr)
  if (!Number.isFinite(side)) return RES_MIN
  return Math.min(RES_MAX, Math.max(RES_MIN, side))
}

/** Samples for a crisp figure at side n: 6e7 at 900 (the probe, by eye), scaling with n². */
export function crispSamples(n: number): number {
  return (6e7 * n * n) / 810000
}

/** Target sampling rate so the figure is crisp after `reveal` minutes. */
export function samplesPerMs(cfg: { reveal: number }, n: number): number {
  return crispSamples(n) / (cfg.reveal * 60000)
}

/** Exposure length. At the cycle slider's max it refines forever; otherwise never
 *  shorter than reveal + 1 minute, so every exposure gets to finish developing. */
export function effectiveCycleMs(cfg: { cycle: number; reveal: number }): number {
  if (cfg.cycle >= BOUNDS.cycle.max) return Infinity
  return Math.max(cfg.cycle, cfg.reveal + 1) * 60000
}

/** The seed of exposure k: a deterministic, well-mixed unsigned 32-bit value, so a pinned
 *  `?seed` reproduces every exposure. Two mulberry32 draws (the canonical mixer) — the
 *  first scrambles the seed, the second the seed's scramble offset by k. */
export function exposureSeed(seed: number, k: number): number {
  const base = (mulberry32(seed)() * 4294967296) >>> 0
  return (mulberry32((base + k) >>> 0)() * 4294967296) >>> 0
}

/** The three max orbit lengths, longest first, so a crossed drag never empties a band. */
export function orderedBands(cfg: { longOrbit: number; midOrbit: number; shortOrbit: number }): number[] {
  return [cfg.longOrbit, cfg.midOrbit, cfg.shortOrbit].sort((a, b) => b - a)
}

// ─── Motion ───────────────────────────────────────────────────────────────────

const TAU = Math.PI * 2
export const DRIFT_ANGLE = 0.06
export const DRIFT_ANGLE_PERIOD_MS = 97000
export const DRIFT_SCALE = 0.03
export const DRIFT_SCALE_PERIOD_MS = 131000
export const TURN_PERIOD_MS = 1.2e6
export const SWITCH_EASE_MS = 8000

/** Wrap to (−π, π]. */
export function normaliseAngle(x: number): number {
  let r = ((x % TAU) + TAU) % TAU
  if (r > Math.PI) r -= TAU
  return r
}

function modeAngle(motion: Motion, t: number): number {
  if (motion === 'Drift') return DRIFT_ANGLE * Math.sin((TAU * t) / DRIFT_ANGLE_PERIOD_MS)
  if (motion === 'Turn') return (TAU * t) / TURN_PERIOD_MS
  return 0
}

function modeScale(motion: Motion, t: number): number {
  return motion === 'Drift' ? 1 + DRIFT_SCALE * Math.sin((TAU * t) / DRIFT_SCALE_PERIOD_MS) : 1
}

const smoothstep = (x: number) => x * x * (3 - 2 * x)

export interface MotionPose {
  angle: number
  scale: number
}

/** The motion transform over the piece's own clock. On a motion switch the visible pose
 *  is carried across: the new mode is offset by (old visible − new) — the angle part
 *  normalised to (−π, π] so it never takes the long way round — and the offset eases to
 *  zero by smoothstep over SWITCH_EASE_MS. Scale is carried the same way. */
export class MotionClock {
  /** Accumulated dt, ms. */
  t = 0
  private motion: Motion | null = null
  private angleOffset = 0
  private scaleOffset = 0
  private switchedAt = -Infinity
  private last: MotionPose = { angle: 0, scale: 1 }

  advance(dt: number, motion: Motion): MotionPose {
    if (this.motion !== null && motion !== this.motion) {
      this.angleOffset = normaliseAngle(this.last.angle - modeAngle(motion, this.t))
      this.scaleOffset = this.last.scale - modeScale(motion, this.t)
      this.switchedAt = this.t
    }
    this.motion = motion
    this.t += dt
    const e = Math.min(1, Math.max(0, (this.t - this.switchedAt) / SWITCH_EASE_MS))
    const w = 1 - smoothstep(e)
    this.last = {
      angle: modeAngle(motion, this.t) + this.angleOffset * w,
      scale: modeScale(motion, this.t) + this.scaleOffset * w,
    }
    return this.last
  }
}

// ─── Frame loop budget (measured in bench.test.ts) ─────────────────────────

/** Per-frame sampling cap, in iterations (work units, never wall clock). */
export const MAX_ITERS_PER_FRAME = 500_000
/** `owed` never banks more than this many frames' quota (gate-accumulator rule). */
export const OWED_FRAMES = 3
/** Levels + tone cadence, on the piece's own clock. */
export const TONE_INTERVAL_MS = 250
/** Tone work per frame, in pixels: a large image tones into an off-screen buffer over a few
 *  frames (~7 ms per million pixels measured), shown only when complete — never a wipe. */
export const TONE_PIXELS_PER_FRAME = 1 << 17
