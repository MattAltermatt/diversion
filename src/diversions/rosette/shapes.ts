import type { ShapeName } from './types'

/** Every shape, in the order the Shape group lists them. */
export const SHAPES: readonly ShapeName[] = [
  'Petal', 'Teardrop', 'Spike', 'Diamond', 'Heart', 'Flame', 'Lancet', 'Scallop', 'Leaf',
]

/** The subset of the 2D context a shape is emitted into. `CanvasRenderingContext2D` satisfies it
 *  structurally; tests pass a recorder. (No `Path2D`: jsdom has none.) */
export interface PathSink {
  beginPath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void
  closePath(): void
}

/** Half-width of a copy in the unit frame (the shape spans x ∈ [0, 1]). The slot's chord is
 *  sin(π/N); the 0.3 cap is load-bearing — at low N a full-slot shape merges with its neighbours
 *  into one flat hull (the probe's first capture). */
export function halfWidth(n: number, width: number): number {
  return Math.min(Math.sin(Math.PI / n), 0.3) * width
}

/** Emit one copy's outline in the unit frame: base at the origin, tip toward +x, half-width `hw`.
 *  Begins its own path. Ported from the confirmed probe (probe `r` → 1, `h` → `hw`), except Spike,
 *  whose base now meets the centre in a point so no copy reaches 90° from its own axis — the
 *  condition the two-pass overlap paint rests on. */
export function emitShape(s: PathSink, shape: ShapeName, hw: number): void {
  s.beginPath()
  switch (shape) {
    case 'Petal':
    case 'Leaf': // pointed lens
      s.moveTo(0, 0)
      s.quadraticCurveTo(0.55, hw * 2, 1, 0)
      s.quadraticCurveTo(0.55, -hw * 2, 0, 0)
      break
    case 'Teardrop': // narrow at the centre, round at the tip
      s.moveTo(0, 0)
      s.bezierCurveTo(0.35, hw * 0.9, 0.6, hw * 1.35, 0.82, hw * 1.05)
      s.bezierCurveTo(1.02, hw * 0.7, 1.02, -hw * 0.7, 0.82, -hw * 1.05)
      s.bezierCurveTo(0.6, -hw * 1.35, 0.35, -hw * 0.9, 0, 0)
      break
    case 'Spike': // thin ray
      s.moveTo(0, 0)
      s.lineTo(0.12, hw * 0.35)
      s.lineTo(1, 0)
      s.lineTo(0.12, -hw * 0.35)
      break
    case 'Diamond':
      s.moveTo(0, 0)
      s.lineTo(0.62, hw)
      s.lineTo(1, 0)
      s.lineTo(0.62, -hw)
      break
    case 'Heart': // two lobes with a notch at the tip
      s.moveTo(0, 0)
      s.bezierCurveTo(0.4, hw * 0.6, 0.75, hw * 1.5, 0.96, hw * 0.75)
      s.quadraticCurveTo(1.04, hw * 0.2, 0.84, 0)
      s.quadraticCurveTo(1.04, -hw * 0.2, 0.96, -hw * 0.75)
      s.bezierCurveTo(0.75, -hw * 1.5, 0.4, -hw * 0.6, 0, 0)
      break
    case 'Flame': // ogee: S-curved sides to a flicked tip (asymmetric on purpose)
      s.moveTo(0, 0)
      s.bezierCurveTo(0.3, hw * 1.6, 0.7, hw * 0.9, 1, hw * 0.25)
      s.bezierCurveTo(0.72, -hw * 0.15, 0.45, -hw * 1.3, 0, 0)
      break
    case 'Lancet': // long, even-sided lens
      s.moveTo(0, 0)
      s.bezierCurveTo(0.15, hw * 1.3, 0.85, hw * 1.3, 1, 0)
      s.bezierCurveTo(0.85, -hw * 1.3, 0.15, -hw * 1.3, 0, 0)
      break
    case 'Scallop': // fan whose tip is three bumps
      s.moveTo(0, 0)
      s.lineTo(0.8, hw)
      s.quadraticCurveTo(1.11, hw * 0.667, 0.9, hw / 3)
      s.quadraticCurveTo(1.1, 0, 0.9, -hw / 3)
      s.quadraticCurveTo(1.11, -hw * 0.667, 0.8, -hw)
      break
  }
  s.closePath()
}

/** Leaf's midrib: an open stroke along the axis, drawn whether or not outlines are on. */
export function emitMidrib(s: PathSink): void {
  s.beginPath()
  s.moveTo(0.06, 0)
  s.lineTo(0.9, 0)
}

/** Measured `max|y| / hw` of each outline (shapes.test.ts pins these against the implementation). */
export const SHAPE_MAX_Y: Readonly<Record<ShapeName, number>> = {
  Petal: 1, Teardrop: 1.143, Spike: 0.35, Diamond: 1, Heart: 1.035,
  Flame: 0.977, Lancet: 0.975, Scallop: 1, Leaf: 1,
}

/** Flatten a shape's outline into points: each curve at `steps` params, `closePath` appends the
 *  start point. For tests and bounds checks. */
export function sampleOutline(shape: ShapeName, hw: number, steps = 32): [number, number][] {
  const pts: [number, number][] = []
  let cx = 0, cy = 0, sx = 0, sy = 0
  const sink: PathSink = {
    beginPath() {},
    moveTo(x, y) { cx = sx = x; cy = sy = y; pts.push([x, y]) },
    lineTo(x, y) { cx = x; cy = y; pts.push([x, y]) },
    quadraticCurveTo(qx, qy, x, y) {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t
        pts.push([u * u * cx + 2 * u * t * qx + t * t * x, u * u * cy + 2 * u * t * qy + t * t * y])
      }
      cx = x; cy = y
    },
    bezierCurveTo(ax, ay, bx, by, x, y) {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t
        pts.push([
          u * u * u * cx + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * x,
          u * u * u * cy + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * y,
        ])
      }
      cx = x; cy = y
    },
    closePath() { pts.push([sx, sy]); cx = sx; cy = sy },
  }
  emitShape(sink, shape, hw)
  return pts
}
