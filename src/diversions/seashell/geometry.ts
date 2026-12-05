// The log-spiral geometry, the history ring's size and its tiled texture layout. Pure.
// Reference: docs/mockups/2026-12-05-seashell-spiral-probe.html. Every quantity here is
// RELATIVE to the newest row and the lip's angle, so nothing grows with runtime (the shader
// mirrors this; plan Task 4).
import { WHORL_MIN } from './constants'

const TAU = 2 * Math.PI
/** Largest texture side we rely on (WebGL2 guarantees 2048; 4096 is universal in practice). */
/** Texture width/height the layout aims for; a GPU reporting less passes its own limit. */
export const MAX_TEX = 4096

/** Inner edge of the centre fade, as a fraction of the rim radius Rs, once history is full. */
export const FADE_INNER = 0.03
/** Width of the centre fade, as a fraction of Rs. */
export const FADE_WIDTH = 0.14

/** Rows drawn per full turn, chosen so lip cells are near-square at the rim. */
export function rowsPerTurn(cells: number, whorl: number): number {
  return Math.round((TAU * cells) / (1 - 1 / whorl))
}

/**
 * Inverse-map a pixel to (row, position across the lip).
 *
 * `L = ln(r/Rs)/k` (the rim is at L = 0, inside is L < 0); `phi` = pixel angle minus the lip
 * angle. Returns `dRow` in rows relative to the lip (0 = the lip, −n = n rows older; positive
 * values are ahead of the lip) and `u` in (0, 1], suture → rim. `dRow` is fractional; turn it
 * into a row with `rowOffset`.
 */
export function lipAt(
  L: number,
  phi: number,
  k: number,
  whorl: number,
  rowsPerTurnN: number,
): { dRow: number; u: number } {
  const m = Math.ceil((L - phi) / TAU)
  const theta = phi + TAU * m
  const q = 1 / whorl
  const u = (Math.exp(k * (L - theta)) - q) / (1 - q)
  return { dRow: (theta * rowsPerTurnN) / TAU, u }
}

/**
 * THE index rule, shared by the tests, `History.get` and the shader:
 *   off = floor(dRow + fracRow)        0 = newest row, −n = n rows older
 *   grown        ⇔ off ≤ 0             (off ≥ 1 is background)
 *   never written ⇔ off ≤ −filled      (centre tone)
 * `fracRow` ∈ [0, 1) is how far the lip has advanced into the next row. Adding it anchors the
 * rows to the shell: a shell-fixed pixel keeps its absolute row as the lip creeps forward.
 * `floor(dRow)` alone would slide every row with the lip and never select the newest one
 * behind the lip.
 */
export function rowOffset(dRow: number, fracRow: number): number {
  return Math.floor(dRow + fracRow)
}

/** Turns between the rim and the completed fade's inner edge. */
export function visibleTurns(whorl: number): number {
  return Math.log(1 / FADE_INNER) / Math.log(whorl)
}

/**
 * Radius (fraction of Rs) the centre fade starts from: the outer bound of every never-written
 * pixel, floored at FADE_INNER. A pixel with `off ≤ −filled` has `dRow < 1 − filled − fracRow`,
 * so its radius is below `whorl^((1 − filled − fracRow)/rowsPerTurn)`; this takes the worst
 * case fracRow = 0 (one row more conservative than `whorl^(−filled/rowsPerTurn)`, which a
 * pixel at fracRow ≈ 0 can exceed). Recedes to FADE_INNER as history fills, so start-up and a
 * live whorl drag never show the ring's unwritten slots as a hard edge.
 */
export function fadeInner(filled: number, rowsPerTurnN: number, whorl: number): number {
  return Math.max(FADE_INNER, whorl ** ((1 - filled) / rowsPerTurnN))
}

/** History rows per texture line. */
function colsFor(cells: number, maxTex: number): number {
  return Math.floor(maxTex / cells)
}

/**
 * Ring capacity in rows: enough turns at the WORST (smallest) whorl for the oldest stored row
 * to sit inside FADE_INNER, plus a quarter turn, rounded up to a whole texture line.
 */
export function capacityFor(cells: number, maxTex = MAX_TEX): number {
  const rpt = rowsPerTurn(cells, WHORL_MIN)
  const raw = Math.ceil((visibleTurns(WHORL_MIN) + 0.25) * rpt)
  const cols = colsFor(cells, maxTex)
  return Math.ceil(raw / cols) * cols
}

/** Whether a lip of `cells` fits this GPU's texture limit at all. */
export function fitsTexture(cells: number, maxTex = MAX_TEX): boolean {
  const { texW, texH } = tileLayout(cells, capacityFor(cells, maxTex), maxTex)
  return Math.max(texW, texH) <= maxTex
}

/** 2-D tiling of the ring: `cols` rows side by side on each texture line. */
export function tileLayout(
  cells: number,
  capacity: number,
  maxTex = MAX_TEX,
): { cols: number; texW: number; texH: number } {
  const cols = colsFor(cells, maxTex)
  if (capacity % cols !== 0) {
    throw new RangeError(`capacity ${capacity} is not a multiple of cols ${cols}`)
  }
  return { cols, texW: cells * cols, texH: capacity / cols }
}

/** Texel of a ring slot: the row occupies x ∈ [x0, x0 + cells) on line y. */
export function slotToTexel(slot: number, cells: number, cols: number): { x0: number; y: number } {
  return { x0: (slot % cols) * cells, y: Math.floor(slot / cols) }
}
