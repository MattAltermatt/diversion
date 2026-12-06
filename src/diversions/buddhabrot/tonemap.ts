// Tone map: histogram counts -> RGBA. Pure: no DOM, no clock.
//
// Levels come from a strided subsample (every 17th bin) through a 512-bin log histogram, with
// ZEROS INCLUDED in the rank — so while most of the image is empty the black point is 0 and the
// haze is not stretched to fill the frame. Each band then tones through a count -> v lookup
// table (capped at LUT_CAP entries; hotter counts use the formula directly), which replaces a
// per-pixel Math.pow in the hot loop.
//
// v(count) = min(1, max(0, (count - black) / (white - black))^gamma * brightness) — the probe's
// formula exactly (docs/mockups/2026-12-05-buddhabrot-probe.html, tonemap()): the ratio is not
// clamped at 1 before the brightness scale, so with brightness < 1 a bin hotter than white still
// brightens toward 1 instead of flattening at `brightness`.
import { parseHex6 } from '../../framework/color'
import type { Sampler } from './sampler'

/** The structural slice of the config the tone map reads (the schema flattens into this). */
export interface ToneParams {
  colorMode: 'Nebula' | 'Ramp'
  longColor: string
  midColor: string
  shortColor: string
  palette: string[]
  background: string
  gamma: number
  blackPoint: number
  brightness: number
  develop: boolean
}

/** Parsed colours, ready for the per-pixel pass. */
export interface Look {
  mode: 'Nebula' | 'Ramp'
  /** Background, 0..255 per channel. */
  bg: [number, number, number]
  /** Per band, the band colour 0..1 per channel (Nebula). */
  bandRgb: [number, number, number][]
  /** 256 RGB triples, 0..255 (Ramp). */
  ramp: Uint8Array
}

/** Per-band levels and the count -> v lookup each band tones through. */
export interface Levels {
  black: number[]
  white: number[]
  gamma: number
  brightness: number
  /** lut[k][count] = v in 0..1 for counts inside the table. Grow-only; never past LUT_CAP. */
  lut: Float32Array[]
  /** How many entries of lut[k] are valid. */
  lutLen: number[]
  /** Upper bound on any count, as passed to computeLevels. When it reaches a band's lutLen,
   *  toneAll runs a fix-up pass so counts past the table use the formula. */
  maxCount: number
}

/** The white quantile. */
export const WHITE_Q = 0.9995
/** Levels read every STRIDE-th bin. */
export const STRIDE = 17
/** Log-histogram resolution for the quantiles. */
export const QBINS = 512
/** Largest LUT a band may hold (counts 0..65535). */
export const LUT_CAP = 65536

const qb = new Float64Array(QBINS)

/**
 * Quantiles of `a` read from every `stride`-th element, zeros included in the rank, through a
 * 512-bin log histogram. Each returned value is the UPPER edge of the bin the quantile lands in
 * (so it is within one log bin above the exact value); a quantile that lands among the zeros is
 * 0. An all-zero (or empty) subsample gives 0 for every p.
 */
export function subsampleQuantiles(a: ArrayLike<number>, ps: readonly number[], stride = STRIDE): number[] {
  const len = a.length
  let mx = 0
  let m = 0
  for (let j = 0; j < len; j += stride) {
    const v = a[j]
    if (v > mx) mx = v
    m++
  }
  if (mx <= 0) return ps.map(() => 0)
  const L = Math.log1p(mx)
  const scale = QBINS / L
  qb.fill(0)
  for (let j = 0; j < len; j += stride) {
    const v = a[j]
    if (v > 0) {
      const b = (Math.log1p(v) * scale) | 0
      qb[b < QBINS ? b : QBINS - 1]++
    }
  }
  return ps.map((p) => {
    let need = (1 - p) * m
    for (let b = QBINS - 1; b >= 0; b--) {
      need -= qb[b]
      if (need <= 0) return Math.expm1(((b + 1) / QBINS) * L)
    }
    return 0
  })
}

/** v for one count — the formula the LUT tabulates. */
export function toneValue(count: number, black: number, white: number, gamma: number, brightness: number): number {
  const r = (count - black) / (white - black)
  if (r <= 0) return 0
  const v = Math.pow(r, gamma) * brightness
  return v < 1 ? v : 1
}

