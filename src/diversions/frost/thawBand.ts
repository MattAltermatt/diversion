// Thaw band: during the thaw only segments near the front can change, so each redraw clears a
// rect and restrokes only the segments that can reach into it. Margins were measured (plan
// Revision 2): with the clip inset by front - CLIP_MARGIN, snapped to device px, and buckets
// from front - BAND_MARGIN, a band redraw matched a full redraw to 0 wrong pixels at 9 fronts.
import { STRIDE, type Growth } from './growth'

/** Clip rect inset: 26 key jitter + STEP + half the widest stroke + antialiasing. */
export const CLIP_MARGIN = 31
/** Buckets redrawn: wider than the clip so every stroke that reaches into it is restroked. */
export const BAND_MARGIN = 34

export interface Buckets {
  /** Segment indices sorted by bucket (1 px of edge distance). */
  order: Uint32Array
  /** start[b] = first position in order with bucket >= b; length = buckets + 1. */
  start: Uint32Array
  /** Reused by every bandSelect of this thaw (20 Hz): no per-redraw allocation. */
  scratch: Uint32Array
}

function minEdge(g: Growth, o: number): number {
  const s = g.segs
  const e1 = Math.min(s[o], s[o + 1], g.w - s[o], g.h - s[o + 1])
  const e2 = Math.min(s[o + 2], s[o + 3], g.w - s[o + 2], g.h - s[o + 3])
  return Math.max(0, Math.min(e1, e2))
}

/** Counting sort of segments by the edge distance of their nearer endpoint. */
export function bucketByEdge(g: Growth): Buckets {
  const n = g.segN
  const nb = Math.ceil(Math.min(g.w, g.h) / 2) + 2
  const bucket = new Uint32Array(n)
  const count = new Uint32Array(nb + 1)
  for (let i = 0; i < n; i++) {
    const b = Math.min(nb - 1, Math.floor(minEdge(g, i * STRIDE)))
    bucket[i] = b
    count[b + 1]++
  }
  for (let b = 0; b < nb; b++) count[b + 1] += count[b]
  const start = count.slice()
  const order = new Uint32Array(n)
  const fill = count.slice(0, nb)
  for (let i = 0; i < n; i++) order[fill[bucket[i]]++] = i
  return { order, start, scratch: new Uint32Array(n) }
}

/** Indices to restroke for this front: key < front and bucket >= front - BAND_MARGIN. The view
 * aliases the buckets' scratch, so it is valid until the next call. */
export function bandSelect(g: Growth, b: Buckets, front: number): Uint32Array {
  const nb = b.start.length - 1
  const from = Math.max(0, Math.min(nb, Math.floor(front - BAND_MARGIN)))
  // key = edge of the far endpoint + a jitter >= 0, so key < front puts the nearer endpoint's
  // bucket at or below floor(front): nothing deeper can be selected, and the scan stops there.
  const to = b.start[Math.max(0, Math.min(nb, Math.floor(front) + 2))] // +1 more: a float32 key can round an ulp under its edge
  const out = b.scratch
  let k = 0
  for (let j = b.start[from]; j < to; j++) {
    const i = b.order[j]
    if (g.segs[i * STRIDE + 5] < front) out[k++] = i
  }
  return out.subarray(0, k)
}
