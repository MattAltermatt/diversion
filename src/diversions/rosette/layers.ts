import { mulberry32 } from '../../framework/rng'
import type { Layer, LayerOpts, Mode, MotionCfg, ShapeName } from './types'

/** Copy counts a layer may draw. Default 5–24 is exactly the confirmed probe's list. */
export const COPY_COUNTS: readonly number[] = [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 24, 28, 32]

/** The entries of `COPY_COUNTS` inside [min, max] in either order; if none, the nearest entry
 *  (a tie takes the lower). */
export function copiesIn(min: number, max: number): number[] {
  const lo = Math.min(min, max), hi = Math.max(min, max)
  const inside = COPY_COUNTS.filter((c) => c >= lo && c <= hi)
  if (inside.length > 0) return inside
  let best = COPY_COUNTS[0]
  for (const c of COPY_COUNTS) {
    if (Math.abs(c - lo) < Math.abs(best - lo)) best = c
  }
  return [best]
}

const TAU = Math.PI * 2

/** One new layer. The draw order is pinned by a golden vector: shape, n, rot0, spin, wj, phase —
 *  all six always consumed, so the stream never shifts with the options. */
export function makeLayer(rng: () => number, opts: LayerOpts, serial: number, R: number): Layer {
  const enabled: readonly ShapeName[] = opts.shapes.length > 0 ? opts.shapes : ['Petal']
  const counts = copiesIn(opts.minCopies, opts.maxCopies)
  const shape = enabled[Math.floor(rng() * enabled.length)]
  const n = counts[Math.floor(rng() * counts.length)]
  const rot0 = rng() * TAU
  const spin = (serial % 2 === 0 ? 1 : -1) * (0.02 + 0.05 * rng())
  const wj = 0.75 + 0.5 * rng()
  const phase = rng() * TAU
  return { serial, shape, n, rot0, spin, wj, phase, R, ang: rot0, p: 0, delay: 0, r: 0, alpha: 0 }
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const easeOutCubic = (p: number) => 1 - (1 - p) ** 3

/** Bloom: ramps in over p < 0.06, out over p > 0.82; 0 at both ends so nothing pops. */
export function bloomAlpha(p: number): number {
  return p < 0.06 ? p / 0.06 : p > 0.82 ? Math.max(0, (1 - p) / 0.18) : 1
}

/** Bloom: grows a little past RMAX while it fades, so a layer leaves rather than stops. */
export function bloomRadius(p: number, RMAX: number): number {
  return RMAX * 1.12 * clamp01(p) ** 0.75
}

export type Stage = 'grow' | 'hold' | 'fade'

export interface World {
  mode: Mode
  layers: Layer[]
  serial: number       // the next layer's birth serial
  rng: () => number
  RMAX: number
  acc: number          // Bloom: s since the last birth
  stage: Stage         // Settle
  stageT: number       // Settle: s spent in hold
  fadeMul: number      // Settle: 1 → 0 across the fade
  phaseClock: number   // Breathe: integrated phase, rad
}

function newLayer(world: World, opts: LayerOpts, R: number): Layer {
  const L = makeLayer(world.rng, opts, world.serial, R)
  world.serial++
  return L
}

/** `count` layers, biggest first, each waiting `i · stagger` before it grows. */
function settleSet(world: World, m: MotionCfg): Layer[] {
  const out: Layer[] = []
  for (let i = 0; i < m.count; i++) {
    const L = newLayer(world, m.opts, world.RMAX * (1 - (0.85 * i) / m.count))
    L.delay = i * m.timing.stagger
    out.push(L)
  }
  return out
}

function breatheRadii(world: World): void {
  for (const L of world.layers) {
    L.r = L.R * (0.86 + 0.14 * Math.sin(world.phaseClock + L.phase))
    L.alpha = 1
  }
}

export function initWorld(mode: Mode, m: MotionCfg, RMAX: number, seed: number): World {
  const world: World = {
    mode, layers: [], serial: 0, rng: mulberry32(seed), RMAX,
    acc: 0, stage: 'grow', stageT: 0, fadeMul: 1, phaseClock: 0,
  }
  if (mode === 'Bloom') {
    // Pre-age a full set so the first frame is already a flower; serial 0 is the oldest.
    for (let i = m.count - 1; i >= 0; i--) {
      const L = newLayer(world, m.opts, RMAX)
      L.p = i / m.count
      L.r = bloomRadius(L.p, RMAX)
      L.alpha = bloomAlpha(L.p)
      world.layers.push(L)
    }
  } else {
    world.layers = settleSet(world, m)
    if (mode === 'Breathe') {
      for (const L of world.layers) { L.p = 1; L.delay = 0 }
      breatheRadii(world)
    }
  }
  return world
}

function stepBloom(world: World, s: number, m: MotionCfg): void {
  const { life } = m.timing
  const gap = life / m.count
  for (const L of world.layers) L.p += s / life
  // A live `layers` increase shrinks the gap; without the clamp the banked time would burst
  // several births onto one tick.
  world.acc = Math.min(world.acc, 0.999 * gap) + s
  if (world.acc >= gap) {
    world.acc -= gap
    const L = newLayer(world, m.opts, world.RMAX)
    L.p = world.acc / life // carry the overshoot
    world.layers.push(L)
  }
  for (const L of world.layers) {
    L.r = bloomRadius(L.p, world.RMAX)
    L.alpha = bloomAlpha(L.p)
  }
  world.layers = world.layers.filter((L) => L.p < 1)
}

function stepSettle(world: World, s: number, m: MotionCfg): void {
  const { grow, hold, fade } = m.timing
  if (world.stage === 'grow') {
    for (const L of world.layers) {
      let t = s
      if (L.delay > 0) {
        const d = Math.min(L.delay, t)
        L.delay -= d
        t -= d
      }
      if (t > 0) L.p = Math.min(1, L.p + t / grow)
    }
    if (world.layers.every((L) => L.p >= 1)) { world.stage = 'hold'; world.stageT = 0 }
  } else if (world.stage === 'hold') {
    world.stageT += s
    if (world.stageT >= hold) world.stage = 'fade'
  } else {
    // The clamp is belt-and-braces: the reseed below replaces fadeMul before any alpha reads it,
    // so removing it changes nothing a test can see (mutation-checked).
    world.fadeMul = Math.max(0, world.fadeMul - s / fade)
    if (world.fadeMul <= 0) {
      world.layers = settleSet(world, m)
      world.stage = 'grow'
      world.stageT = 0
      world.fadeMul = 1
    }
  }
  for (const L of world.layers) {
    L.r = L.R * easeOutCubic(L.p)
    L.alpha = Math.min(1, 4 * L.p) * world.fadeMul
  }
}

/** Advance the world by `s` = seconds · tempo. Every timing value is read live from `m`. */
export function stepWorld(world: World, s: number, m: MotionCfg): void {
  for (const L of world.layers) L.ang += s * L.spin * m.spinKnob
  if (world.mode === 'Bloom') stepBloom(world, s, m)
  else if (world.mode === 'Settle') stepSettle(world, s, m)
  else {
    world.phaseClock += 0.25 * s
    breatheRadii(world)
  }
}

/** Reduced motion: the world's layers fully grown and still. Meant for a Settle world. */
export function staticLayout(world: World): World {
  for (const L of world.layers) {
    L.p = 1
    L.delay = 0
    L.r = L.R
    L.alpha = 1
    L.ang = L.rot0
  }
  return world
}

/** Back to front, by a key that never changes while a layer lives: Bloom by birth (older is
 *  bigger), Settle/Breathe by target R (Breathe's current radii cross). */
export function paintOrder(world: World): Layer[] {
  return world.mode === 'Bloom'
    ? [...world.layers].sort((a, b) => a.serial - b.serial)
    : [...world.layers].sort((a, b) => b.R - a.R)
}

/** Rescale to a new outer radius (resize, Size knob). `r` scales too, so a paused repaint is
 *  right before the next step recomputes it. */
export function setRMax(world: World, RMAX: number): void {
  const k = world.RMAX > 0 ? RMAX / world.RMAX : 1
  for (const L of world.layers) { L.R *= k; L.r *= k }
  world.RMAX = RMAX
}
