import { hexToRgb, oklabToHex, parseHex6, srgbToOklab, type Lab } from '../../framework/color'

/** Linear RGB, 0..1 per channel — the form the shader is fed (`pow(hex, 2.2)`). */
export type LinearRGB = [number, number, number]

export interface Tones {
  /** The seam where a turn meets the turn before it. */
  suture: LinearRGB
  /** The shadowed, receding core of the spiral. */
  centre: LinearRGB
}

/** Contrast the derivation aims for. The test bars are 1.5:1 against the shell and 1.3:1
 *  against the ground; these sit above them so 8-bit rounding never lands a tone under. */
const SUTURE_VS_SHELL = 1.8
const CENTRE_VS_SHELL = 1.6
const VS_BACKGROUND = 1.4
const L_STEP = 0.005
/** How far the centre's hue leans toward the pigment's — a shadow takes the cast of
 *  what is around it. The suture keeps the shell's own hue. */
const CENTRE_PIGMENT_CAST = 0.35

/** The same linearisation the shader is fed, so contrast is judged on what is drawn. */
export function toLinear(hex: string): LinearRGB {
  const [r, g, b] = hexToRgb(hex)
  return [r ** 2.2, g ** 2.2, b ** 2.2]
}

export function luminance([r, g, b]: LinearRGB): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio on linear RGB, always ≥ 1. */
export function contrast(a: LinearRGB, b: LinearRGB): number {
  const ya = luminance(a), yb = luminance(b)
  return (Math.max(ya, yb) + 0.05) / (Math.min(ya, yb) + 0.05)
}

function lab(hex: string): Lab {
  const c = parseHex6(hex)
  return srgbToOklab(c.r, c.g, c.b)
}

/** A light shell has more room toward black than toward white; a dark one the reverse.
 *  The crossover is where the two maximum achievable contrasts are equal. */
function shouldDarken(shell: LinearRGB): boolean {
  const y = luminance(shell)
  return (y + 0.05) / 0.05 >= 1.05 / (y + 0.05)
}

/** Walk OKLab L away from the shell — ONE direction, chosen by `shouldDarken` — until the
 *  tone clears both bars. Contrast against the shell grows monotonically along the walk;
 *  against the ground it is V-shaped, so continuing past the ground is what clears it.
 *  If the walk hits the end of the range first, the extreme is returned. */
function walk(shell: LinearRGB, background: LinearRGB, start: Lab, darken: boolean, vsShell: number): LinearRGB {
  const dir = darken ? -1 : 1
  let tone = shell
  for (let L = start.L; L >= 0 && L <= 1; L += dir * L_STEP) {
    tone = toLinear(oklabToHex({ L, a: start.a, b: start.b }))
    if (contrast(tone, shell) >= vsShell && contrast(tone, background) >= VS_BACKGROUND) return tone
  }
  return tone
}

/** Suture and centre tones, derived from the shell so they stay legible on any colourway:
 *  darkened in OKLab L for a light shell, lightened for a dark one. Linear RGB out. */
export function deriveTones(shell: string, pigment: string, background: string): Tones {
  const s = toLinear(shell), bg = toLinear(background)
  const sl = lab(shell), pl = lab(pigment)
  const darken = shouldDarken(s)
  const t = CENTRE_PIGMENT_CAST
  const centreStart: Lab = { L: sl.L, a: sl.a + (pl.a - sl.a) * t, b: sl.b + (pl.b - sl.b) * t }
  return {
    suture: walk(s, bg, sl, darken, SUTURE_VS_SHELL),
    centre: walk(s, bg, centreStart, darken, CENTRE_VS_SHELL),
  }
}