/**
 * Levels for every band. Pass the previous Levels as `reuse` to keep its LUT buffers (they grow
 * only, and never past LUT_CAP) — the caller does this every levels tick so nothing allocates.
 * `maxCount` is an upper bound on every bin (the frame loop passes band 0's exact max, which it
 * computes for halving anyway): the tables cover 0..maxCount, so toneAll's hot loop is a pure
 * lookup. Unknown → the tables run to LUT_CAP and toneAll checks for anything past them.
 */
export function computeLevels(
  s: Sampler, p: ToneParams, crisp: number, reuse?: Levels, maxCount = Infinity,
): Levels {
  const nb = s.h.length
  const lv: Levels = reuse ?? {
    black: [], white: [], gamma: 0, brightness: 0, lut: [], lutLen: [], maxCount: 0,
  }
  lv.maxCount = maxCount
  lv.gamma = p.gamma
  lv.brightness = p.brightness
  const under = p.develop && s.samples < crisp ? crisp / Math.max(1, s.samples) : 1
  const ps = [p.blackPoint, WHITE_Q]
  for (let k = 0; k < nb; k++) {
    const [qBlack, qWhite] = subsampleQuantiles(s.h[k], ps)
    // An all-zero band reads 0 for both quantiles: black 0, white 1.
    const black = qBlack
    let white = Math.max(black + 1, qWhite) * under
    if (!Number.isFinite(white)) white = Number.MAX_VALUE
    lv.black[k] = black
    lv.white[k] = white

    const len = Math.min(Math.max(0, Math.floor(maxCount)), LUT_CAP - 1) + 1
    let t = lv.lut[k]
    if (!t || t.length < len) {
      t = new Float32Array(Math.min(LUT_CAP, Math.max(len, t ? t.length * 2 : 256)))
      lv.lut[k] = t
    }
    const start = Math.max(0, Math.min(len, Math.floor(black) + 1))
    t.fill(0, 0, start)
    // v is non-decreasing in the count: once it reaches 1 the rest of the table is 1.
    let c = start
    for (; c < len; c++) {
      const v = toneValue(c, black, white, p.gamma, p.brightness)
      t[c] = v
      if (v >= 1) { c++; break }
    }
    if (c < len) t.fill(1, c, len)
    lv.lutLen[k] = len
  }
  lv.black.length = nb
  lv.white.length = nb
  lv.lutLen.length = nb
  return lv
}

function hexRgb(hex: string): [number, number, number] {
  const c = parseHex6(hex)
  return [c.r, c.g, c.b]
}

