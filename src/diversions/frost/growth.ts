// Frost growth: pure sim, no DOM. Ported from docs/mockups/2026-12-18-frost-probe.html with the
// plan's Revision 2 changes (docs/superpowers/plans/2026-12-18-frost.md): fixed ticks, one segment
// per STEP of travel, family stored per segment, soft segment cap, stall end-condition.
import { mulberry32 } from '../../framework/rng'
import { NEEDLE_BRANCH_MAX } from './schema'

export type Shape = 'Plumes' | 'Needles'
export interface GrowthParams {
  shape: Shape
  speed: number
  branch: number
  cap: number
  aniso: number
  specks: number
}
export interface Tip {
  id: number
  fam: number
  x: number
  y: number
  ang: number
  len: number
  gen: number
  phi: number
  travelled: number
  rem: number
  curv: number
  nextBarb: number
  side: 1 | -1
}

export const TICK = 1 / 60
export const STEP = 1.5
export const FINE = 3
export const COARSE = 12
/** x1, y1, x2, y2, gen, key, fam */
export const STRIDE = 7
/** Per-STEP heading noise and hex pull, recalibrated from the probe's per-call values at the
 * capture's ~0.73 px warp steps (noise ∝ √step, pull ∝ step). */
export const NOISE = 0.072
export const PULL = 0.082
/** Sim seconds at speed 1 over which a stall is judged. */
export const STALL_WINDOW = 60
/** Cover gained across the stall window below which growth is considered finished. */
export const STALL_GAIN = 0.005
/** Grow phase backstops, in growth-seconds (sim seconds × speed, so a speed change mid-night moves
 * the clock's rate, never its reading): stop spawning, then end even with tips alive. */
export const CLOSE_AFTER = 420
export const END_AFTER = 480
/** Needles' Branchiness ceiling (owner call 2026-12-18), declared in schema.ts so the help text
 * quotes it. Measured at 1728x1080 at the default depth: at 1.3 a night finishes on its own in
 * 145-188 s; at 1.4 it runs into the soft cap within a minute, and by 1.6 the hard cap (a needle's
 * children scale as b^1.5 in count x length, so it goes supercritical). Stem length is the same
 * lever, which is why Frost depth may only SHORTEN needles (see reach). */
export { NEEDLE_BRANCH_MAX }
/** Fraction of segCap at which the night closes: no more spawns or barbs, live tips finish. */
export const SOFT_CAP = 0.75
export const TIP_CAP = 6000
export const SEG_PER_PX2 = 0.25

const HEX = Math.PI / 3
const TAU = Math.PI * 2
const MAX_GEN: Record<Shape, number> = { Plumes: 2, Needles: 3 }
const GEN_SPEED = [1, 0.8, 0.6, 0.6]

export interface Growth {
  w: number
  h: number
  rnd: () => number
  tips: Tip[]
  nextId: number
  fine: Int32Array
  gw: number
  gh: number
  coarse: Uint8Array
  cw: number
  ch: number
  coarseFilled: number
  segs: Float32Array
  segN: number
  segCap: number
  segCapAuto: boolean
  fresh: number
  fogFresh: number
  spawnAcc: number
  specksLeft: number
  speckT: number
  elapsed: number
  ticks: number
  spawned: number
  coverHist: number[]
  /** Test seam: false gates edge, frost and speck spawns and spawnAcc. */
  spawning: boolean
  /** An end condition fired: no more spawns or barbs; done latches once the live tips finish. */
  closing: boolean
  done: boolean
}

export function edgeDist(g: Growth, x: number, y: number): number {
  return Math.min(x, y, g.w - x, g.h - y)
}

export function coverage(g: Growth): number {
  return g.coarseFilled / (g.cw * g.ch)
}

function sizeGrids(g: Growth, w: number, h: number): void {
  g.w = w
  g.h = h
  g.gw = Math.ceil(w / FINE)
  g.gh = Math.ceil(h / FINE)
  g.fine = new Int32Array(g.gw * g.gh)
  g.cw = Math.ceil(w / COARSE)
  g.ch = Math.ceil(h / COARSE)
  g.coarse = new Uint8Array(g.cw * g.ch)
  g.coarseFilled = 0
}

