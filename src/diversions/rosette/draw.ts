import { emitMidrib, emitShape, halfWidth } from './shapes'
import type { Layer, Look, Rgb } from './types'

const TAU = Math.PI * 2
const WHITE: Rgb = [255, 255, 255]

/** "#rrggbb" → 0–255 channels (the tuple form `Look` carries). */
export function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Blend `a` toward `b` by `t`, rounding to integer channels. */
export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

export function rgbaStr(c: Rgb, a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`
}

/** Index of the copy (`rot + 2πk/n`) with the smallest `(a − start) mod 2π`: the first one at or
 *  after `start`. The copies are evenly spaced, so the sorted order is just a rotation from here,
 *  and the draw loop walks it without allocating. */
export function firstCopy(n: number, rot: number, start: number): number {
  const step = TAU / n
  const d = (((rot - start) % TAU) + TAU) % TAU
  return Math.ceil((TAU - d) / step) % n
}

/** The angles of a layer's `n` copies, in increasing angle starting at `start` (test helper; the
 *  draw loop inlines the same walk). */
export function copyOrder(n: number, rot: number, start: number): number[] {
  const k0 = firstCopy(n, rot, start)
  return Array.from({ length: n }, (_, j) => rot + (((k0 + j) % n) * TAU) / n)
}

/** Paint one layer centred on (cx, cy); W, H are the CSS size. Rotational symmetry needs "the copy
 *  at the larger angle is on top" everywhere, but a painter's order is linear and the circle is not,
 *  so a single pass always leaves a seam. Two passes, each clipped to one screen half-plane, each
 *  painting every copy in increasing angle from 90° before its half: since no copy reaches more than
 *  90° from its own axis (its angular half-span about the centre, pinned in shapes.test.ts), the
 *  seam of each pass falls outside its clip. The halves meet on the centre line
 *  (device-pixel aligned by the caller), so no pixel is painted twice. */
export function drawLayer(
  ctx: CanvasRenderingContext2D, L: Layer, cx: number, cy: number, look: Look, W: number, H: number,
): void {
  const r = L.r
  if (r < 1 || L.alpha <= 0.002) return
  const hw = halfWidth(L.n, look.width * L.wj)
  const ink = look.inks[L.serial % look.inks.length]
  const a = L.alpha
  // Unit frame (drawn under scale(r, r)); dark at the heart, full ink at the tip, so overlapping
  // layers read by their edges. Alpha lives in the stops, never in globalAlpha.
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
  g.addColorStop(0, rgbaStr(mixRgb(ink, look.bg, 0.75), a))
  g.addColorStop(0.55, rgbaStr(mixRgb(ink, look.bg, 0.3), a))
  g.addColorStop(1, rgbaStr(ink, a))
  const edge = rgbaStr(mixRgb(ink, WHITE, 0.45), 0.85 * a)
  const leaf = L.shape === 'Leaf'

  ctx.save()
  ctx.translate(cx, cy)
  for (let half = 0; half < 2; half++) {
    // 0: below the centre line (screen angles 0..π), 1: above (π..2π).
    const start = half === 0 ? -Math.PI / 2 : Math.PI / 2
    ctx.save()
    ctx.beginPath()
    if (half === 0) ctx.rect(-cx - 2, 0, W + 4, H)
    else ctx.rect(-cx - 2, -H, W + 4, H)
    ctx.clip()
    const k0 = firstCopy(L.n, L.ang, start)
    for (let j = 0; j < L.n; j++) {
      const ang = L.ang + (((k0 + j) % L.n) * TAU) / L.n
      ctx.save()
      ctx.rotate(ang)
      ctx.scale(r, r)
      emitShape(ctx, L.shape, hw)
      ctx.fillStyle = g
      ctx.globalAlpha = 1
      ctx.fill()
      if (look.outline) {
        ctx.lineWidth = 1 / r
        ctx.strokeStyle = edge
        ctx.globalAlpha = 1
        ctx.stroke()
      }
      if (leaf) {
        emitMidrib(ctx)
        ctx.lineWidth = 1 / r
        ctx.strokeStyle = edge
        ctx.globalAlpha = 1
        ctx.stroke()
      }
      ctx.restore()
    }
    ctx.restore()
  }
  ctx.restore()
  ctx.globalAlpha = 1
}
