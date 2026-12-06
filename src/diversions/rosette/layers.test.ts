import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../framework/rng'
import {
  COPY_COUNTS, bloomAlpha, bloomRadius, copiesIn, initWorld, makeLayer, paintOrder, setRMax,
  staticLayout, stepWorld, type World,
} from './layers'
import type { Layer, LayerOpts, MotionCfg } from './types'

const OPTS: LayerOpts = {
  shapes: ['Petal', 'Teardrop', 'Spike', 'Diamond', 'Heart', 'Flame'],
  minCopies: 5,
  maxCopies: 24,
}
const cfg = (over: Partial<MotionCfg> = {}, timing: Partial<MotionCfg['timing']> = {}): MotionCfg => ({
  count: 8,
  spinKnob: 1,
  opts: OPTS,
  ...over,
  timing: { life: 40, grow: 6, stagger: 3.2, hold: 14, fade: 4, ...timing },
})
const S = 1 / 60
const RMAX = 400

const draws = (L: Layer) =>
  [L.shape, L.n, ...[L.rot0, L.spin, L.wj, L.phase].map((v) => +v.toFixed(6))]

describe('copy counts', () => {
  it('default 5–24 is the probe list, in either order', () => {
    expect(copiesIn(5, 24)).toEqual([5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 24])
    expect(copiesIn(24, 5)).toEqual(copiesIn(5, 24))
  })
  it('an empty range takes the nearest entry, a tie the lower', () => {
    expect(copiesIn(11, 11)).toEqual([10])
    expect(copiesIn(30, 30)).toEqual([28])
    expect(copiesIn(1, 2)).toEqual([3])
  })
  it('is drawn from COPY_COUNTS', () => {
    expect(copiesIn(3, 32)).toEqual([...COPY_COUNTS])
  })
})

describe('makeLayer', () => {
  it('golden vector: seed 1, default opts, first three layers', () => {
    const rng = mulberry32(1)
    const got = [0, 1, 2].map((i) => draws(makeLayer(rng, OPTS, i, 100)))
    expect(got).toEqual([
      ['Diamond', 5, 3.314047, 0.069053, 1.234189, 1.766225],
      ['Diamond', 14, 2.675361, -0.069741, 0.977636, 3.071148],
      ['Petal', 9, 1.555239, 0.027725, 0.994572, 0.423297],
    ])
  })

  it('a single-shape set still consumes the shape draw', () => {
    const a = mulberry32(1), b = mulberry32(1)
    for (let i = 0; i < 3; i++) {
      const many = draws(makeLayer(a, OPTS, i, 100))
      const one = draws(makeLayer(b, { ...OPTS, shapes: ['Spike'] }, i, 100))
      expect(one.slice(1)).toEqual(many.slice(1))
    }
  })

  it('is deterministic per seed', () => {
    const run = (seed: number) => {
      const rng = mulberry32(seed)
      return [0, 1, 2, 3].map((i) => draws(makeLayer(rng, OPTS, i, 100)))
    }
    expect(run(7)).toEqual(run(7))
    expect(run(7)).not.toEqual(run(8))
  })

  it('no shapes enabled falls back to Petal', () => {
    const rng = mulberry32(3)
    for (let i = 0; i < 10; i++) {
      expect(makeLayer(rng, { ...OPTS, shapes: [] }, i, 100).shape).toBe('Petal')
    }
  })

  it('starts unrotated-by-time, ungrown and invisible; spin sign follows birth parity', () => {
    const rng = mulberry32(2)
    const a = makeLayer(rng, OPTS, 4, 50), b = makeLayer(rng, OPTS, 5, 50)
    expect(a).toMatchObject({ ang: a.rot0, p: 0, delay: 0, r: 0, alpha: 0, R: 50 })
    expect(a.spin).toBeGreaterThan(0)
    expect(b.spin).toBeLessThan(0)
  })
})

describe('bloom curves', () => {
  it('alpha is 0 at birth and death and continuous between', () => {
    expect(bloomAlpha(0)).toBe(0)
    expect(bloomAlpha(1)).toBe(0)
    const dp = 1e-3
    for (let p = 0; p < 1; p += dp) {
      expect(Math.abs(bloomAlpha(p + dp) - bloomAlpha(p))).toBeLessThanOrEqual(dp / 0.06 + 1e-12)
    }
  })
  it('radius grows to 1.12·RMAX and clamps p', () => {
    expect(bloomRadius(0, 100)).toBe(0)
    expect(bloomRadius(1, 100)).toBeCloseTo(112, 9)
    expect(bloomRadius(2, 100)).toBeCloseTo(112, 9)
    expect(bloomRadius(-1, 100)).toBe(0)
  })
})