export function createGrowth(
  w: number, h: number, seed: number, night: number, p: GrowthParams, segCap?: number,
): Growth {
  const g = {
    rnd: mulberry32(seed + night * 7919),
    tips: [], nextId: 1,
    segs: new Float32Array(STRIDE * 65536), segN: 0,
    segCap: segCap ?? Math.ceil(SEG_PER_PX2 * w * h), segCapAuto: segCap === undefined,
    fresh: 0, fogFresh: 0,
    spawnAcc: 0, specksLeft: p.specks, speckT: 2, elapsed: 0, ticks: 0, spawned: 0,
    coverHist: [], spawning: true, closing: false, done: false,
  } as unknown as Growth
  sizeGrids(g, w, h)
  for (let i = 0; i < 10; i++) spawnEdge(g, p)
  return g
}

const nearestHex = (a: number, phi: number) => phi + Math.round((a - phi) / HEX) * HEX
const scale = (g: Growth) => Math.min(g.w, g.h) / 900

export function makeTip(
  g: Growth, p: GrowthParams, x: number, y: number, ang: number, len: number,
  gen: number, phi: number, side?: 1 | -1, fam?: number,
): Tip {
  const plume = p.shape === 'Plumes'
  const rnd = g.rnd
  const id = g.nextId++
  return {
    id, fam: fam || id, x, y, ang, len, gen, phi, travelled: 0, rem: 0,
    curv: plume ? (rnd() - 0.5) * 0.012 * (gen === 0 ? 1 : 2) : 0,
    nextBarb: plume ? 2 + rnd() * 3 : 8 + rnd() * 14,
    side: side || (rnd() < 0.5 ? 1 : -1),
  }
}

/** Stem length factor: the Frost depth slider's visible half (the `cap` field). 1 at the default
 * 0.8, so the default pane is unchanged; 0.5 leaves a rim, 0.95 sends plumes deep into the glass.
 * Needles only ever shorten: their children scale with stem length, so a longer needle at
 * Branchiness 1.3 goes supercritical exactly like a higher Branchiness (8/8 seeds hit SOFT_CAP at
 * depth 0.95 before this clamp); their cover already follows the limit itself. */
export function reach(p: GrowthParams): number {
  const r = Math.pow(p.cap / 0.8, 1.6)
  return p.shape === 'Needles' ? Math.min(1, r) : r
}

/** Sprouts off existing ice follow depth on Plumes (else a low depth is no rim); needles keep full
 * length, since short sprouts never reach their first branch (4 in 5 segments bare at depth 0.3). */
function sprout(p: GrowthParams): number {
  return p.shape === 'Plumes' ? reach(p) : 1
}

function spawnEdge(g: Growth, p: GrowthParams): void {
  const rnd = g.rnd
  const side = (rnd() * 4) | 0
  let t = Math.pow(rnd(), 1.7)
  if (rnd() < 0.5) t = 1 - t // biased toward the corners
  let x: number, y: number, nx: number, ny: number
  if (side === 0) { x = t * g.w; y = 0; nx = 0; ny = 1 }
  else if (side === 1) { x = g.w; y = t * g.h; nx = -1; ny = 0 }
  else if (side === 2) { x = t * g.w; y = g.h; nx = 0; ny = -1 }
  else { x = 0; y = t * g.h; nx = 1; ny = 0 }
  const phi = rnd() * HEX
  let ang = Math.atan2(ny, nx) + (rnd() - 0.5) * 1.6
  if (p.shape === 'Needles') ang = nearestHex(ang, phi)
  const len = (140 + rnd() * 360) * scale(g) * reach(p)
  g.tips.push(makeTip(g, p, x, y, ang, len, 0, phi))
  g.spawned++
}

function spawnFromFrost(g: Growth, p: GrowthParams): void {
  if (g.segN === 0) return
  const rnd = g.rnd
  const o = ((rnd() * g.segN) | 0) * STRIDE
  const phi = rnd() * HEX
  const ang = nearestHex(rnd() * TAU, phi)
  g.tips.push(makeTip(g, p, g.segs[o + 2], g.segs[o + 3], ang, (60 + rnd() * 160) * scale(g) * sprout(p), 1, phi))
  g.spawned++
}

function spawnSpeck(g: Growth, p: GrowthParams): void {
  const rnd = g.rnd
  const x = g.w * (0.15 + 0.7 * rnd())
  const y = g.h * (0.15 + 0.7 * rnd())
  const phi = rnd() * HEX
  const arm = (40 + rnd() * 90) * scale(g)
  const fam = g.nextId
  for (let k = 0; k < 6; k++) {
    const t = makeTip(g, p, x, y, phi + k * HEX, arm * (0.7 + 0.6 * rnd()), 0, phi, undefined, fam)
    t.curv *= 0.3
    g.tips.push(t)
  }
  g.spawned++
}

