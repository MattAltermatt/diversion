import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../framework/rng'
import { createSampler, sampleBatch, maxBin, type Sampler } from './sampler'
import {
  buildLook, computeLevels, toneAll, subsampleQuantiles, LUT_CAP, QBINS, STRIDE, WHITE_Q,
  type ToneParams,
} from './tonemap'

const BASE: ToneParams = {
  colorMode: 'Nebula',
  longColor: '#ff0000',
  midColor: '#00ff00',
  shortColor: '#0000ff',
  palette: ['#203040', '#808080', '#f0e0c0'],
  background: '#050507',
  gamma: 0.5,
  blackPoint: 0.6,
  brightness: 1,
  develop: false,
}

/** A sampler whose bins the test writes by hand. */
function handSampler(n: number, samples: number): Sampler {
  const s = createSampler(n, [500, 50, 10], 1)
  s.samples = samples
  return s
}

/** Exact quantile by sort, same rank rule as subsampleQuantiles: the ceil((1-p)·m)-th largest. */
function exactQuantile(sortedDesc: number[], p: number): number {
  const need = (1 - p) * sortedDesc.length
  const idx = Math.max(0, Math.ceil(need) - 1)
  return sortedDesc[Math.min(idx, sortedDesc.length - 1)]
}

function expectWithinOneLogBin(est: number, exact: number, max: number) {
  if (exact === 0) { expect(est).toBe(0); return }
  const bin = Math.log1p(max) / QBINS
  const d = Math.log1p(est) - Math.log1p(exact)
  expect(d).toBeGreaterThanOrEqual(-1e-9)
  expect(d).toBeLessThanOrEqual(bin + 1e-9)
}

const PS = [0.3, 0.5, 0.65, 0.8, 0.95, 0.99, WHITE_Q]

describe('subsampleQuantiles', () => {
  // >= 50 % zeros, heavy-tailed non-zeros (like a Buddhabrot histogram).
  const rnd = mulberry32(42)
  const data = new Uint32Array(100_000)
  for (let i = 0; i < data.length; i++) {
    data[i] = rnd() < 0.58 ? 0 : Math.floor(Math.exp(rnd() * 9))
  }
  const zeros = data.reduce((z, v) => z + (v === 0 ? 1 : 0), 0)

  it('the fixture is at least half zeros (the case the plan calls out)', () => {
    expect(zeros / data.length).toBeGreaterThanOrEqual(0.5)
  })

  it('stride 1: every quantile within one log bin of an exact sort, zeros ranked', () => {
    const sorted = [...data].sort((a, b) => b - a)
    const est = subsampleQuantiles(data, PS, 1)
    PS.forEach((p, i) => expectWithinOneLogBin(est[i], exactQuantile(sorted, p), sorted[0]))
    // 0.3 and 0.5 land among the 58 % zeros; 0.65 and up do not — so zeros really are counted.
    expect(est[0]).toBe(0)
    expect(est[1]).toBe(0)
    expect(est[2]).toBeGreaterThan(0)
  })

  it('stride 17: within one log bin of an exact sort of the same subsample', () => {
    const sub: number[] = []
    for (let j = 0; j < data.length; j += STRIDE) sub.push(data[j])
    sub.sort((a, b) => b - a)
    const est = subsampleQuantiles(data, PS)
    PS.forEach((p, i) => expectWithinOneLogBin(est[i], exactQuantile(sub, p), sub[0]))
  })

  it('an all-zero array gives 0 for every quantile', () => {
    expect(subsampleQuantiles(new Uint32Array(1000), PS)).toEqual(PS.map(() => 0))
  })
})