describe('Bloom', () => {
  it('pre-ages a full set, serial 0 oldest', () => {
    const w = initWorld('Bloom', cfg(), RMAX, 1)
    expect(w.layers).toHaveLength(8)
    expect(w.layers[0].serial).toBe(0)
    expect(w.layers[0].p).toBeCloseTo(7 / 8, 12)
    expect(w.layers[7].p).toBe(0)
    stepWorld(w, S, cfg())
    for (const L of w.layers) expect(L.r).toBeGreaterThan(0)
  })

  it.each([3, 8, 16])('holds %i layers at steady state over 10 lives', (count) => {
    const m = cfg({ count })
    const w = initWorld('Bloom', m, RMAX, 5)
    for (let i = 0; i < 10 * 40 * 60; i++) {
      stepWorld(w, S, m)
      expect(w.layers.length).toBeGreaterThanOrEqual(count)
      expect(w.layers.length).toBeLessThanOrEqual(count + 1)
    }
  })

  it('doubling life mid-run moves no layer more than a normal step', () => {
    const m = cfg()
    const w = initWorld('Bloom', m, RMAX, 1)
    for (let i = 0; i < 500; i++) stepWorld(w, S, m)
    // the normal per-step delta of each layer, measured on a copy
    const probe = structuredClone({ ...w, rng: undefined }) as unknown as World
    probe.rng = mulberry32(0)
    stepWorld(probe, S, m)
    const normal = new Map(probe.layers.map((L) => [L.serial, L.r]))
    const before = new Map(w.layers.map((L) => [L.serial, L.r]))
    stepWorld(w, S, cfg({}, { life: 80 }))
    for (const L of w.layers) {
      const r0 = before.get(L.serial)
      if (r0 === undefined) continue
      expect(Math.abs(L.r - r0)).toBeLessThanOrEqual(Math.abs(normal.get(L.serial)! - r0) + 1e-9)
    }
  })

  it('a layers change keeps births going, one per tick at most', () => {
    const w = initWorld('Bloom', cfg({ count: 3 }), RMAX, 2)
    for (let i = 0; i < 600; i++) stepWorld(w, S, cfg({ count: 3 })) // bank time in acc
    for (const count of [16, 4]) {
      const m = cfg({ count })
      const gap = 40 / count
      let since = 0, births = 0
      for (let i = 0; i < 4 * gap * 60; i++) {
        const before = w.serial
        stepWorld(w, S, m)
        const born = w.serial - before
        expect(born).toBeLessThanOrEqual(1)
        since += S
        if (born) {
          // banked time must not fire a volley: after the first, births are a full gap apart
          if (births > 0) expect(since).toBeGreaterThan(gap - 2 * S)
          births++
          since = 0
        }
        expect(since).toBeLessThan(2 * gap)
      }
      expect(births).toBeGreaterThanOrEqual(3)
    }
  })

  it('every layer is invisible when it dies', () => {
    const m = cfg()
    const w = initWorld('Bloom', m, RMAX, 4)
    for (let i = 0; i < 60 * 60; i++) {
      const alive = new Map(w.layers.map((L) => [L.serial, L.alpha]))
      stepWorld(w, S, m)
      const now = new Set(w.layers.map((L) => L.serial))
      for (const [serial, alpha] of alive) if (!now.has(serial)) expect(alpha).toBeLessThan(0.01)
    }
  })
})

describe('Settle', () => {
  it('grows, holds whole, fades to nothing and reseeds a different set', () => {
    const m = cfg()
    const w = initWorld('Settle', m, RMAX, 1)
    const first = w.layers.map(draws)
    expect(w.layers.map((L) => L.R)).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => RMAX * (1 - (0.85 * i) / 8)))
    let sawHold = false, lastAlpha = 1
    for (let i = 0; i < 120 * 60; i++) {
      const prev = w.layers
      const prevMax = Math.max(...prev.map((L) => L.alpha))
      stepWorld(w, S, m)
      if (w.stage === 'hold') {
        sawHold = true
        for (const L of w.layers) { expect(L.r).toBeCloseTo(L.R, 9); expect(L.alpha).toBe(1) }
      }
      if (w.layers !== prev) { lastAlpha = prevMax; break }
    }
    expect(sawHold).toBe(true)
    expect(lastAlpha).toBeLessThanOrEqual(S / 4 + 1e-12)
    expect(w.stage).toBe('grow')
    for (const L of w.layers) expect(L.alpha).toBe(0)
    expect(w.layers.map(draws)).not.toEqual(first)
  })

  it('staggers: layer i stays ungrown until i · stagger, then starts growing', () => {
    const m = cfg({}, { stagger: 2, grow: 6 })
    const w = initWorld('Settle', m, RMAX, 1)
    let t = 0
    const started: number[] = w.layers.map(() => -1)
    while (t < 8 * 2 + 1) {
      stepWorld(w, S, m)
      t += S
      w.layers.forEach((L, i) => { if (started[i] < 0 && L.p > 0) started[i] = t })
    }
    started.forEach((st, i) => {
      expect(st, `layer ${i}`).toBeGreaterThanOrEqual(i * 2)
      expect(st, `layer ${i}`).toBeLessThan(i * 2 + 2 * S)
    })
  })

  it('a hold cut below the time already held fades from full, not from nothing', () => {
    const m = cfg()
    const w = initWorld('Settle', m, RMAX, 1)
    while (w.stage !== 'hold') stepWorld(w, S, m)
    for (let i = 0; i < 5 * 60; i++) stepWorld(w, S, m)
    stepWorld(w, S, cfg({}, { hold: 2 }))
    stepWorld(w, S, cfg({}, { hold: 2 }))
    expect(w.stage).toBe('fade')
    expect(w.fadeMul).toBeLessThanOrEqual(1)
    expect(w.fadeMul).toBeGreaterThan(0.9)
  })
})