function markCoarse(g: Growth, x: number, y: number): void {
  const cx = (x / COARSE) | 0
  const cy = (y / COARSE) | 0
  if (cx < 0 || cy < 0 || cx >= g.cw || cy >= g.ch) return
  const k = cy * g.cw + cx
  if (!g.coarse[k]) { g.coarse[k] = 1; g.coarseFilled++ }
}

function pushSeg(g: Growth, x1: number, y1: number, x2: number, y2: number, gen: number, fam: number): void {
  if ((g.segN + 1) * STRIDE > g.segs.length) {
    const s = new Float32Array(g.segs.length * 2)
    s.set(g.segs)
    g.segs = s
  }
  const o = g.segN * STRIDE
  const s = g.segs
  s[o] = x1; s[o + 1] = y1; s[o + 2] = x2; s[o + 3] = y2; s[o + 4] = gen
  s[o + 5] = Math.max(0, edgeDist(g, x2, y2)) + g.rnd() * 26 // thaw key: in from the frame, jittered
  s[o + 6] = fam
  g.segN++
}

/** Advance one tip by distance d, in whole STEP moves. Returns false when the tip ends. */
export function stepTip(g: Growth, p: GrowthParams, t: Tip, d: number): boolean {
  const plume = p.shape === 'Plumes'
  const maxGen = MAX_GEN[p.shape]
  const rnd = g.rnd
  t.rem += d
  while (t.rem >= STEP) {
    t.rem -= STEP
    if (plume) {
      t.ang += t.curv * STEP + (rnd() - 0.5) * NOISE
      const target = nearestHex(t.ang, t.phi)
      t.ang += (target - t.ang) * p.aniso * PULL
    }
    const nx = t.x + Math.cos(t.ang) * STEP
    const ny = t.y + Math.sin(t.ang) * STEP
    if (nx < -2 || ny < -2 || nx > g.w + 2 || ny > g.h + 2) return false
    const gx = (nx / FINE) | 0
    const gy = (ny / FINE) | 0
    if (gx >= 0 && gy >= 0 && gx < g.gw && gy < g.gh) {
      const k = gy * g.gw + gx
      const o = g.fine[k]
      // a stem never stops on its own family's ice; only another stem's ice blocks it
      if (o && o !== t.fam && t.travelled > 5) return false
      g.fine[k] = t.fam
    }
    pushSeg(g, t.x, t.y, nx, ny, t.gen, t.fam)
    markCoarse(g, nx, ny)
    t.x = nx; t.y = ny; t.travelled += STEP; t.len -= STEP
    if (t.len <= 0) return false
    if (t.gen < maxGen && t.travelled >= t.nextBarb && !g.closing) barb(g, p, t, plume)
  }
  return true
}

function barb(g: Growth, p: GrowthParams, t: Tip, plume: boolean): void {
  const rnd = g.rnd
  const b = plume ? p.branch : Math.min(p.branch, NEEDLE_BRANCH_MAX)
  if (plume) {
    const spacing = (t.gen === 0 ? 5.5 : 7.5) / Math.max(0.2, b)
    t.nextBarb = t.travelled + spacing * (0.7 + 0.6 * rnd())
    const ratio = t.gen === 0 ? 0.22 : 0.4
    const bl = Math.min(t.len * 0.9, t.gen === 0 ? 34 : 9) * ratio * 4 * (0.45 + 0.55 * rnd()) * Math.sqrt(b)
    if (bl > 2.5) {
      const a = t.ang + t.side * HEX * (0.85 + 0.3 * rnd())
      const c = makeTip(g, p, t.x, t.y, a, bl, t.gen + 1, t.phi, t.side, t.fam)
      c.curv = t.curv * 0.5 + t.side * 0.01
      g.tips.push(c)
    }
    t.side = t.side === 1 ? -1 : 1
  } else {
    t.nextBarb = t.travelled + (10 + rnd() * 22) / Math.max(0.2, b)
    const bl = t.len * (0.35 + 0.35 * rnd()) * Math.sqrt(b)
    if (bl > 4) {
      const sd = rnd() < 0.5 ? 1 : -1
      g.tips.push(makeTip(g, p, t.x, t.y, t.ang + sd * HEX, bl, t.gen + 1, t.phi, undefined, t.fam))
      if (rnd() < 0.45) g.tips.push(makeTip(g, p, t.x, t.y, t.ang - sd * HEX, bl * 0.8, t.gen + 1, t.phi, undefined, t.fam))
    }
  }
}