describe('computeLevels', () => {
  it('an all-zero band gives black 0, white 1', () => {
    const lv = computeLevels(handSampler(32, 100), BASE, 1e6)
    expect(lv.black).toEqual([0, 0, 0])
    expect(lv.white).toEqual([1, 1, 1])
  })

  // A real developed histogram: n=256, 2M samples (~2-3 s).
  const real = createSampler(256, [5000, 500, 50], 7)
  sampleBatch(real, 2_000_000, Infinity)

  it('stride-17 levels are within 10 % of full-pass levels on a real histogram', () => {
    const lv = computeLevels(real, BASE, 1)
    for (let k = 0; k < 3; k++) {
      const [b, w] = subsampleQuantiles(real.h[k], [BASE.blackPoint, WHITE_Q], 1)
      const full = Math.max(b + 1, w)
      expect(lv.white[k]).toBeGreaterThan(1) // non-vacuity: the band is lit
      expect(Math.abs(lv.white[k] - full) / full).toBeLessThan(0.1)
      expect(Math.abs(lv.black[k] - b) / Math.max(1, b)).toBeLessThan(0.1)
    }
    expect(lv.black[0]).toBeGreaterThan(0) // non-vacuity: black is not the trivial 0
  })

  it('develop scales white by exactly crisp / samples and leaves black alone', () => {
    const off = computeLevels(real, BASE, 1)
    const crisp = real.samples * 8
    const on = computeLevels(real, { ...BASE, develop: true }, crisp)
    for (let k = 0; k < 3; k++) {
      expect(on.black[k]).toBe(off.black[k])
      expect(on.white[k] / off.white[k]).toBeCloseTo(crisp / real.samples, 10)
    }
    // Past crisp, develop does nothing.
    const done = computeLevels(real, { ...BASE, develop: true }, real.samples / 2)
    expect(done.white).toEqual(off.white)
  })

  it('at samples = 0 with develop on, levels are finite and every LUT stays within the cap', () => {
    const s = handSampler(64, 0)
    const lv = computeLevels(s, { ...BASE, develop: true }, 6e7)
    for (let k = 0; k < 3; k++) {
      expect(Number.isFinite(lv.black[k])).toBe(true)
      expect(Number.isFinite(lv.white[k])).toBe(true)
      expect(lv.white[k]).toBeGreaterThan(LUT_CAP) // non-vacuity: the cap is what binds
      expect(lv.lut[k].length).toBeLessThanOrEqual(LUT_CAP)
      expect(lv.lutLen[k]).toBeLessThanOrEqual(lv.lut[k].length)
    }
  })

  it('reusing a Levels keeps its LUT buffers (no per-tick allocation)', () => {
    const lv = computeLevels(real, BASE, 1)
    const bufs = [...lv.lut]
    const again = computeLevels(real, BASE, 1, lv)
    expect(again).toBe(lv)
    for (let k = 0; k < 3; k++) expect(again.lut[k]).toBe(bufs[k])
  })
})

/** One-pixel-per-band helper: tone an n×n hand sampler and return pixel 0. */
function px(s: Sampler, p: ToneParams, crisp = 1): number[] {
  const out = new Uint8ClampedArray(4 * s.n * s.n)
  toneAll(out, s, computeLevels(s, p, crisp), buildLook(p))
  return [out[0], out[1], out[2], out[3]]
}

/** A 32×32 sampler where pixel 0 holds `counts[k]` per band and two other subsampled bins hold
 *  1000 in every band, so white is ~1000 (black 0 at blackPoint 0.6: most bins are zero). */
function litSampler(counts: [number, number, number]): Sampler {
  const s = handSampler(32, 1e9)
  for (let k = 0; k < 3; k++) { s.h[k][0] = counts[k]; s.h[k][STRIDE] = 1000; s.h[k][2 * STRIDE] = 1000 }
  return s
}

