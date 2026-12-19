// Frost layers: crisp ice at device px, fog at CSS × 1/4 (stroked once per tick, as the probe
// did per frame), and the composite over the baked backdrop.
import { STRIDE, type Growth } from './growth'
import { CLIP_MARGIN } from './thawBand'

export const WIDTH = [1.35, 0.85, 0.55, 0.45]
export const ALPHA = [0.95, 0.8, 0.6, 0.5]
export const FOG_SCALE = 0.25
export const FOG_WIDTH = 14
/** Gen-0 fog stroke alpha (gen 1 is half). Calibrated against the approved probe's haze at cover
 * 0.45, 1728x1080, seed 7 (docs/mockups/2026-12-18-frost-fog-calibration.html): probe mean/p90/p99
 * 0.086/0.286/0.396, port 0.078/0.294/0.424. Recalibrate if STEP or FOG_WIDTH changes: stacking
 * depends on how many 14 px strokes overlap per px of stem. */
export const FOG_ALPHA = 0.034
/** The probe's fog tint; the frost colour tints it by FOG_TINT. */
const FOG_BASE = [200, 225, 255]
const FOG_TINT = 0.25

export interface Layers {
  dpr: number
  w: number
  h: number
  frost: HTMLCanvasElement
  fctx: CanvasRenderingContext2D
  fog: HTMLCanvasElement
  gctx: CanvasRenderingContext2D
  fogSoft: HTMLCanvasElement
  sctx: CanvasRenderingContext2D
  backdrop: HTMLCanvasElement
  /** Half the fog layer's size: the blur where ctx.filter is missing (Safari), by bilinear down/up. */
  fogTiny: HTMLCanvasElement
  tctx: CanvasRenderingContext2D
  /** The fog layer changed since its last blur: composite re-blurs only then. */
  fogDirty: boolean
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, w)
  c.height = Math.max(1, h)
  return c
}

const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d') as CanvasRenderingContext2D

export function createLayers(w: number, h: number, dpr: number): Layers {
  const frost = canvas(Math.floor(w * dpr), Math.floor(h * dpr))
  const fog = canvas(Math.ceil(w * FOG_SCALE), Math.ceil(h * FOG_SCALE))
  const fogSoft = canvas(fog.width, fog.height)
  const fogTiny = canvas(Math.ceil(fog.width / 2), Math.ceil(fog.height / 2))
  return {
    dpr, w, h,
    frost, fctx: ctx2d(frost),
    fog, gctx: ctx2d(fog),
    fogSoft, sctx: ctx2d(fogSoft),
    backdrop: canvas(frost.width, frost.height),
    fogTiny, tctx: ctx2d(fogTiny),
    fogDirty: true,
  }
}