describe('Breathe', () => {
  it('radii stay in [0.72, 1]·R', () => {
    const m = cfg()
    const w = initWorld('Breathe', m, RMAX, 3)
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < 120 * 60; i++) {
      stepWorld(w, S, m)
      for (const L of w.layers) {
        lo = Math.min(lo, L.r / L.R); hi = Math.max(hi, L.r / L.R)
        expect(L.alpha).toBe(1)
      }
    }
    expect(lo).toBeGreaterThanOrEqual(0.72 - 1e-12)
    expect(hi).toBeLessThanOrEqual(1 + 1e-12)
    expect(hi - lo).toBeGreaterThan(0.25) // the range is spanned, not merely respected
  })

  it('paint order is stable while radii cross', () => {
    const m = cfg()
    const w = initWorld('Breathe', m, RMAX, 3)
    const order0 = paintOrder(w).map((L) => L.serial)
    let crossed = false
    for (let i = 0; i < 30 * 60; i++) {
      stepWorld(w, S, m)
      const byR = [...w.layers].sort((a, b) => b.r - a.r).map((L) => L.serial)
      if (byR.join() !== order0.join()) crossed = true
    }
    expect(crossed).toBe(true) // the test means something only if current radii do cross
    expect(paintOrder(w).map((L) => L.serial)).toEqual(order0)
  })
})

describe('paintOrder', () => {
  it('Bloom: older first; returns a new array', () => {
    const w = initWorld('Bloom', cfg(), RMAX, 1)
    w.layers.reverse()
    const order = paintOrder(w)
    expect(order).not.toBe(w.layers)
    expect(order.map((L) => L.serial)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
  it('Settle: biggest R first', () => {
    const w = initWorld('Settle', cfg(), RMAX, 1)
    w.layers.reverse()
    const Rs = paintOrder(w).map((L) => L.R)
    expect(Rs).toEqual([...Rs].sort((a, b) => b - a))
  })
})

describe('live knobs', () => {
  it('a spin change moves ang by exactly s·spin·newKnob on that tick', () => {
    const w = initWorld('Breathe', cfg(), RMAX, 1)
    for (let i = 0; i < 100; i++) stepWorld(w, S, cfg())
    const before = w.layers.map((L) => L.ang)
    stepWorld(w, S, cfg({ spinKnob: 3 }))
    w.layers.forEach((L, i) => expect(L.ang - before[i]).toBeCloseTo(S * L.spin * 3, 12))
  })
})

describe('staticLayout', () => {
  it('a Settle world, fully grown and still', () => {
    const w = staticLayout(initWorld('Settle', cfg(), RMAX, 1))
    expect(w.layers).toHaveLength(8)
    for (const L of w.layers) {
      expect(L.r).toBe(L.R)
      expect(L.alpha).toBe(1)
      expect(L.ang).toBe(L.rot0)
    }
  })
})

describe('setRMax', () => {
  it('rescales R and r', () => {
    const w = initWorld('Settle', cfg(), RMAX, 1)
    for (let i = 0; i < 600; i++) stepWorld(w, S, cfg())
    const R = w.layers.map((L) => L.R), r = w.layers.map((L) => L.r)
    setRMax(w, RMAX / 2)
    expect(w.RMAX).toBe(RMAX / 2)
    w.layers.forEach((L, i) => {
      expect(L.R).toBeCloseTo(R[i] / 2, 9)
      expect(L.r).toBeCloseTo(r[i] / 2, 9)
    })
  })
})
