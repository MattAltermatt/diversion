import { describe, it, expect } from 'vitest'
import { parseHex8, type RGBA } from './color'
import { mulberry32 } from './rng'
import {
  hexToRgba, trailFadeAlpha, toHex2, sampleGradient, sampleGradientRGBA, sampleCyclic,
  buildGradientLUT, gradientIndex, GRADIENT_LUT_SIZE, stopCacheSize,
} from './gradient'

describe('hexToRgba', () => {
  it('formats #rrggbbaa as an rgba() string with 3dp alpha', () => {
    expect(hexToRgba('#ff8000ff')).toBe('rgba(255, 128, 0, 1)')
    expect(hexToRgba('#10203080')).toBe('rgba(16, 32, 48, 0.502)')
  })
})

describe('trailFadeAlpha', () => {
  it('maps endpoints: 0 → hard wipe, 100 → longest trail', () => {
    expect(trailFadeAlpha(0)).toBe(1) // 1 survival frame
    expect(trailFadeAlpha(100)).toBeCloseTo(0.02, 10) // 50 survival frames
  })

  it('clamps out-of-range input', () => {
    expect(trailFadeAlpha(-50)).toBe(1)
    expect(trailFadeAlpha(200)).toBeCloseTo(0.02, 10)
  })
})

describe('toHex2', () => {
  it('maps 0..1 alpha to a two-digit hex byte', () => {
    expect(toHex2(0)).toBe('00')
    expect(toHex2(1)).toBe('ff')
    expect(toHex2(0.1376)).toBe('23')
  })
})

describe('sampleGradient (CSS string form)', () => {
  it('returns a single stop verbatim', () => {
    expect(sampleGradient(['#ff0000ff'], 0.5, false)).toBe('rgba(255, 0, 0, 1)')
  })

  it('interpolates linearly between two stops', () => {
    expect(sampleGradient(['#000000ff', '#ffffffff'], 0.5, false)).toBe('rgba(128, 128, 128, 1)')
  })

  it('wraps the last stop back to the first when wrap=true', () => {
    // at t=1 (cyclic) it should blend back toward the first stop, not clamp
    expect(sampleGradient(['#000000ff', '#ffffffff'], 1, true)).toBe('rgba(0, 0, 0, 1)')
  })
})

describe('sampleGradientRGBA (interpolated channel form)', () => {
  it('returns a single stop as parsed channels', () => {
    expect(sampleGradientRGBA(['#ff0000ff'], 0.3)).toEqual({ r: 255, g: 0, b: 0, a: 1 })
  })

  it('interpolates without rounding (channels stay fractional)', () => {
    const c = sampleGradientRGBA(['#000000ff', '#ffffffff'], 0.5)
    expect(c).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 })
  })

  it('keeps channels in 0-255 and alpha in 0..1', () => {
    const c = sampleGradientRGBA(['#102030ff', '#a0b0c000'], 0.5)
    for (const ch of [c.r, c.g, c.b]) {
      expect(ch).toBeGreaterThanOrEqual(0)
      expect(ch).toBeLessThanOrEqual(255)
    }
    expect(c.a).toBeGreaterThanOrEqual(0)
    expect(c.a).toBeLessThanOrEqual(1)
  })
})

describe('sampleCyclic', () => {
  it('wraps so t=0 and t=1 land on the first stop', () => {
    const stops = ['#ff0000ff', '#00ff00ff', '#0000ffff']
    expect(sampleCyclic(stops, 0)).toEqual(sampleCyclic(stops, 1))
  })
})