describe('toneAll', () => {
  it('Nebula, v = 0 everywhere: every pixel is the background (5,5,7), alpha 255', () => {
    const s = handSampler(16, 1000)
    const out = new Uint8ClampedArray(4 * 16 * 16).fill(99)
    toneAll(out, s, computeLevels(s, BASE, 1), buildLook(BASE))
    for (let q = 0; q < out.length; q += 4) {
      expect([out[q], out[q + 1], out[q + 2], out[q + 3]]).toEqual([5, 5, 7, 255])
    }
  })

  it('Nebula, only the long band lit: pure long colour over the background', () => {
    const p = { ...BASE, longColor: '#c08040' }
    const [r, g, b, a] = px(litSampler([1000, 0, 0]), p)
    // bg + (255 - bg) · long/255 at v = 1
    expect(r).toBe(Math.round(5 + 250 * (0xc0 / 255)))
    expect(g).toBe(Math.round(5 + 250 * (0x80 / 255)))
    expect(b).toBe(Math.round(7 + 248 * (0x40 / 255)))
    expect(a).toBe(255)
  })

  it('Nebula, pure RGB bands all at v = 1: white', () => {
    expect(px(litSampler([1000, 1000, 1000]), BASE)).toEqual([255, 255, 255, 255])
  })

  it('Ramp: v = 0 is the background, v = 1 is the last palette stop', () => {
    const p: ToneParams = { ...BASE, colorMode: 'Ramp' }
    const dark = handSampler(32, 1e9)
    expect(px(dark, p)).toEqual([5, 5, 7, 255]) // palette[0] is #203040, not the background
    expect(px(litSampler([1000, 0, 0]), p)).toEqual([0xf0, 0xe0, 0xc0, 255])
  })

  it('Ramp: a mid-tone pixel is ramp(v) itself, as in the approved probe — no second ·v', () => {
    const p: ToneParams = { ...BASE, colorMode: 'Ramp', palette: ['#050507', '#aa3214', '#fff0c8'] }
    const s = litSampler([0, 0, 0])
    s.h[0][1] = 300 // white ≈ 1000, so v is well inside (0, 1)
    const levels = computeLevels(s, p, 1)
    const look = buildLook(p)
    const v = levels.lut[0][300]
    expect(v).toBeGreaterThan(0.2)
    expect(v).toBeLessThan(0.8)
    const out = new Uint8ClampedArray(4 * s.n * s.n)
    toneAll(out, s, levels, look)
    const i = Math.round(v * 255) * 3
    expect([out[4], out[5], out[6]]).toEqual([look.ramp[i], look.ramp[i + 1], look.ramp[i + 2]])
  })

  it('brightness scales the UNclamped ratio (the probe formula): a bin past white still reaches 1', () => {
    // white ≈ 1000 (set by the subsampled bins); bin 1 is not subsampled and holds 4× white.
    // probe: min(1, 4^0.5 · 0.5) = 1. Clamping the ratio first would give 0.5.
    const s = litSampler([0, 0, 0])
    for (let k = 0; k < 3; k++) s.h[k][1] = 4000
    const p = { ...BASE, brightness: 0.5 }
    const out = new Uint8ClampedArray(4 * s.n * s.n)
    toneAll(out, s, computeLevels(s, p, 1), buildLook(p))
    expect([out[4], out[5], out[6]]).toEqual([255, 255, 255])
  })

  it('LUT tone equals a Math.pow reference within 1/255, including counts past the table', () => {
    // develop at few samples pushes white far past LUT_CAP, so hot counts leave the table;
    // brightness < 1 makes counts above white still matter.
    const n = 64
    const s = handSampler(n, 10)
    const rnd = mulberry32(3)
    const N = n * n
    // Real histograms nest (h0 >= h1 >= h2) and toneAll relies on it; so does this fixture.
    for (let j = 0; j < N; j++) {
      s.h[0][j] = rnd() < 0.3 ? 0 : Math.floor(Math.exp(rnd() * 16))
      s.h[1][j] = Math.floor(s.h[0][j] * (0.5 + 0.5 * rnd()))
      s.h[2][j] = Math.floor(s.h[1][j] * (0.5 + 0.5 * rnd()))
    }
    for (let k = 0; k < 3; k++) {
      const h = s.h[k]
      h[0] = LUT_CAP - 1; h[1] = LUT_CAP; h[2] = LUT_CAP + 1; h[3] = 4_000_000_000
    }
    const p: ToneParams = { ...BASE, develop: true, gamma: 0.7, brightness: 0.8 }
    const crisp = 2e4
    const lv = computeLevels(s, p, crisp)
    expect(lv.lutLen[0]).toBe(LUT_CAP) // the table is capped, so counts >= LUT_CAP use the formula
    const out = new Uint8ClampedArray(4 * N)
    toneAll(out, s, lv, buildLook(p))
    let past = 0
    for (let j = 0; j < N; j++) {
      let R = 0, G = 0, B = 0
      for (let k = 0; k < 3; k++) {
        const c = s.h[k][j]
        if (c >= LUT_CAP) past++
        const v = Math.min(1, Math.pow(Math.max(0, (c - lv.black[k]) / (lv.white[k] - lv.black[k])), p.gamma) * p.brightness)
        if (k === 0) R = v; else if (k === 1) G = v; else B = v
      }
      expect(Math.abs(out[4 * j] - (5 + 250 * Math.min(1, R)))).toBeLessThanOrEqual(1)
      expect(Math.abs(out[4 * j + 1] - (5 + 250 * Math.min(1, G)))).toBeLessThanOrEqual(1)
      expect(Math.abs(out[4 * j + 2] - (7 + 248 * Math.min(1, B)))).toBeLessThanOrEqual(1)
    }
    expect(past).toBeGreaterThan(10) // non-vacuity: the formula path was exercised
  })
})

describe('toneAll in slices', () => {
  it('toning in uneven slices equals toning the whole image, in both modes', () => {
    const n = 96
    const s = createSampler(n, [5000, 500, 50], 5)
    sampleBatch(s, 40_000, Infinity)
    for (const colorMode of ['Nebula', 'Ramp'] as const) {
      const p: ToneParams = { ...BASE, colorMode }
      const lv = computeLevels(s, p, 1e6, undefined, maxBin(s))
      const look = buildLook(p)
      const whole = new Uint8ClampedArray(4 * n * n)
      toneAll(whole, s, lv, look)
      const sliced = new Uint8ClampedArray(4 * n * n)
      for (let from = 0; from < n * n; from += 1000) toneAll(sliced, s, lv, look, from, Math.min(n * n, from + 1000))
      expect(sliced).toEqual(whole)
      expect(whole.some((x, i) => i % 4 !== 3 && x > 40)).toBe(true) // non-vacuity: something is lit
    }
  })
})

