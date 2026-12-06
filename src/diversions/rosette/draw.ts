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

/** Whether `drawLayer` paints anything for this layer (the mask must agree). */
export const isDrawn = (L: Layer): boolean => L.r >= 1 && L.alpha > 0.002

/** Walk a layer's copies in paint order, centred on (cx, cy); W, H are the CSS size. Each copy is
 *  handed to `each` with the context rotated onto its axis and scaled by `L.r`, inside its own
 *  save/restore, along with its copy index (its angle is `L.ang + copy·2π/n`) and its place `j` in
 *  this half's paint order (copy = (firstCopy + j) mod n).
 *
 *  Rotational symmetry needs "the copy at the larger angle is on top" everywhere, but a painter's
 *  order is linear and the circle is not, so a single pass always leaves a seam. Two passes, each
 *  clipped to one screen half-plane, each painting every copy in increasing angle from 90° before
 *  its half: since no copy reaches more than 90° from its own axis (its angular half-span about the
 *  centre, pinned in shapes.test.ts), the seam of each pass falls outside its clip. The halves meet
 *  on the centre line (device-pixel aligned by the caller), so no pixel is painted twice. */
function walkCopies(
  ctx: CanvasRenderingContext2D, L: Layer, cx: number, cy: number, W: number, H: number,
  each: (copy: number, j: number) => void,
): void {
  const r = L.r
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
      const copy = (k0 + j) % L.n
      ctx.save()
      ctx.rotate(L.ang + (copy * TAU) / L.n)
      ctx.scale(r, r)
      each(copy, j)
      ctx.restore()
    }
    ctx.restore()
  }
  ctx.restore()
}

/** Paint one layer centred on (cx, cy); W, H are the CSS size. */
export function drawLayer(
  ctx: CanvasRenderingContext2D, L: Layer, cx: number, cy: number, look: Look, W: number, H: number,
): void {
  if (!isDrawn(L)) return
  const r = L.r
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
  walkCopies(ctx, L, cx, cy, W, H, () => {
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
  })
  ctx.globalAlpha = 1
}

/** Moiré goes on about one layer in three, by serial (so no RNG draw). */
export const isMoireLayer = (L: Layer): boolean => L.serial % 3 === 1

/** The most moiré layers the shader's slot table holds. */
export const MOIRE_SLOTS = 16
/** Mask code spacing: red = slot·SLOT_STEP, green = j·COPY_STEP, where `j` is the copy's place in
 *  its half's paint order (not its copy number). The shader decodes with the same constants. */
export const SLOT_STEP = 16
export const COPY_STEP = 8
/** The most copies a layer can have (the schema's largest `COPY_OPTIONS`). */
export const MAX_COPIES = 32

// Why paint order and not copy number: an antialiased edge blends the code of the copy on top with
// the one beneath, and rounding to the nearest multiple recovers one of them only when the two are
// ADJACENT codes. Within one half, a copy only ever overlaps the one painted just before it — the
// wrap (last over first) is the seam the half-plane clip exists to hide — so paint-order codes are
// always adjacent where they blend, while copy numbers jump from n−1 to 0 mid-pass. Two moiré
// LAYERS meeting at an edge can still blend non-adjacent slot codes; outlines cut the mask there.
const maskStyles: string[] = []
const maskStyle = (slot: number, j: number) =>
  (maskStyles[slot * MAX_COPIES + j] ??= `rgb(${slot * SLOT_STEP},${j * COPY_STEP},0)`)

/** The angle of the first copy painted in `half` (0: below the centre line, 1: above). The shader
 *  rebuilds each copy's angle as `maskBase + j·2π/n`. */
export function maskBase(L: Layer, half: 0 | 1): number {
  return L.ang + (firstCopy(L.n, L.ang, half === 0 ? -Math.PI / 2 : Math.PI / 2) * TAU) / L.n
}

/** Paint one layer into the moiré index mask, in the same order and geometry as `drawLayer`. A
 *  moiré layer (`slot` ≥ 0) writes its slot and copy codes opaquely; any other layer, and every
 *  outline, cuts the mask away with its own alpha, so stripes are covered exactly where the
 *  picture covers them. The stripes themselves are drawn by the GPU from this mask. */
export function drawMoireMask(
  ctx: CanvasRenderingContext2D, L: Layer, cx: number, cy: number, look: Look, W: number, H: number,
  slot: number,
): void {
  if (!isDrawn(L)) return
  const r = L.r
  const hw = halfWidth(L.n, look.width * L.wj)
  const a = L.alpha
  const cut = rgbaStr([0, 0, 0], a)
  const edgeCut = rgbaStr([0, 0, 0], 0.85 * a)
  const leaf = L.shape === 'Leaf'
  walkCopies(ctx, L, cx, cy, W, H, (_copy, j) => {
    emitShape(ctx, L.shape, hw)
    ctx.globalAlpha = 1
    if (slot >= 0) {
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = maskStyle(slot, j)
    } else {
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillStyle = cut
    }
    ctx.fill()
    ctx.globalCompositeOperation = 'destination-out'
    if (look.outline) {
      ctx.lineWidth = 1 / r
      ctx.strokeStyle = edgeCut
      ctx.stroke()
    }
    if (leaf) {
      emitMidrib(ctx)
      ctx.lineWidth = 1 / r
      ctx.strokeStyle = edgeCut
      ctx.stroke()
    }
  })
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
}