/** One fixed TICK of growth. */
export function tick(g: Growth, p: GrowthParams): void {
  if (g.done) return
  const cov = coverage(g) // read at the start of the tick: spawning decisions use this value
  const room = Math.max(0, 1 - cov / p.cap)
  const slow = Math.max(0.12, Math.pow(room, 0.6))
  if (g.spawning && !g.closing && room > 0) {
    // new stems keep arriving while there is glass left
    g.spawnAcc += TICK * 1.6 * p.speed * room * (g.w + g.h) / 1500
    while (g.spawnAcc >= 1) {
      g.spawnAcc -= 1
      if (g.rnd() < 0.7) spawnEdge(g, p)
      else spawnFromFrost(g, p)
    }
    g.speckT -= TICK
    if (g.specksLeft > 0 && g.speckT <= 0) {
      spawnSpeck(g, p)
      g.specksLeft--
      g.speckT = 6 + g.rnd() * 14
    }
  }
  const v = 22 * p.speed * slow * TICK
  const next: Tip[] = []
  // for..of also visits children appended during this loop, so they step this tick too; that is
  // part of the draw order every seed depends on
  for (const t of g.tips) if (stepTip(g, p, t, v * GEN_SPEED[t.gen])) next.push(t)
  g.tips = next
  if (g.tips.length > TIP_CAP) g.tips.length = TIP_CAP

  g.ticks++
  g.elapsed += TICK * p.speed
  if (g.ticks % 60 === 0) g.coverHist.push(coverage(g))
  updateEnd(g, p)
}

function stalled(g: Growth, p: GrowthParams): boolean {
  const win = Math.ceil(STALL_WINDOW / p.speed)
  const n = g.coverHist.length
  if (n <= win) return false
  if (g.coverHist[n - 1] - g.coverHist[n - 1 - win] >= STALL_GAIN) return false
  for (const t of g.tips) if (t.gen === 0) return false
  return true
}

function updateEnd(g: Growth, p: GrowthParams): void {
  if (g.segN >= g.segCap) { g.tips = []; g.closing = true; g.done = true; return }
  // the cap needs no flag: at it room is 0, so nothing spawns
  if (!g.closing && (g.elapsed >= CLOSE_AFTER || g.segN >= SOFT_CAP * g.segCap || stalled(g, p))) {
    g.closing = true
  }
  if (g.tips.length === 0 && (g.closing || coverage(g) >= p.cap)) g.done = true
  if (g.elapsed >= END_AFTER) g.done = true
}

/** Stamp a segment's cells into the fine and coarse grids (used by remap). */
function stampSeg(g: Growth, x1: number, y1: number, x2: number, y2: number, fam: number): void {
  const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (FINE / 2)))
  for (let i = 0; i <= n; i++) {
    const x = x1 + ((x2 - x1) * i) / n
    const y = y1 + ((y2 - y1) * i) / n
    const gx = (x / FINE) | 0
    const gy = (y / FINE) | 0
    if (gx >= 0 && gy >= 0 && gx < g.gw && gy < g.gh) g.fine[gy * g.gw + gx] = fam
    markCoarse(g, x, y)
  }
}

/** Rescale the store and tips to a new size, recompute thaw keys, and rebuild both grids. */
export function remap(g: Growth, w: number, h: number): void {
  const sx = w / g.w
  const sy = h / g.h
  const s = g.segs
  const oldW = g.w
  const oldH = g.h
  const keys = new Float32Array(g.segN)
  for (let i = 0, o = 0; i < g.segN; i++, o += STRIDE) {
    const edgeOld = Math.max(0, Math.min(s[o + 2], s[o + 3], oldW - s[o + 2], oldH - s[o + 3]))
    keys[i] = s[o + 5] - edgeOld
  }
  sizeGrids(g, w, h)
  if (g.segCapAuto) g.segCap = Math.ceil(SEG_PER_PX2 * w * h)
  for (let i = 0, o = 0; i < g.segN; i++, o += STRIDE) {
    s[o] *= sx; s[o + 1] *= sy; s[o + 2] *= sx; s[o + 3] *= sy
    s[o + 5] = Math.max(0, edgeDist(g, s[o + 2], s[o + 3])) + keys[i]
    stampSeg(g, s[o], s[o + 1], s[o + 2], s[o + 3], s[o + 6])
  }
  for (const t of g.tips) { t.x *= sx; t.y *= sy }
  g.coverHist = []
}