describe('gradient LUT (hot-loop lookup form)', () => {
  const stops = ['#ff0000ff', '#00ff00ff', '#0000ffff']

  it('builds a full-size LUT whose endpoints match sampleGradient', () => {
    const lut = buildGradientLUT(stops, false)
    expect(lut).toHaveLength(GRADIENT_LUT_SIZE)
    expect(lut[0]).toBe(sampleGradient(stops, 0, false))
    expect(lut[GRADIENT_LUT_SIZE - 1]).toBe(sampleGradient(stops, 1, false))
  })

  it('gradientIndex maps t∈[0,1] to a nearest-neighbour index, clamped', () => {
    expect(gradientIndex(0)).toBe(0)
    expect(gradientIndex(1)).toBe(GRADIENT_LUT_SIZE - 1)
    expect(gradientIndex(0.5)).toBe(Math.round(0.5 * (GRADIENT_LUT_SIZE - 1)))
    expect(gradientIndex(-1)).toBe(0) // clamps below
    expect(gradientIndex(2)).toBe(GRADIENT_LUT_SIZE - 1) // clamps above
  })

  it('lookup tracks sampleGradient within the 1/256 quantization (sub-perceptual)', () => {
    const lut = buildGradientLUT(stops, false)
    const rgb = (s: string) => s.match(/\d+/g)!.slice(0, 3).map(Number)
    for (const t of [0.13, 0.37, 0.5, 0.62, 0.88]) {
      const got = rgb(lut[gradientIndex(t)])
      const want = rgb(sampleGradient(stops, t, false))
      for (let c = 0; c < 3; c++) expect(Math.abs(got[c] - want[c])).toBeLessThanOrEqual(2)
    }
  })

  it('respects wrap mode (cyclic endpoint)', () => {
    const lut = buildGradientLUT(stops, true)
    expect(lut[GRADIENT_LUT_SIZE - 1]).toBe(sampleGradient(stops, 1, true))
  })

  it('cyclic interior lookups also track sampleGradient(wrap=true)', () => {
    const lut = buildGradientLUT(stops, true)
    const rgb = (s: string) => s.match(/\d+/g)!.slice(0, 3).map(Number)
    for (const t of [0.17, 0.42, 0.66, 0.83, 0.95]) {
      const got = rgb(lut[gradientIndex(t)])
      const want = rgb(sampleGradient(stops, t, true))
      for (let c = 0; c < 3; c++) expect(Math.abs(got[c] - want[c])).toBeLessThanOrEqual(2)
    }
  })
})

// #274: the samplers cache parsed stops. These pin them to the pre-cache code,
// value for value, for every finite t. (One deliberate difference: a NaN t with a
// single stop used to throw and now returns that stop; with 2+ stops it still
// throws, as before.)
describe('stop cache (#274)', () => {
  function refRGBA(stops: string[], t: number): RGBA {
    const tc = Math.min(1, Math.max(0, t))
    const n = stops.length
    if (n === 1) return parseHex8(stops[0])
    const scaled = tc * (n - 1)
    let i = Math.floor(scaled)
    if (i >= n - 1) i = n - 2
    const f = scaled - i
    const a = parseHex8(stops[i])
    const b = parseHex8(stops[i + 1])
    return { r: a.r + (b.r - a.r) * f, g: a.g + (b.g - a.g) * f, b: a.b + (b.b - a.b) * f, a: a.a + (b.a - a.a) * f }
  }
  const refCyclic = (stops: string[], t: number) => refRGBA([...stops, stops[0]], ((t % 1) + 1) % 1)
  const hex = (rnd: () => number) =>
    '#' + Array.from({ length: 4 }, () => Math.floor(rnd() * 256).toString(16).padStart(2, '0')).join('')

  it('matches the uncached samplers exactly, across more distinct stops than the cache holds', () => {
    const rnd = mulberry32(274)
    for (let k = 0; k < 400; k++) {
      const stops = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => hex(rnd))
      for (const t of [0, 1, 0.5, -0.25, 1.75, rnd(), rnd() * 4 - 2]) {
        expect(sampleGradientRGBA(stops, t)).toEqual(refRGBA(stops, t))
        expect(sampleCyclic(stops, t)).toEqual(refCyclic(stops, t))
      }
    }
  })

  it('stays bounded under a colour-picker drag (one new stop per input event)', () => {
    for (let k = 0; k < 2000; k++) {
      sampleGradientRGBA([`#${k.toString(16).padStart(6, '0')}ff`, '#000000ff'], 0.5)
    }
    expect(stopCacheSize()).toBeGreaterThan(0)
    expect(stopCacheSize()).toBeLessThanOrEqual(512)
  })

  it('cyclic samples cross the last-to-first segment', () => {
    const stops = ['#000000ff', '#ffffffff']
    // t = 0.75 sits halfway along white -> black, the segment the spread used to add.
    expect(sampleCyclic(stops, 0.75)).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 })
  })

  it('a caller mutating its result cannot poison the next sample', () => {
    const stops = ['#336699ff']
    const first = sampleGradientRGBA(stops, 0)
    first.r = 0
    sampleCyclic(stops, 0.3).g = 0
    expect(sampleGradientRGBA(stops, 0)).toEqual({ r: 0x33, g: 0x66, b: 0x99, a: 1 })
    expect(sampleGradient(stops, 0, false)).toBe('rgba(51, 102, 153, 1)')
  })
})
