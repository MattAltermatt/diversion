import { describe, expect, it } from 'vitest'
import {
  createGrowth, coverage, edgeDist, FINE, makeTip, NEEDLE_BRANCH_MAX, reach, remap, STEP, STRIDE, tick,
  type Growth, type GrowthParams, type Tip,
} from './growth'
import { frostSchema } from './schema'

const PLUMES: GrowthParams = { shape: 'Plumes', speed: 1, branch: 1, cap: 0.8, aniso: 0.5, specks: 5 }
const NEEDLES: GrowthParams = { ...PLUMES, shape: 'Needles' }

function fnv(g: Growth): number {
  const b = new Uint8Array(g.segs.buffer, 0, g.segN * STRIDE * 4)
  let h = 0x811c9dc5
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193)
  return h >>> 0
}

function run(g: Growth, p: GrowthParams, n: number): Growth {
  for (let i = 0; i < n; i++) tick(g, p)
  return g
}

/** A single stem with nothing else on the glass. */
function lone(p: GrowthParams, x: number, y: number, ang: number, len: number) {
  const g = createGrowth(800, 600, 1, 1, { ...p, specks: 0 })
  g.spawning = false
  g.tips = []
  const t = makeTip(g, p, x, y, ang, len, 0, 0)
  g.tips.push(t)
  return { g, t }
}

