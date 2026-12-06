import { describe, expect, it } from 'vitest'
import { SHAPES, SHAPE_MAX_Y, emitMidrib, emitShape, halfWidth, sampleOutline, type PathSink } from './shapes'
import type { ShapeName } from './types'

function recorder() {
  const calls: string[] = []
  const sink: PathSink = {
    beginPath: () => calls.push('beginPath'),
    moveTo: (x, y) => calls.push(`moveTo ${x} ${y}`),
    lineTo: (x, y) => calls.push(`lineTo ${x} ${y}`),
    quadraticCurveTo: (...a) => calls.push(`quad ${a.join(' ')}`),
    bezierCurveTo: (...a) => calls.push(`bez ${a.join(' ')}`),
    closePath: () => calls.push('closePath'),
  }
  return { calls, sink }
}

describe('shape library', () => {
  it.each(SHAPES)('%s is a closed outline inside its slot', (shape) => {
    const hw = 0.2
    const pts = sampleOutline(shape, hw, 64)
    const [fx, fy] = pts[0]
    const [lx, ly] = pts[pts.length - 1]
    expect(Math.hypot(lx - fx, ly - fy)).toBeLessThan(1e-9)
    const xs = pts.map((p) => p[0])
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0)
    expect(Math.min(...xs)).toBeLessThanOrEqual(0.01) // anchored at the centre
    expect(Math.max(...xs)).toBeLessThanOrEqual(1.001)
    expect(Math.max(...xs)).toBeGreaterThan(0.95) // reaches the layer's radius
    const maxY = Math.max(...pts.map((p) => Math.abs(p[1])))
    expect(maxY).toBeLessThanOrEqual(SHAPE_MAX_Y[shape] * 1.05 * hw)
    expect(maxY).toBeGreaterThanOrEqual(SHAPE_MAX_Y[shape] * 0.95 * hw)
    expect(maxY).toBeGreaterThanOrEqual(0.25 * hw)
  })

  it('pins the measured widths and holds every shape to the 2.0 cap', () => {
    expect(SHAPE_MAX_Y).toEqual({
      Petal: 1, Teardrop: 1.143, Spike: 0.35, Diamond: 1, Heart: 1.035,
      Flame: 0.977, Lancet: 0.975, Scallop: 1, Leaf: 1,
    })
    for (const k of Object.values(SHAPE_MAX_Y)) expect(k).toBeLessThanOrEqual(2)
  })

  it('no copy reaches 90° from its own axis at the widest setting (the two-pass paint needs it)', () => {
    // Widest copy anywhere: lowest N (3), Width 1.6, jitter 1.25 — the 0.3 cap binds.
    const hw = halfWidth(3, 1.6 * 1.25)
    expect(hw).toBeCloseTo(0.6, 12)
    for (const shape of SHAPES) {
      const pts = sampleOutline(shape, hw, 256).filter(([x, y]) => Math.hypot(x, y) > 1e-9)
      const span = Math.max(...pts.map(([x, y]) => Math.atan2(Math.abs(y), x)))
      expect(span, shape).toBeLessThan(Math.PI / 2 - 0.05)
    }
  })

  it('caps the half-width at 0.3 and follows the chord below the cap', () => {
    expect(halfWidth(5, 1)).toBe(0.3)
    expect(halfWidth(24, 1)).toBe(Math.sin(Math.PI / 24))
    expect(halfWidth(24, 1.5)).toBe(Math.sin(Math.PI / 24) * 1.5)
  })

  it('begins its own path and closes it', () => {
    for (const shape of SHAPES) {
      const { calls, sink } = recorder()
      emitShape(sink, shape, 0.2)
      expect(calls[0]).toBe('beginPath')
      expect(calls[calls.length - 1]).toBe('closePath')
    }
  })

  it("draws Leaf's outline exactly as Petal's; the midrib is separate", () => {
    const leaf = recorder(), petal = recorder()
    emitShape(leaf.sink, 'Leaf' satisfies ShapeName, 0.2)
    emitShape(petal.sink, 'Petal', 0.2)
    expect(leaf.calls).toEqual(petal.calls)
    const rib = recorder()
    emitMidrib(rib.sink)
    expect(rib.calls).toEqual(['beginPath', 'moveTo 0.06 0', 'lineTo 0.9 0'])
  })

  it('scales the outline with hw (width is a draw-time multiplier)', () => {
    const a = sampleOutline('Teardrop', 0.1)
    const b = sampleOutline('Teardrop', 0.2)
    a.forEach(([x, y], i) => {
      expect(b[i][0]).toBeCloseTo(x, 12)
      expect(b[i][1]).toBeCloseTo(2 * y, 12)
    })
  })
})
