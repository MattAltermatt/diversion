import { describe, expect, it } from 'vitest'
import {
  COPY_STEP, copyOrder, drawLayer, drawMoireMask, hexToRgb, maskBase, MAX_COPIES, mixRgb, MOIRE_SLOTS, rgbaStr, SLOT_STEP,
} from './draw'
import { COPY_OPTIONS } from './schema'
import { halfWidth, sampleOutline } from './shapes'
import type { Layer, Look, Rgb, ShapeName } from './types'

const TAU = Math.PI * 2
const W = 800, H = 600, CX = 400, CY = 300

interface Call { name: string; args: unknown[] }

/** A 2D context that records every method call AND every property assignment, with arguments.
 *  Property sets are recorded as `set:<prop>`. Gradients record their stops. save/restore stack
 *  the state like a real context, so a value set inside a save is gone after its restore (the
 *  caller's globalAlpha starts at 0.3, as if a sticky value had leaked in). */
function recorder() {
  const calls: Call[] = []
  const stops: [number, string][] = []
  let state: Record<string, unknown> = { globalAlpha: 0.3 }
  const stack: Record<string, unknown>[] = []
  const target: Record<string, unknown> = {
    createRadialGradient: (...args: unknown[]) => {
      calls.push({ name: 'createRadialGradient', args })
      return { addColorStop: (o: number, c: string) => stops.push([o, c]) }
    },
    save: () => { calls.push({ name: 'save', args: [] }); stack.push({ ...state }) },
    restore: () => { calls.push({ name: 'restore', args: [] }); state = stack.pop() ?? state },
  }
  const ctx = new Proxy(target, {
    get(t, prop) {
      if (typeof prop !== 'string') return undefined
      if (prop in t) return t[prop]
      if (prop in state) return state[prop]
      return (...args: unknown[]) => { calls.push({ name: prop, args }) }
    },
    set(_t, prop, value) {
      state[String(prop)] = value
      calls.push({ name: `set:${String(prop)}`, args: [value] })
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, stops, alpha: () => state.globalAlpha }
}

function layer(over: Partial<Layer>): Layer {
  return {
    serial: 0, shape: 'Petal', n: 16, rot0: 0, spin: 0, wj: 1, phase: 0, R: 250, ang: 0.13,
    p: 1, delay: 0, r: 250, alpha: 1, ...over,
  }
}
const INKS: Rgb[] = [[200, 40, 60], [40, 180, 220], [240, 200, 80]]
function look(over: Partial<Look> = {}): Look {
  return { inks: INKS, bg: [8, 8, 12], outline: true, width: 1, ...over }
}

// ---------- symmetry metric, fed from drawLayer's own recorded calls ----------

interface Region { x0: number; x1: number; y0: number; y1: number; order: number[] }

/** Each recorded clip becomes a region: its rect (in the translated frame) and the rotate angles
 *  that follow it, which are the paint order for samples inside it. With no clip at all, the
 *  whole plane is one region holding every rotate. */
function regionsFrom(calls: Call[]): Region[] {
  const regions: Region[] = []
  let lastRect: number[] | null = null
  let cur: Region | null = null
  const loose: number[] = []
  for (const c of calls) {
    if (c.name === 'rect') lastRect = c.args as number[]
    else if (c.name === 'clip') {
      const [x, y, w, h] = lastRect!
      cur = { x0: x, x1: x + w, y0: y, y1: y + h, order: [] }
      regions.push(cur)
    } else if (c.name === 'rotate') (cur ? cur.order : loose).push(c.args[0] as number)
  }
  if (regions.length === 0) regions.push({ x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity, order: loose })
  return regions
}

function inPoly(poly: [number, number][], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function edgeDist(poly: [number, number][], x: number, y: number): number {
  let d = Infinity
  for (let i = 0; i < poly.length - 1; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[i + 1]
    const dx = bx - ax, dy = by - ay
    const len2 = dx * dx + dy * dy
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2))
    d = Math.min(d, Math.hypot(x - ax - t * dx, y - ay - t * dy))
  }
  return d
}

const AMBIGUOUS = Symbol('ambiguous')
type Top = number | typeof AMBIGUOUS // copy index k, −1 = uncovered

/** The copy on top at polar sample (ρ, φ) (translated frame, CSS px), or AMBIGUOUS when the
 *  sample sits within 1e-3 (unit frame) of any copy's outline. */
function topAt(regions: Region[], poly: [number, number][], box: number[], L: Layer, rho: number, phi: number): Top {
  const x = rho * Math.cos(phi), y = rho * Math.sin(phi)
  const hits = regions.filter((g) => x >= g.x0 && x < g.x1 && y >= g.y0 && y < g.y1)
  if (hits.length !== 1) throw new Error(`sample (${x}, ${y}) lies in ${hits.length} clip regions`)
  let top = -1
  for (const a of hits[0].order) {
    // canvas rotate(a): local (u, v) → screen (u cos a − v sin a, u sin a + v cos a); invert.
    const u = (x * Math.cos(a) + y * Math.sin(a)) / L.r
    const v = (-x * Math.sin(a) + y * Math.cos(a)) / L.r
    if (u < box[0] || u > box[1] || v < box[2] || v > box[3]) continue // outside the hull's box ± 1e-3
    if (edgeDist(poly, u, v) < 1e-3) return AMBIGUOUS
    if (inPoly(poly, u, v)) {
      const k = Math.round((a - L.ang) / (TAU / L.n))
      top = ((k % L.n) + L.n) % L.n
    }
  }
  return top
}

/** Count of samples where top(φ + 2π/n) ≢ top(φ) + 1 (mod n), plus how many were compared. */
function symmetryFailures(L: Layer, lk: Look) {
  const rec = recorder()
  drawLayer(rec.ctx, L, CX, CY, lk, W, H)
  const regions = regionsFrom(rec.calls)
  const poly = sampleOutline(L.shape, halfWidth(L.n, lk.width * L.wj), 32)
  const e = 1e-3
  const box = [
    Math.min(...poly.map((q) => q[0])) - e, Math.max(...poly.map((q) => q[0])) + e,
    Math.min(...poly.map((q) => q[1])) - e, Math.max(...poly.map((q) => q[1])) + e,
  ]
  let fails = 0, compared = 0, covered = 0
  // From near the hub, where a copy overlaps k±2 and k±3 and a pass started too late shows its seam.
  for (let fi = 0; fi < RINGS; fi++) {
    const rho = (0.05 + 0.05 * fi) * L.r // 0.05, 0.1 … 0.95
    for (let j = 0; j < 720; j++) {
      const phi = (j * TAU) / 720
      const t0 = topAt(regions, poly, box, L, rho, phi)
      const t1 = topAt(regions, poly, box, L, rho, phi + TAU / L.n)
      if (t0 === AMBIGUOUS || t1 === AMBIGUOUS) continue
      compared++
      if (t0 >= 0) covered++
      const ok = t0 === -1 ? t1 === -1 : t1 === (t0 + 1) % L.n
      if (!ok) fails++
    }
  }
  return { fails, compared, covered }
}

const RINGS = 19

// Width here is look.width · wj, so 2.0 is the widest the schema can reach (1.6 × 1.25 jitter).
const CASES: [ShapeName, number, number][] = [
  ['Petal', 16, 1], ['Teardrop', 24, 2.0], ['Diamond', 24, 2.0], ['Flame', 7, 1.25],
  ['Lancet', 3, 2.0], ['Flame', 7, 2.0],
]

describe('drawLayer symmetry (from recorded calls)', () => {
  for (const [shape, n, w] of CASES) {
    it(`${shape} n=${n} width=${w}: the copy one slot on is on top one slot on`, () => {
      const L = layer({ shape, n })
      const res = symmetryFailures(L, look({ width: w }))
      // non-vacuity: most samples compared, and plenty of them covered (overlap exists to order)
      expect(res.compared).toBeGreaterThan(RINGS * 720 * 0.7)
      expect(res.covered).toBeGreaterThan(res.compared * 0.3)
      expect(res.fails).toBe(0)
    })
  }
})

// ---------- recorded-call contract ----------

const names = (calls: Call[]) => calls.map((c) => c.name)

describe('drawLayer calls', () => {
  it('clips exactly twice, each right after beginPath + rect, partitioning y at the centre', () => {
    const { ctx, calls } = recorder()
    drawLayer(ctx, layer({}), CX, CY, look(), W, H)
    const n = names(calls)
    const clips = n.flatMap((x, i) => (x === 'clip' ? [i] : []))
    expect(clips).toHaveLength(2)
    for (const i of clips) expect(n.slice(i - 2, i)).toEqual(['beginPath', 'rect'])
    const rects = clips.map((i) => calls[i - 1].args as number[])
    expect(rects[0]).toEqual([-CX - 2, 0, W + 4, H])
    expect(rects[1]).toEqual([-CX - 2, -H, W + 4, H])
    // they meet on y = 0 and together cover the canvas (translated frame: y ∈ [−CY, H − CY])
    expect(rects[0][1]).toBe(rects[1][1] + rects[1][3])
    for (const [x, , w] of rects) { expect(x).toBeLessThanOrEqual(-CX); expect(x + w).toBeGreaterThanOrEqual(W - CX) }
    expect(rects[0][1] + rects[0][3]).toBeGreaterThanOrEqual(H - CY)
    expect(rects[1][1]).toBeLessThanOrEqual(-CY)
  })

  it('fills 2n copies with lineWidth 1/r, each fill/stroke right after a globalAlpha = 1', () => {
    const L = layer({ n: 11, r: 180 })
    const { ctx, calls, alpha } = recorder()
    drawLayer(ctx, L, CX, CY, look(), W, H)
    const n = names(calls)
    expect(n.filter((x) => x === 'fill')).toHaveLength(2 * L.n)
    expect(n.filter((x) => x === 'stroke')).toHaveLength(2 * L.n)
    expect(n.filter((x) => x === 'rotate')).toHaveLength(2 * L.n)
    const widths = calls.filter((c) => c.name === 'set:lineWidth').map((c) => c.args[0])
    expect(widths.length).toBeGreaterThan(0)
    for (const lw of widths) expect(lw).toBeCloseTo(1 / L.r, 12)
    // since the previous draw or copy start, an explicit globalAlpha = 1
    for (let i = 0; i < calls.length; i++) {
      if (calls[i].name !== 'fill' && calls[i].name !== 'stroke') continue
      let ok = false
      for (let j = i - 1; j >= 0; j--) {
        const c = calls[j]
        if (c.name === 'fill' || c.name === 'stroke' || c.name === 'rotate') break
        if (c.name === 'set:globalAlpha') { ok = c.args[0] === 1; break }
      }
      expect(ok, `call #${i} (${calls[i].name}) without globalAlpha = 1 since the last draw`).toBe(true)
    }
    // every copy is scaled to r in a unit frame and drawn with a unit gradient
    for (const c of calls.filter((x) => x.name === 'scale')) expect(c.args).toEqual([L.r, L.r])
    expect(calls.filter((c) => c.name === 'createRadialGradient').map((c) => c.args)).toEqual([[0, 0, 0, 0, 0, 1]])
    expect(alpha()).toBe(1)
    // balanced save/restore
    expect(n.filter((x) => x === 'save')).toHaveLength(n.filter((x) => x === 'restore').length)
  })

  it('draws nothing at alpha ≈ 0 or r < 1', () => {
    for (const over of [{ alpha: 0 }, { alpha: 0.002 }, { r: 0.99 }]) {
      const { ctx, calls } = recorder()
      drawLayer(ctx, layer(over), CX, CY, look(), W, H)
      expect(calls, JSON.stringify(over)).toEqual([])
    }
  })

  it('outline off: no strokes, except Leaf, whose midrib is always stroked', () => {
    const shapes: ShapeName[] = ['Petal', 'Teardrop', 'Spike', 'Diamond', 'Heart', 'Flame', 'Lancet', 'Scallop']
    for (const shape of shapes) {
      const { ctx, calls } = recorder()
      drawLayer(ctx, layer({ shape }), CX, CY, look({ outline: false }), W, H)
      expect(names(calls).filter((x) => x === 'stroke'), shape).toHaveLength(0)
    }
    const L = layer({ shape: 'Leaf', n: 9 })
    for (const outline of [false, true]) {
      const { ctx, calls } = recorder()
      drawLayer(ctx, L, CX, CY, look({ outline }), W, H)
      const strokes = calls.flatMap((c, i) => (c.name === 'stroke' ? [i] : []))
      expect(strokes).toHaveLength((outline ? 2 : 1) * 2 * L.n)
      // the midrib: an open path along the axis, stroked in the outline colour
      const ribs = strokes.filter((i) => {
        const b = calls.slice(0, i).map((c) => c.name).lastIndexOf('beginPath')
        return calls[b + 1].name === 'moveTo' && (calls[b + 1].args as number[])[0] === 0.06
      })
      expect(ribs).toHaveLength(2 * L.n)
      const edge = rgbaStr(mixRgb(INKS[0], [255, 255, 255], 0.45), 0.85)
      for (const i of ribs) {
        const ss = calls.slice(0, i).filter((c) => c.name === 'set:strokeStyle').pop()
        expect(ss?.args[0]).toBe(edge)
      }
    }
  })

  it('the outline fades with the layer', () => {
    const { ctx, calls } = recorder()
    drawLayer(ctx, layer({ alpha: 0.5 }), CX, CY, look(), W, H)
    const set = calls.filter((c) => c.name === 'set:strokeStyle').map((c) => c.args[0])
    expect(set.length).toBeGreaterThan(0)
    for (const v of set) expect(v).toBe(rgbaStr(mixRgb(INKS[0], [255, 255, 255], 0.45), 0.425))
  })

  it('picks ink serial mod inks, alpha baked into the stops', () => {
    const inks: Rgb[] = [[10, 20, 30], [200, 100, 50]]
    const bg: Rgb = [0, 0, 0]
    const { ctx, stops } = recorder()
    drawLayer(ctx, layer({ serial: 5, alpha: 0.5 }), CX, CY, look({ inks, bg }), W, H)
    expect(stops).toEqual([
      [0, rgbaStr(mixRgb(inks[1], bg, 0.75), 0.5)],
      [0.55, rgbaStr(mixRgb(inks[1], bg, 0.3), 0.5)],
      [1, 'rgba(200,100,50,0.5)'],
    ])
  })
})

describe('moiré index mask', () => {
  /** Per copy, in order: the rotate angle, then the composite op, fill style and fill that follow. */
  function copies(calls: Call[]) {
    const out: { ang: number; op: unknown; style: unknown }[] = []
    let op: unknown = 'source-over'
    let style: unknown = null
    let ang = NaN
    for (const c of calls) {
      if (c.name === 'rotate') ang = c.args[0] as number
      else if (c.name === 'set:globalCompositeOperation') op = c.args[0]
      else if (c.name === 'set:fillStyle') style = c.args[0]
      else if (c.name === 'fill') out.push({ ang, op, style })
    }
    return out
  }

  it('drawLayer itself draws no stripes on any layer', () => {
    for (const serial of [0, 1, 4]) {
      const { ctx, calls } = recorder()
      drawLayer(ctx, layer({ serial, n: 7 }), CX, CY, look(), W, H)
      expect(names(calls).filter((x) => x === 'fill')).toHaveLength(2 * 7)
    }
  })

  it('a moiré slot writes slot and paint-order codes opaquely; base + j·step is the angle painted', () => {
    for (const L of [layer({ serial: 4, n: 9, alpha: 0.6, ang: 0.3 }), layer({ serial: 1, n: 32, ang: 5.9 })]) {
      const pic = recorder()
      drawLayer(pic.ctx, L, CX, CY, look(), W, H)
      const { ctx, calls, alpha } = recorder()
      drawMoireMask(ctx, L, CX, CY, look(), W, H, 3)
      const got = copies(calls)
      expect(got.map((c) => c.ang)).toEqual(copies(pic.calls).map((c) => c.ang))
      expect(got).toHaveLength(2 * L.n)
      got.forEach((c, i) => {
        const half = i < L.n ? 0 : 1
        const j = i % L.n
        expect(c.op).toBe('source-over')
        expect(c.style).toBe(`rgb(${3 * SLOT_STEP},${j * COPY_STEP},0)`)
        // what the shader rebuilds from the code is the angle actually painted
        const rebuilt = maskBase(L, half) + (j * 2 * Math.PI) / L.n
        expect(Math.cos(rebuilt - c.ang)).toBeCloseTo(1, 12)
      })
      expect(alpha()).toBe(1)
    }
  })

  it('every code fits a byte at the schema maxima (16 slots, 32 copies)', () => {
    expect(MAX_COPIES).toBe(Math.max(...COPY_OPTIONS.map(Number)))
    expect((MOIRE_SLOTS - 1) * SLOT_STEP).toBeLessThanOrEqual(255)
    expect((MAX_COPIES - 1) * COPY_STEP).toBeLessThanOrEqual(255)
  })

  it('any other layer cuts the mask by its own alpha; every outline cuts it too', () => {
    const L = layer({ serial: 2, n: 5, alpha: 0.4 })
    const { ctx, calls } = recorder()
    drawMoireMask(ctx, L, CX, CY, look(), W, H, -1)
    for (const c of copies(calls)) {
      expect(c.op).toBe('destination-out')
      expect(c.style).toBe('rgba(0,0,0,0.4)')
    }
    const strokes = calls.flatMap((c, i) => (c.name === 'stroke' ? [i] : []))
    expect(strokes).toHaveLength(2 * L.n)
    const last = (i: number, prop: string) => calls.slice(0, i).filter((c) => c.name === `set:${prop}`).pop()?.args[0]
    for (const i of strokes) {
      expect(last(i, 'globalCompositeOperation')).toBe('destination-out')
      expect(last(i, 'strokeStyle')).toBe(rgbaStr([0, 0, 0], 0.85 * 0.4))
    }
    const off = recorder()
    drawMoireMask(off.ctx, L, CX, CY, look({ outline: false }), W, H, 0)
    expect(names(off.calls)).not.toContain('stroke')
  })

  it('leaves the context as it found it, and skips a layer drawLayer skips', () => {
    const { ctx, calls } = recorder()
    drawMoireMask(ctx, layer({ serial: 1, n: 6 }), CX, CY, look(), W, H, 0)
    const n = names(calls)
    expect(n.filter((x) => x === 'save')).toHaveLength(n.filter((x) => x === 'restore').length)
    expect(calls.filter((c) => c.name === 'set:globalCompositeOperation').pop()?.args[0]).toBe('source-over')
    for (const over of [{ r: 0.5 }, { alpha: 0.001 }]) {
      const z = recorder()
      drawMoireMask(z.ctx, layer({ serial: 1, ...over }), CX, CY, look(), W, H, 0)
      expect(z.calls).toHaveLength(0)
    }
  })
})

describe('copyOrder', () => {
  it('returns every copy angle, in increasing angle from start', () => {
    const rot = 0.4, n = 7
    for (const start of [-Math.PI / 2, Math.PI / 2, 0, 5]) {
      const o = copyOrder(n, rot, start)
      expect(o).toHaveLength(n)
      const keys = o.map((a) => (((a - start) % TAU) + TAU) % TAU)
      for (let i = 1; i < n; i++) expect(keys[i]).toBeGreaterThan(keys[i - 1])
      expect([...o].sort((a, b) => a - b)).toEqual(
        Array.from({ length: n }, (_, k) => rot + (k * TAU) / n))
    }
  })
  it('starts at the first copy at or after start', () => {
    expect(copyOrder(4, 0, Math.PI / 2 - 1e-9)[0]).toBeCloseTo(Math.PI / 2, 12)
    expect(copyOrder(4, 0, -Math.PI / 2 + 0.1)[0]).toBeCloseTo(0, 12)
  })
})

describe('colour helpers', () => {
  it('hexToRgb and mixRgb', () => {
    expect(hexToRgb('#ff8000')).toEqual([255, 128, 0])
    expect(mixRgb([0, 0, 0], [255, 255, 255], 0.45)).toEqual([115, 115, 115])
  })
})
