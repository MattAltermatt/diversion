import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../framework/rng'
import {
  createSampler, sampleBatch, setBands, inMainBodies, halveIfDue, maxBin, clearBins,
  resetSampler, HALVE_AT, RE0, RE1, IM0, IM1,
} from './sampler'

/** The probe's batch() (docs/mockups/2026-12-05-buddhabrot-probe.html), ported verbatim
 *  except: Uint32 counts, Math.floor binning and the n-1-col mirror (the probe's `|0`
 *  double-stamped row/col 0), and NO periodicity check. The oracle for sampleBatch. */
function oracle(n: number, bands: number[], seed: number, count: number): Uint32Array[] {
  const rnd = mulberry32(seed)
  const maxIter = Math.max(...bands)
  const ox = new Float64Array(maxIter + 1)
  const oy = new Float64Array(maxIter + 1)
  const h = [new Uint32Array(n * n), new Uint32Array(n * n), new Uint32Array(n * n)]
  const sy = n / (RE1 - RE0), sx = n / (IM1 - IM0)
  const [b0, b1, b2] = bands
  for (let s = 0; s < count; s++) {
    const cr = -2 + 3 * rnd(), ci = -1.5 + 3 * rnd()
    const q = (cr - 0.25) * (cr - 0.25) + ci * ci
    if (q * (q + (cr - 0.25)) < 0.25 * ci * ci || (cr + 1) * (cr + 1) + ci * ci < 0.0625) continue
    let zr = 0, zi = 0, k = 0
    for (; k < maxIter; k++) {
      const t = zr * zr - zi * zi + cr; zi = 2 * zr * zi + ci; zr = t
      ox[k] = zr; oy[k] = zi
      if (zr * zr + zi * zi > 4) break
    }
    if (k >= maxIter) continue
    const len = k + 1
    for (let j = 1; j < len; j++) {
      const row = Math.floor((ox[j] - RE0) * sy); if (row < 0 || row >= n) continue
      const c1 = Math.floor((oy[j] - IM0) * sx); if (c1 < 0 || c1 >= n) continue
      for (const c of [c1, n - 1 - c1]) {
        const i = row * n + c
        if (len <= b0) h[0][i]++
        if (len <= b1) h[1][i]++
        if (len <= b2) h[2][i]++
      }
    }
  }
  return h
}

const sum = (a: Uint32Array) => a.reduce((x, y) => x + y, 0)

