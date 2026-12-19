// The night beyond the glass: a sky gradient, a low glow of town light, and out-of-focus lights,
// baked once per config into a device-px canvas.
import { mulberry32 } from '../../framework/rng'
import type { FrostConfig } from './schema'
import { hexRgb } from './render'

export interface Light {
  x: number
  y: number
  r: number
  /** Palette index. */
  color: number
  a: number
}

const TAU = Math.PI * 2

/** Palette weights: 0.6 to the first colour, the remaining 0.4 split geometrically (×0.6). */
export function paletteWeights(n: number): number[] {
  if (n <= 1) return [1]
  const rest = Array.from({ length: n - 1 }, (_, k) => Math.pow(0.6, k))
  const sum = rest.reduce((a, b) => a + b, 0)
  return [0.6, ...rest.map((v) => (0.4 * v) / sum)]
}

export function layoutLights(seed: number, w: number, h: number, paletteLen: number, lights: number): Light[] {
  const r = mulberry32(seed ^ 0x51ed)
  const n = Math.round(((w * h) / 26000) * lights)
  const scale = Math.min(w, h) / 900
  const weights = paletteWeights(paletteLen)
  const out: Light[] = []
  for (let i = 0; i < n; i++) {
    const x = r() * w
    const y = h * (0.35 + 0.65 * Math.pow(r(), 0.7))
    const rad = (10 + Math.pow(r(), 2) * 46) * scale
    let pick = r()
    let color = 0
    while (color < weights.length - 1 && pick >= weights[color]) pick -= weights[color++]
    out.push({ x, y, r: rad, color, a: 0.05 + r() * 0.22 })
  }
  return out
}

const shade = (hex: string, k: number) => {
  const [r, g, b] = hexRgb(hex)
  return `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`
}

export function bakeBackdrop(
  c: HTMLCanvasElement, L: Light[], cfg: FrostConfig, w: number, h: number, dpr: number,
): void {
  const b = c.getContext('2d') as CanvasRenderingContext2D
  b.setTransform(1, 0, 0, 1, 0, 0)
  b.globalAlpha = 1
  b.globalCompositeOperation = 'source-over'
  b.clearRect(0, 0, c.width, c.height)
  b.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (cfg.scene === 'Plain') {
    b.fillStyle = shade(cfg.background, 0.5)
    b.fillRect(0, 0, w, h)
  } else {
    const g = b.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, shade(cfg.background, 1))
    g.addColorStop(0.55, shade(cfg.background, 0.86))
    g.addColorStop(1, shade(cfg.background, 0.45))
    b.fillStyle = g
    b.fillRect(0, 0, w, h)
    // a faint glow of town light on the low sky
    const [gr, gg, gb] = hexRgb(cfg.palette[0])
    const sky = b.createRadialGradient(w * 0.5, h * 1.1, 0, w * 0.5, h * 1.1, h * 0.9)
    sky.addColorStop(0, `rgba(${gr},${gg},${gb},0.16)`)
    sky.addColorStop(1, `rgba(${gr},${gg},${gb},0)`)
    b.fillStyle = sky
    b.fillRect(0, 0, w, h)
    // out-of-focus lights with the bright rim of a defocused disc
    b.globalCompositeOperation = 'lighter'
    for (const l of L) {
      const col = hexRgb(cfg.palette[Math.min(l.color, cfg.palette.length - 1)]).join(',')
      const d = b.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r)
      d.addColorStop(0, `rgba(${col},${l.a})`)
      d.addColorStop(0.8, `rgba(${col},${l.a * 0.9})`)
      d.addColorStop(0.93, `rgba(${col},${l.a * 1.25})`)
      d.addColorStop(1, `rgba(${col},0)`)
      b.fillStyle = d
      b.beginPath()
      b.arc(l.x, l.y, l.r, 0, TAU)
      b.fill()
    }
    b.globalCompositeOperation = 'source-over'
  }
  // vignette: the frame side of the pane is darker
  const v = b.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) * 0.6)
  v.addColorStop(0, 'rgba(0,0,0,0)')
  v.addColorStop(1, 'rgba(0,0,0,0.55)')
  b.fillStyle = v
  b.fillRect(0, 0, w, h)
}
