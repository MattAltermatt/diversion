// Buddhabrot sampler: draws c uniformly over the Mandelbrot box, iterates z <- z^2 + c, and
// stamps every point of each ESCAPING orbit into per-band histograms (band k holds orbits of
// length <= bands[k]; bands sorted descending, so they nest and band 0 holds everything).
// Pure: no DOM, no clock. Same seed + same sample count => identical histograms, however the
// samples were batched — every sample completes inside the call that starts it.
import { mulberry32 } from '../../framework/rng'

/** View window: real axis vertical, Re = -2 (the "head") at the top, the figure upright. */
export const RE0 = -2.05
export const RE1 = 1.15
export const IM0 = -1.6
export const IM1 = 1.6

/** Orbit buffers are sized once at the schema maximum (20000) + 1, so raising a band live
 *  can never write past them. */
export const ORBIT_CAP = 20001

/** Brent periodicity tolerance: an orbit that returns within this of a saved point is
 *  periodic, so it can never escape and is abandoned early. */
const PERIOD_EPS = 1e-13

export const HALVE_AT = 2 ** 31

export interface Sampler {
  n: number
  bands: number[]
  /** h[k][row * n + col] — orbit points of length <= bands[k]. */
  h: Uint32Array[]
  /** Every drawn c, rejected ones included (the crisp count is calibrated on that). */
  samples: number
  /** Iterations spent, all time (work accounting for the bench and the cap). */
  iters: number
  rnd: () => number
  ox: Float64Array
  oy: Float64Array
}

/** The main cardioid and the period-2 bulb never escape: reject them analytically. */
export function inMainBodies(cr: number, ci: number): boolean {
  const x = cr - 0.25
  const q = x * x + ci * ci
  if (q * (q + x) < 0.25 * ci * ci) return true
  return (cr + 1) * (cr + 1) + ci * ci < 0.0625
}

function sortedBands(bands: readonly number[]): number[] {
  if (bands.length < 2) throw new Error('buddhabrot: need at least two bands')
  return [...bands]
    .map((b) => Math.max(1, Math.min(ORBIT_CAP - 1, Math.floor(b))))
    .sort((a, b) => b - a)
}

export function createSampler(n: number, bands: readonly number[], seed: number): Sampler {
  const sorted = sortedBands(bands)
  return {
    n,
    bands: sorted,
    h: sorted.map(() => new Uint32Array(n * n)),
    samples: 0,
    iters: 0,
    rnd: mulberry32(seed),
    ox: new Float64Array(ORBIT_CAP),
    oy: new Float64Array(ORBIT_CAP),
  }
}

/** Replace the band limits (sorted descending). Bins are untouched: the caller starts a new
 *  exposure when bands change. The band count must stay the same. */
export function setBands(s: Sampler, bands: readonly number[]): void {
  const sorted = sortedBands(bands)
  if (sorted.length !== s.h.length) throw new Error('buddhabrot: band count changed')
  s.bands = sorted
}

/** Zero every bin and the sample count, and reseed the stream: a fresh exposure. */
export function resetSampler(s: Sampler, seed: number): void {
  clearBins(s)
  s.rnd = mulberry32(seed)
}

export function clearBins(s: Sampler): void {
  for (const h of s.h) h.fill(0)
  s.samples = 0
}

/**
 * Draw up to `count` samples, stopping between samples once `iterCap` iterations have been
 * spent (always at least one sample when count >= 1). Returns how many were drawn.
 */
export function sampleBatch(s: Sampler, count: number, iterCap: number): number {
  const { n, ox, oy, h, bands } = s
  const nb = bands.length
  const maxIter = bands[0]
  const sy = n / (RE1 - RE0)
  const sx = n / (IM1 - IM0)
  const rnd = s.rnd
  let iters = 0
  let drawn = 0
  while (drawn < count && (drawn === 0 || iters < iterCap)) {
    const cr = -2 + 3 * rnd()
    const ci = -1.5 + 3 * rnd()
    drawn++
    if (inMainBodies(cr, ci)) continue
    let zr = 0
    let zi = 0
    let sr = 0
    let si = 0
    let lim = 8
    let cnt = 0
    let k = 0
    let escaped = false
    for (; k < maxIter; k++) {
      const t = zr * zr - zi * zi + cr
      zi = 2 * zr * zi + ci
      zr = t
      ox[k] = zr
      oy[k] = zi
      if (zr * zr + zi * zi > 4) { escaped = true; break }
      if (Math.abs(zr - sr) < PERIOD_EPS && Math.abs(zi - si) < PERIOD_EPS) break
      if (++cnt === lim) { cnt = 0; lim *= 2; sr = zr; si = zi }
    }
    iters += k + 1
    if (!escaped) continue
    const len = k + 1
    // How many bands this orbit belongs to: bands are descending, so it is a prefix.
    let m = 0
    while (m < nb && len <= bands[m]) m++
    if (m === 0) continue
    // ox[0] is z1 = c itself: stamping it paints the sampling box as a rectangle.
    for (let j = 1; j < len; j++) {
      const row = Math.floor((ox[j] - RE0) * sy)
      if (row < 0 || row >= n) continue
      const col = Math.floor((oy[j] - IM0) * sx)
      if (col < 0 || col >= n) continue
      const i1 = row * n + col
      const i2 = row * n + (n - 1 - col) // mirror: the figure is symmetric in Im
      for (let b = 0; b < m; b++) {
        const hb = h[b]
        hb[i1]++
        hb[i2]++
      }
    }
  }
  s.samples += drawn
  s.iters += iters
  return drawn
}

/** Exact max of band 0 — the global max, since every band nests inside it. */
export function maxBin(s: Sampler): number {
  const a = s.h[0]
  let m = 0
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]
  return m
}

/** Halve every bin when the max reaches 2^31, so Uint32 never wraps. The tone map is
 *  scale-invariant, so nothing visible changes. Returns whether it halved. */
export function halveIfDue(s: Sampler, max: number): boolean {
  if (max < HALVE_AT) return false
  for (const a of s.h) for (let i = 0; i < a.length; i++) a[i] >>>= 1
  return true
}