describe('frost growth', () => {
  it('is deterministic per seed', () => {
    const a = run(createGrowth(800, 600, 1, 1, PLUMES), PLUMES, 600)
    const b = run(createGrowth(800, 600, 1, 1, PLUMES), PLUMES, 600)
    const c = run(createGrowth(800, 600, 2, 1, PLUMES), PLUMES, 600)
    expect(a.segN).toBeGreaterThan(1000)
    expect(b.segN).toBe(a.segN)
    expect(fnv(b)).toBe(fnv(a))
    expect(fnv(c)).not.toBe(fnv(a))
  })

  it('emits one segment per STEP of travel, even when slow', () => {
    const p = { ...PLUMES, speed: 0.25 }
    const g = run(createGrowth(800, 600, 3, 1, p), p, 1200)
    expect(g.segN).toBeGreaterThan(200)
    const s = g.segs
    for (let o = 0; o < g.segN * STRIDE; o += STRIDE) {
      expect(Math.hypot(s[o + 2] - s[o], s[o + 3] - s[o + 1])).toBeCloseTo(STEP, 3)
    }
  })

  for (const p of [PLUMES, NEEDLES]) {
    it(`a lone ${p.shape} stem grows its full length through its own barbs`, () => {
      const { g, t } = lone(p, 0, 300, 0, 200)
      run(g, p, 1500)
      expect(t.len).toBeLessThanOrEqual(0)
      expect(t.travelled).toBeGreaterThanOrEqual(0.8 * 200)
      expect(g.segN).toBeGreaterThan(200 / STEP) // barbs grew too
    })
  }

  it('stops at another family’s ice', () => {
    const p = { ...PLUMES, aniso: 1 }
    const { g, t } = lone(p, 0, 300, 0, 1000)
    const gx = (400 / FINE) | 0
    for (let gy = 0; gy < g.gh; gy++) g.fine[gy * g.gw + gx] = 999
    run(g, p, 3000)
    expect(t.len).toBeGreaterThan(0)
    expect(t.x).toBeGreaterThanOrEqual(400 - 2 * STEP - FINE)
    expect(t.x).toBeLessThanOrEqual(400)
  })

  it('never spawns on a tick that began at or above the coverage limit', () => {
    // grow at the default until past 0.3, then lower the limit mid-night (short stems at 0.3 would
    // never reach it on their own, which would make this vacuous)
    const g = createGrowth(800, 600, 4, 1, PLUMES)
    while (coverage(g) < 0.32 && !g.done) tick(g, PLUMES)
    const p = { ...PLUMES, cap: 0.3 }
    let atCap = 0
    for (let i = 0; i < 20000 && !g.done; i++) {
      const cov = coverage(g)
      const before = g.spawned
      tick(g, p)
      if (cov >= p.cap) {
        atCap++
        expect(g.spawned).toBe(before)
      }
    }
    expect(atCap).toBeGreaterThanOrEqual(60)
  })

  describe('stall', () => {
    it('cannot fire before a full window has been recorded (slow speed)', () => {
      const p = { ...PLUMES, speed: 0.25 }
      const g = run(createGrowth(800, 600, 5, 1, p), p, 60 * 60)
      expect(g.closing).toBe(false)
      expect(g.done).toBe(false)
    })

    it('ends growth when cover has gone flat and no stem is alive', () => {
      const g = createGrowth(800, 600, 6, 1, PLUMES)
      g.spawning = false
      g.tips = []
      g.coverHist = new Array(70).fill(0.3)
      tick(g, PLUMES)
      expect(g.closing).toBe(true)
      expect(g.done).toBe(true)
    })

    it('waits for a live stem even when cover is flat', () => {
      const g = createGrowth(800, 600, 6, 1, PLUMES)
      g.spawning = false
      g.tips = [makeTip(g, PLUMES, 0, 300, 0, 400, 0, 0)]
      g.coverHist = new Array(70).fill(0.3)
      tick(g, PLUMES)
      expect(g.closing).toBe(false)
    })
  })

  it('latches done at the hard segment cap and stops spawning', () => {
    const g = createGrowth(800, 600, 7, 1, PLUMES, 2000)
    for (let i = 0; i < 5000 && !g.done; i++) tick(g, PLUMES)
    expect(g.done).toBe(true)
    expect(g.tips).toHaveLength(0)
    const spawned = g.spawned
    run(g, PLUMES, 100)
    expect(g.spawned).toBe(spawned)
  })

  it('closes the night at the soft segment cap: no new tips, live ones finish', () => {
    const p = { ...NEEDLES, branch: 2 }
    const g = createGrowth(800, 600, 7, 1, p, 4000)
    for (let i = 0; i < 5000 && !g.closing; i++) tick(g, p)
    expect(g.closing).toBe(true)
    expect(g.segN).toBeGreaterThanOrEqual(3000)
    const ids = g.nextId
    for (let i = 0; i < 5000 && !g.done; i++) tick(g, p)
    expect(g.nextId).toBe(ids)
    expect(g.done).toBe(true)
  })

  describe('remap', () => {
    it('scales points, updates the grids and recomputes thaw keys', () => {
      const g = run(createGrowth(800, 600, 8, 1, PLUMES), PLUMES, 900)
      const s = g.segs
      const i = (g.segN / 2) | 0
      const o = i * STRIDE
      const [x1, y1, x2, y2, key] = [s[o], s[o + 1], s[o + 2], s[o + 3], s[o + 5]]
      const jitter = key - Math.max(0, Math.min(x2, y2, 800 - x2, 600 - y2))
      remap(g, 1600, 1200)
      expect(g.w).toBe(1600)
      expect(g.gw).toBe(Math.ceil(1600 / FINE))
      expect(s[o]).toBeCloseTo(x1 * 2, 3)
      expect(s[o + 1]).toBeCloseTo(y1 * 2, 3)
      expect(Math.abs(s[o + 5] - key)).toBeGreaterThan(1) // the key moved with the frame
      expect(s[o + 5]).toBeCloseTo(Math.max(0, edgeDist(g, s[o + 2], s[o + 3])) + jitter, 3)
      // rasterised with the segment's own family
      const mx = (s[o] + s[o + 2]) / 2
      const my = (s[o + 1] + s[o + 3]) / 2
      const cell = ((my / FINE) | 0) * g.gw + ((mx / FINE) | 0)
      expect(g.fine[cell]).not.toBe(0)
      expect(g.coverHist).toHaveLength(0)
      void y2
    })

    for (const [w, h] of [[800, 600], [820, 600]] as const) {
      it(`live stems keep growing after a remap to ${w}×${h}`, () => {
        const grown = (doRemap: boolean) => {
          let ok = 0
          let n = 0
          for (let seed = 9; seed < 13; seed++) {
            const g = run(createGrowth(800, 600, seed, 1, PLUMES), PLUMES, 300)
            const live = g.tips.filter((t) => t.len > 45 && t.travelled > 5)
            const start = new Map<Tip, number>(live.map((t) => [t, t.travelled]))
            if (doRemap) remap(g, w, h)
            run(g, PLUMES, 200)
            for (const [t, s0] of start) if (t.travelled - s0 >= 30) ok++
            n += live.length
          }
          return { ok, n }
        }
        const control = grown(false)
        const moved = grown(true)
        expect(control.n).toBeGreaterThan(15)
        expect(control.ok).toBeGreaterThan(10)
        expect(moved.ok).toBeGreaterThanOrEqual(0.8 * control.ok)
      })
    }
  })

  it('scales stem length with the window', () => {
    const meanLen = (w: number, h: number) => {
      let sum = 0
      let n = 0
      for (let seed = 1; seed <= 40; seed++) {
        for (const t of createGrowth(w, h, seed, 1, PLUMES).tips) { sum += t.len; n++ }
      }
      return sum / n
    }
    const ratio = meanLen(1200, 800) / meanLen(300, 200)
    expect(ratio).toBeGreaterThan(4 * 0.85)
    expect(ratio).toBeLessThan(4 * 1.15)
  })
})

describe('golden vector', () => {
  // Pins the RNG draw order: a transposed rnd() call or a reordered loop gives a different
  // night with every dispersion test still green (CLAUDE.md, "Stratify a jitter...").
  it.each([
    ['Plumes', PLUMES, 10125, 0x26709b94],
    ['Needles', NEEDLES, 13524, 0x5e7764ce],
  ] as const)('%s, seed 7, 600 ticks at 800x600', (_n, p, segN, hash) => {
    const g = run(createGrowth(800, 600, 7, 1, p), p, 600)
    expect(g.segN).toBe(segN)
    expect(fnv(g)).toBe(hash)
  })
})