export function buildLook(p: ToneParams): Look {
  const bg = hexRgb(p.background)
  const bandRgb = [p.longColor, p.midColor, p.shortColor].map((h) => {
    const [r, g, b] = hexRgb(h)
    return [r / 255, g / 255, b / 255] as [number, number, number]
  })
  const stops = p.palette.map(hexRgb)
  const ramp = new Uint8Array(256 * 3)
  for (let i = 0; i < 256; i++) {
    let c: [number, number, number]
    if (stops.length === 0) c = bg
    else if (stops.length === 1) c = stops[0]
    else {
      const x = (i / 255) * (stops.length - 1)
      const j = Math.min(stops.length - 2, Math.floor(x))
      const f = x - j
      const a = stops[j]
      const b = stops[j + 1]
      c = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
    }
    ramp[i * 3] = Math.round(c[0])
    ramp[i * 3 + 1] = Math.round(c[1])
    ramp[i * 3 + 2] = Math.round(c[2])
  }
  return { mode: p.colorMode, bg, bandRgb, ramp }
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

/** One opaque pixel as a 32-bit word in memory order R, G, B, A. */
function pack(r: number, g: number, b: number): number {
  return LITTLE_ENDIAN
    ? (255 << 24) | (b << 16) | (g << 8) | r
    : (r << 24) | (g << 16) | (b << 8) | 255
}

/** Tone pixels [from, to) of the image into `out` (RGBA, 4·n·n); the whole image by default.
 *  The hot path: no pow in-table and one 32-bit store per pixel. Even so it is ~7 ms per
 *  million pixels, so the frame loop tones a large image in slices across frames. */
export function toneAll(
  out: Uint8ClampedArray, s: Sampler, levels: Levels, look: Look, from = 0, to = s.n * s.n,
): void {
  const N = to
  const px = new Uint32Array(out.buffer, out.byteOffset, s.n * s.n)
  const { gamma, brightness } = levels
  const [bgR, bgG, bgB] = look.bg
  const h0 = s.h[0]
  const t0 = levels.lut[0]
  const n0 = levels.lutLen[0]
  const k0 = levels.black[0]
  const w0 = levels.white[0]
  if (look.mode === 'Ramp') {
    // The probe's formula: the colour IS ramp(v). Every preset's first stop is its background,
    // so the ramp already fades to it; blending toward bg by v again darkened the midtones to
    // roughly a quarter (Ember at v = 0.5: #aa3214 → (87,27,13)). Only v = 0 — no light, or
    // under the black point — is pinned to the background, for palettes that start elsewhere.
    const ramp = look.ramp
    const rampPx = new Uint32Array(256)
    for (let i = 0; i < 256; i++) rampPx[i] = pack(ramp[i * 3], ramp[i * 3 + 1], ramp[i * 3 + 2])
    const bgPx = pack(bgR, bgG, bgB)
    for (let j = from; j < N; j++) {
      const c = h0[j]
      const v = t0[c < n0 ? c : n0 - 1]
      px[j] = v > 0 ? rampPx[(v * 255 + 0.5) | 0] : bgPx
    }
    if (levels.maxCount >= n0) {
      for (let j = from; j < N; j++) {
        const c = h0[j]
        if (c < n0) continue
        const v = toneValue(c, k0, w0, gamma, brightness)
        px[j] = v > 0 ? rampPx[(v * 255 + 0.5) | 0] : bgPx
      }
    }
    return
  }
  const h1 = s.h[1], h2 = s.h[2]
  const t1 = levels.lut[1], t2 = levels.lut[2]
  const n1 = levels.lutLen[1], n2 = levels.lutLen[2]
  const k1 = levels.black[1], k2 = levels.black[2]
  const w1 = levels.white[1], w2 = levels.white[2]
  const [r0, g0, b0] = look.bandRgb[0]
  const [r1, g1, b1] = look.bandRgb[1]
  const [r2, g2, b2] = look.bandRgb[2]
  const sR = 255 - bgR, sG = 255 - bgG, sB = 255 - bgB
  const bgPx = pack(bgR, bgG, bgB)
  for (let j = from; j < N; j++) {
    const c0 = h0[j]
    // Bands nest (h0 >= h1 >= h2), so an empty long-band bin is empty in every band, and
    // count 0 tones to v = 0 (black >= 0), i.e. the background.
    if (c0 === 0) { px[j] = bgPx; continue }
    const c1 = h1[j], c2 = h2[j]
    // Clamped lookups, never a call: a fallback branch here measured ~4.5 ms at n=1024 even
    // untaken. Counts past a table are redone exactly by the fix-up pass below.
    const v0 = t0[c0 < n0 ? c0 : n0 - 1]
    const v1 = t1[c1 < n1 ? c1 : n1 - 1]
    const v2 = t2[c2 < n2 ? c2 : n2 - 1]
    const R = r0 * v0 + r1 * v1 + r2 * v2
    const G = g0 * v0 + g1 * v1 + g2 * v2
    const B = b0 * v0 + b1 * v1 + b2 * v2
    const pr = (bgR + sR * (R < 1 ? R : 1) + 0.5) | 0
    const pg = (bgG + sG * (G < 1 ? G : 1) + 0.5) | 0
    const pb = (bgB + sB * (B < 1 ? B : 1) + 0.5) | 0
    px[j] = LITTLE_ENDIAN ? (255 << 24) | (pb << 16) | (pg << 8) | pr : pack(pr, pg, pb)
  }
  // Bands nest, so h0 >= h1 >= h2: a pixel can pass a table only where h0 >= the smallest.
  const nMin = Math.min(n0, n1, n2)
  if (levels.maxCount < nMin) return
  for (let j = from; j < N; j++) {
    const c0 = h0[j]
    if (c0 < nMin) continue
    const c1 = h1[j], c2 = h2[j]
    const v0 = c0 < n0 ? t0[c0] : toneValue(c0, k0, w0, gamma, brightness)
    const v1 = c1 < n1 ? t1[c1] : toneValue(c1, k1, w1, gamma, brightness)
    const v2 = c2 < n2 ? t2[c2] : toneValue(c2, k2, w2, gamma, brightness)
    const R = r0 * v0 + r1 * v1 + r2 * v2
    const G = g0 * v0 + g1 * v1 + g2 * v2
    const B = b0 * v0 + b1 * v1 + b2 * v2
    px[j] = pack(
      (bgR + sR * (R < 1 ? R : 1) + 0.5) | 0,
      (bgG + sG * (G < 1 ? G : 1) + 0.5) | 0,
      (bgB + sB * (B < 1 ? B : 1) + 0.5) | 0,
    )
  }
}