describe('buddhabrot sampler', () => {
  it('matches the probe oracle (short bands)', () => {
    const s = createSampler(64, [500, 50, 10], 7)
    sampleBatch(s, 5000, Infinity)
    const o = oracle(64, [500, 50, 10], 7, 5000)
    expect(s.samples).toBe(5000)
    for (let k = 0; k < 3; k++) expect(s.h[k]).toEqual(o[k])
    expect(sum(s.h[0])).toBeGreaterThan(0)
  })

  it('matches the probe oracle (long bands, where periodicity checking bites)', () => {
    const s = createSampler(64, [5000, 500, 50], 11)
    sampleBatch(s, 50_000, Infinity)
    const o = oracle(64, [5000, 500, 50], 11, 50_000)
    for (let k = 0; k < 3; k++) expect(s.h[k]).toEqual(o[k])
    expect(sum(s.h[2])).toBeGreaterThan(0)
  })

  it('is mirror-symmetric and the bands nest', () => {
    const n = 64
    const s = createSampler(n, [500, 50, 10], 3)
    sampleBatch(s, 20_000, Infinity)
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      for (let k = 0; k < 3; k++) expect(s.h[k][r * n + c]).toBe(s.h[k][r * n + n - 1 - c])
      expect(s.h[0][r * n + c]).toBeGreaterThanOrEqual(s.h[1][r * n + c])
      expect(s.h[1][r * n + c]).toBeGreaterThanOrEqual(s.h[2][r * n + c])
    }
    expect(sum(s.h[0])).toBeGreaterThan(sum(s.h[1]))
    expect(sum(s.h[1])).toBeGreaterThan(sum(s.h[2]))
    expect(sum(s.h[2])).toBeGreaterThan(0)
  })

  it('gives the same histogram however the samples are batched', () => {
    const a = createSampler(48, [500, 50, 10], 5)
    sampleBatch(a, 1000, Infinity)
    const b = createSampler(48, [500, 50, 10], 5)
    sampleBatch(b, 400, Infinity); sampleBatch(b, 600, Infinity)
    const c = createSampler(48, [500, 50, 10], 5)
    let guard = 0
    while (c.samples < 1000 && guard++ < 100_000) sampleBatch(c, 1000 - c.samples, 2000)
    expect(guard).toBeGreaterThan(1) // the cap really did split the work
    for (const x of [b, c]) {
      expect(x.samples).toBe(1000)
      for (let k = 0; k < 3; k++) expect(x.h[k]).toEqual(a.h[k])
    }
  })

  it('always draws at least one sample, even with an iteration cap of 0', () => {
    const s = createSampler(32, [500, 50, 10], 1)
    expect(sampleBatch(s, 100, 0)).toBe(1)
    expect(sampleBatch(s, 0, 1)).toBe(0)
  })

  it('periodicity checking abandons trapped orbits early', () => {
    // Without the check, a non-escaping c outside the main bodies runs all maxIter steps.
    // Brent's doubling catches every period; a fixed save interval catches only its divisors.
    // Measured at longOrbit 20000, seed 11, 20k samples: no check 5.83M iterations, Brent
    // 0.72M (12 %), a fixed save interval of 8 (the mutant) 1.21M (21 %).
    const s = createSampler(32, [20000, 500, 50], 11)
    sampleBatch(s, 20_000, Infinity)
    const rnd = mulberry32(11)
    let full = 0
    for (let i = 0; i < 20_000; i++) {
      const cr = -2 + 3 * rnd(), ci = -1.5 + 3 * rnd()
      if (inMainBodies(cr, ci)) continue
      let zr = 0, zi = 0, k = 0
      for (; k < 20000; k++) {
        const t = zr * zr - zi * zi + cr; zi = 2 * zr * zi + ci; zr = t
        if (zr * zr + zi * zi > 4) break
      }
      full += Math.min(k + 1, 20000)
    }
    expect(s.iters).toBeLessThan(full * 0.16)
  })

  it('rejects the main cardioid and the period-2 bulb', () => {
    expect(inMainBodies(0, 0)).toBe(true)
    expect(inMainBodies(-1, 0)).toBe(true)
    expect(inMainBodies(0.24, 0)).toBe(true)
    expect(inMainBodies(-1.3, 0)).toBe(false)
    expect(inMainBodies(0.26, 0)).toBe(false)
    expect(inMainBodies(0.5, 0.5)).toBe(false)
  })

  it('raising the bands live samples exactly as a sampler built at those bands', () => {
    const s = createSampler(64, [50, 10, 5], 9)
    setBands(s, [10, 500, 50]) // unsorted on purpose: sorted descending inside
    expect(s.bands).toEqual([500, 50, 10])
    sampleBatch(s, 5000, Infinity)
    const o = oracle(64, [500, 50, 10], 9, 5000)
    for (let k = 0; k < 3; k++) expect(s.h[k]).toEqual(o[k])
  })

  it('halves every bin at 2^31 and leaves it alone below', () => {
    const s = createSampler(16, [500, 50, 10], 2)
    sampleBatch(s, 20_000, Infinity)
    const before = s.h.map((a) => a.slice())
    expect(halveIfDue(s, maxBin(s))).toBe(false)
    for (let k = 0; k < 3; k++) expect(s.h[k]).toEqual(before[k])
    s.h[0][5] = HALVE_AT
    const forced = s.h.map((a) => a.slice())
    expect(maxBin(s)).toBe(HALVE_AT)
    expect(halveIfDue(s, maxBin(s))).toBe(true)
    for (let k = 0; k < 3; k++) for (let i = 0; i < forced[k].length; i++) {
      expect(s.h[k][i]).toBe(forced[k][i] >>> 1)
    }
    expect(s.h[0][5]).toBe(2 ** 30)
  })

  it('reset clears bins and samples and replays the same stream', () => {
    const s = createSampler(32, [500, 50, 10], 4)
    sampleBatch(s, 3000, Infinity)
    const first = s.h[0].slice()
    clearBins(s)
    expect(s.samples).toBe(0)
    expect(sum(s.h[0])).toBe(0)
    resetSampler(s, 4)
    sampleBatch(s, 3000, Infinity)
    expect(s.h[0]).toEqual(first)
  })
})