export function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function fogColor(frost: string, a: number): string {
  const f = hexRgb(frost)
  const c = FOG_BASE.map((v, i) => Math.round(v + (f[i] - v) * FOG_TINT))
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`
}

function frostColor(frost: string, a: number): string {
  const [r, g, b] = hexRgb(frost)
  return `rgba(${r},${g},${b},${a})`
}

/** Stroke the listed segments (or a range) into the frost layer, one path per generation. */
function strokeFrost(L: Layers, g: Growth, frost: string, pick: (each: (i: number) => void) => void): void {
  const c = L.fctx
  c.setTransform(L.dpr, 0, 0, L.dpr, 0, 0)
  c.lineCap = 'round'
  c.globalCompositeOperation = 'source-over'
  c.globalAlpha = 1
  const s = g.segs
  for (let gen = 0; gen < 4; gen++) {
    let any = false
    c.beginPath()
    pick((i) => {
      const o = i * STRIDE
      if (s[o + 4] !== gen) return
      c.moveTo(s[o], s[o + 1])
      c.lineTo(s[o + 2], s[o + 3])
      any = true
    })
    if (!any) continue
    c.strokeStyle = frostColor(frost, ALPHA[gen])
    c.lineWidth = WIDTH[gen]
    c.stroke()
  }
}

/** Stroke segments [fresh, segN) and advance fresh. */
export function drawFresh(L: Layers, g: Growth, frost: string): void {
  if (g.fresh >= g.segN) return
  const from = g.fresh
  strokeFrost(L, g, frost, (each) => { for (let i = from; i < g.segN; i++) each(i) })
  g.fresh = g.segN
}

/** Stroke the gen 0/1 segments [fogFresh, segN) into the fog layer; call once per tick. */
export function strokeFog(L: Layers, g: Growth, frost: string): void {
  if (g.fogFresh >= g.segN) return
  L.fogDirty = true
  const c = L.gctx
  c.setTransform(FOG_SCALE, 0, 0, FOG_SCALE, 0, 0)
  c.lineCap = 'round'
  c.globalCompositeOperation = 'source-over'
  c.globalAlpha = 1
  c.lineWidth = FOG_WIDTH
  const s = g.segs
  for (let gen = 0; gen < 2; gen++) {
    let any = false
    c.beginPath()
    for (let i = g.fogFresh; i < g.segN; i++) {
      const o = i * STRIDE
      if (s[o + 4] !== gen) continue
      c.moveTo(s[o], s[o + 1])
      c.lineTo(s[o + 2], s[o + 3])
      any = true
    }
    if (!any) continue
    c.strokeStyle = fogColor(frost, gen === 0 ? FOG_ALPHA : FOG_ALPHA / 2)
    c.stroke()
  }
  g.fogFresh = g.segN
}

function clearAll(c: CanvasRenderingContext2D, cv: HTMLCanvasElement): void {
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, cv.width, cv.height)
}

/** Clear the frost layer and restroke every segment with key < front. Sets fresh = segN. */
export function redrawAll(L: Layers, g: Growth, frost: string, front: number): void {
  clearAll(L.fctx, L.frost)
  const s = g.segs
  strokeFrost(L, g, frost, (each) => {
    for (let i = 0; i < g.segN; i++) if (s[i * STRIDE + 5] < front) each(i)
  })
  g.fresh = g.segN
}

/** Clear the rect inset by front - CLIP_MARGIN (snapped to device px) and restroke idx inside it. */
export function redrawBand(L: Layers, g: Growth, frost: string, front: number, idx: Uint32Array): void {
  const c = L.fctx
  const px = Math.max(0, Math.floor((front - CLIP_MARGIN) * L.dpr))
  const rw = L.frost.width - 2 * px
  const rh = L.frost.height - 2 * px
  if (rw <= 0 || rh <= 0) return
  c.save()
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.beginPath()
  c.rect(px, px, rw, rh)
  c.clip()
  c.clearRect(px, px, rw, rh)
  strokeFrost(L, g, frost, (each) => { for (let k = 0; k < idx.length; k++) each(idx[k]) })
  c.restore()
}

/** Erase the fog inside the rect inset by front (the probe's thaw of the haze). */
export function eraseFog(L: Layers, front: number): void {
  const w = L.w - 2 * front
  const h = L.h - 2 * front
  if (w <= 0 || h <= 0) return
  L.gctx.setTransform(FOG_SCALE, 0, 0, FOG_SCALE, 0, 0)
  L.gctx.clearRect(front, front, w, h)
  L.fogDirty = true
}

export function clearLayers(L: Layers): void {
  clearAll(L.fctx, L.frost)
  clearAll(L.gctx, L.fog)
  L.fogDirty = true
}

/** Drop the layers' backing stores now rather than at the next GC (~60 MB at 4K). */
export function releaseLayers(L: Layers): void {
  for (const c of [L.frost, L.fog, L.fogSoft, L.fogTiny, L.backdrop]) { c.width = 0; c.height = 0 }
}

export function composite(ctx: CanvasRenderingContext2D, L: Layers, fog: number): void {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.imageSmoothingEnabled = true
  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = 1
  ctx.drawImage(L.backdrop, 0, 0, W, H)
  let src: HTMLCanvasElement = L.fog
  if ('filter' in L.sctx) {
    if (L.fogDirty) {
      // blur at quarter resolution (cheap), then upscale: soft fog with no stair-steps
      L.sctx.setTransform(1, 0, 0, 1, 0, 0)
      L.sctx.globalAlpha = 1
      L.sctx.clearRect(0, 0, L.fogSoft.width, L.fogSoft.height)
      L.sctx.filter = 'blur(2px)'
      L.sctx.drawImage(L.fog, 0, 0)
      L.sctx.filter = 'none'
      L.fogDirty = false
    }
    src = L.fogSoft
  } else {
    // no ctx.filter (Safari): halve it with smoothing, and the upscale below softens the rest
    if (L.fogDirty) {
      L.tctx.setTransform(1, 0, 0, 1, 0, 0)
      L.tctx.globalAlpha = 1
      L.tctx.globalCompositeOperation = 'source-over'
      L.tctx.imageSmoothingEnabled = true
      L.tctx.clearRect(0, 0, L.fogTiny.width, L.fogTiny.height)
      L.tctx.drawImage(L.fog, 0, 0, L.fogTiny.width, L.fogTiny.height)
      L.fogDirty = false
    }
    src = L.fogTiny
  }
  if (fog > 0) {
    ctx.globalAlpha = Math.min(1, fog)
    ctx.drawImage(src, 0, 0, W, H)
    if (fog > 1) {
      ctx.globalAlpha = fog - 1
      ctx.drawImage(src, 0, 0, W, H)
    }
  }
  ctx.globalAlpha = 1
  ctx.drawImage(L.frost, 0, 0, W, H)
  ctx.restore()
}