describe('speed', () => {
  it('raising the speed mid-night does not end it with stems cut off', () => {
    const slow = { ...PLUMES, speed: 0.25 }
    const g = run(createGrowth(800, 600, 7, 1, slow), slow, 200 * 60)
    expect(g.done).toBe(false)
    expect(g.tips.length).toBeGreaterThan(0)
    tick(g, { ...PLUMES, speed: 4 })
    expect(g.done).toBe(false)
  })
})

describe('slow speed', () => {
  it('the backstops scale with speed: a quarter-speed night outlives a speed-1 clock', () => {
    const p = { ...PLUMES, speed: 0.25 }
    const g = run(createGrowth(800, 600, 7, 1, p), p, 490 * 60) // past END_AFTER in sim seconds
    expect(g.done).toBe(false)
    expect(g.tips.length).toBeGreaterThan(0)
  })
})

describe('needle branchiness cap', () => {
  it('Needles grow the same night at any Branchiness above the cap; Plumes do not', () => {
    const at = (p: GrowthParams) => fnv(run(createGrowth(800, 600, 7, 1, p), p, 900))
    expect(at({ ...NEEDLES, branch: 2 })).toBe(at({ ...NEEDLES, branch: NEEDLE_BRANCH_MAX }))
    expect(at({ ...NEEDLES, branch: 1.2 })).not.toBe(at({ ...NEEDLES, branch: NEEDLE_BRANCH_MAX }))
    expect(at({ ...PLUMES, branch: 2 })).not.toBe(at({ ...PLUMES, branch: NEEDLE_BRANCH_MAX }))
  })
})

describe('frost depth', () => {
  it('leaves the default pane alone and keeps the frame stems to a rim when lowered', () => {
    expect(reach({ ...PLUMES, cap: 0.8 })).toBe(1)
    // how far in the frost reaches: the 95th-percentile depth of segment ends (specks off, so
    // every stem comes from the frame)
    const depth = (cap: number) => {
      const p = { ...PLUMES, cap, specks: 0 }
      const g = createGrowth(800, 600, 7, 1, p)
      for (let i = 0; i < 40000 && !g.done; i++) tick(g, p)
      const d: number[] = []
      for (let k = 0; k < g.segN; k++) d.push(edgeDist(g, g.segs[k * STRIDE + 2], g.segs[k * STRIDE + 3]))
      d.sort((a, b) => a - b)
      return d[Math.floor(d.length * 0.95)]
    }
    // measured 83 vs 196 px; with stem length unscaled (reach = 1) the low end reads 150. The top
    // end is not asserted: on a small pane long fronds meet other ice first, so it adds fullness
    // (cover 0.49 -> 0.55 at 1728x1080), not depth
    expect(depth(0.45)).toBeLessThan(depth(0.8) * 0.6)
  })
})

describe('frost depth on Needles', () => {
  it('never lengthens needles, so the deepest depth at the Branchiness cap does not grow more than the default', () => {
    expect(reach({ ...NEEDLES, cap: 0.95 })).toBe(1)
    expect(reach({ ...NEEDLES, cap: 0.5 })).toBeLessThan(1)
    // at Branchiness 1.3 some seeds meet the soft cap at the default depth already (that is the
    // owner's accepted stop); what depth must not do is push them further. Unclamped, depth 0.95
    // took seed 8 from 0.58 of segCap to past the soft cap.
    const peak = (seed: number, cap: number) => {
      const p = { ...NEEDLES, branch: NEEDLE_BRANCH_MAX, cap }
      const g = createGrowth(1728, 1080, seed, 1, p)
      let m = 0
      for (let i = 0; i < 40000 && !g.done; i++) { tick(g, p); m = Math.max(m, g.segN) }
      return m / g.segCap
    }
    for (const seed of [8, 11]) expect(peak(seed, 0.95)).toBeLessThan(peak(seed, 0.8) + 0.05)
  }, 120000)

  it('the Branchiness help quotes the cap', () => {
    expect(frostSchema.shape.branch.meta()?.help).toContain(String(NEEDLE_BRANCH_MAX))
  })
})

describe('frost depth on sprouts', () => {
  it('plume sprouts off existing ice keep to the rim too', () => {
    // the deepest 1% of segment ends, frame stems and sprouts together (specks off). Measured 49 vs
    // 269 px; with sprouts unscaled the low end reads 135
    const p99 = (cap: number) => {
      const p = { ...PLUMES, cap, specks: 0 }
      const g = createGrowth(800, 600, 7, 1, p)
      for (let i = 0; i < 40000 && !g.done; i++) tick(g, p)
      const d: number[] = []
      for (let k = 0; k < g.segN; k++) d.push(edgeDist(g, g.segs[k * STRIDE + 2], g.segs[k * STRIDE + 3]))
      d.sort((a, b) => a - b)
      return d[Math.floor(d.length * 0.99)]
    }
    expect(p99(0.3)).toBeLessThan(p99(0.8) * 0.3)
  })
})
