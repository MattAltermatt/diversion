import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../framework/rng'
import { CELL_OPTIONS, WHORL_MAX, WHORL_MIN } from './constants'
import {
  FADE_INNER,
  capacityFor,
  fadeInner,
  lipAt,
  rowOffset,
  rowsPerTurn,
  slotToTexel,
  tileLayout,
  visibleTurns,
} from './geometry'

const TAU = 2 * Math.PI
const CELLS = CELL_OPTIONS.map(Number)
const WHORLS = [WHORL_MIN, 4, WHORL_MAX]
const FRACS = [0, 0.5, 0.99]

/** A pixel at radius ρ·Rs and angle phi from the lip, as the shader sees it. */
function pixel(rho: number, phi: number, whorl: number, rpt: number, fracRow: number) {
  const k = Math.log(whorl) / TAU
  const { dRow, u } = lipAt(Math.log(rho) / k, phi, k, whorl, rpt)
  return { dRow, u, off: rowOffset(dRow, fracRow) }
}

/** n log-spaced radii (fractions of Rs) from lo to hi inclusive. */
function logRadii(lo: number, hi: number, n: number): number[] {
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(lo * (hi / lo) ** (i / (n - 1)))
  return out
}

describe('rowsPerTurn', () => {
  it('matches the spec figure: 240 cells at ×4 is 2011 rows per turn', () => {
    expect(rowsPerTurn(240, 4)).toBe(2011)
  })
})

describe('lipAt', () => {
  it('u spans the whole lip, suture to rim, over the grown shell', () => {
    for (const w of WHORLS) {
      const rpt = rowsPerTurn(240, w)
      let lo = Infinity
      let hi = -Infinity
      for (const rho of logRadii(1e-3, 1, 200)) {
        for (let a = 0; a < 360; a++) {
          const p = pixel(rho, (a / 360) * TAU - Math.PI, w, rpt, 0)
          if (p.off > 0) continue
          lo = Math.min(lo, p.u)
          hi = Math.max(hi, p.u)
        }
      }
      expect(lo).toBeGreaterThanOrEqual(0)
      expect(hi).toBeLessThanOrEqual(1)
      expect(lo).toBeLessThan(0.01)
      expect(hi).toBeGreaterThan(0.99)
    }
  })

  it('is self-similar: one turn inward is the same u, exactly one rowsPerTurn older', () => {
    const rnd = mulberry32(11)
    for (const w of WHORLS) {
      const k = Math.log(w) / TAU
      const rpt = rowsPerTurn(240, w)
      for (let n = 0; n < 2000; n++) {
        // L ≤ −4π keeps both points well inside the grown shell.
        const L = -4 * Math.PI - rnd() * 40
        const phi = rnd() * TAU - Math.PI
        const inner = lipAt(L, phi, k, w, rpt)
        const outer = lipAt(L + TAU, phi, k, w, rpt)
        expect(Math.abs(outer.u - inner.u)).toBeLessThan(1e-12)
        expect(Math.abs(outer.dRow - inner.dRow - rpt)).toBeLessThan(1e-9)
        expect(outer.dRow).toBeLessThanOrEqual(0)
      }
    }
  })
})

describe('rowOffset — the one index rule', () => {
  it('selects the newest row next to the rim at every fracRow, one row wide and anchored', () => {
    const rpt = rowsPerTurn(240, 4)
    const k = Math.log(4) / TAU
    const dTheta = TAU / rpt
    for (const f of FRACS) {
      let count = 0
      let minD = Infinity
      let maxD = -Infinity
      // Pixels within two rows of the rim, inside it, spanning a few rows either side of the lip.
      for (let i = 0; i <= 200; i++) {
        const L = -(i / 200) * 2 * dTheta
        for (let j = 0; j <= 400; j++) {
          const phi = (j / 400 - 0.5) * 4 * dTheta
          const { dRow } = lipAt(L, phi, k, 4, rpt)
          const off = rowOffset(dRow, f)
          if (off !== 0) continue
          count++
          minD = Math.min(minD, dRow)
          maxD = Math.max(maxD, dRow)
        }
      }
      expect(count).toBeGreaterThan(0)
      // The newest row is the slab dRow ∈ [−f, 1 − f): it sits on the shell, not slid with the lip.
      expect(minD).toBeCloseTo(-f, 1)
      expect(maxD).toBeCloseTo(1 - f, 1)
    }
  })

  it('a shell-fixed pixel keeps its absolute row while the lip advances within a row', () => {
    const newest = 1000
    for (const abs of [990.3, 997.75, 999.1, 1000.2, 1000.6]) {
      for (const f of [0, 0.25, 0.5, 0.75, 0.99]) {
        // The lip sits at newest + f rows, so the pixel is (abs − newest − f) rows from it.
        expect(newest + rowOffset(abs - newest - f, f)).toBe(Math.floor(abs))
      }
    }
  })
})

describe('capacityFor', () => {
  it('hides the oldest stored row under the completed fade at every cells × whorl corner', () => {
    for (const cells of CELLS) {
      const cap = capacityFor(cells)
      for (const w of WHORLS) {
        const rpt = rowsPerTurn(cells, w)
        // Once the ring is full the fade has receded all the way.
        expect(fadeInner(cap, rpt, w)).toBe(FADE_INNER)
        let minOff = Infinity
        for (const rho of logRadii(FADE_INNER * (1 + 1e-9), 1, 60)) {
          for (let a = 0; a < 720; a++) {
            for (const f of FRACS) {
              const p = pixel(rho, (a / 720) * TAU - Math.PI, w, rpt, f)
              if (p.off <= 0) minOff = Math.min(minOff, p.off)
            }
          }
        }
        // Every pixel outside FADE_INNER reads a row the ring still holds, older ones included.
        expect(minOff).toBeGreaterThanOrEqual(-(cap - 1))
        if (w === WHORL_MIN) {
          // Sized at the worst whorl, not wildly oversized: under a third of a turn to spare.
          expect(cap - 1 + minOff).toBeLessThan(0.3 * rpt)
        }
      }
    }
  })
})

describe('tileLayout / slotToTexel', () => {
  it('fits 4096² at every corner, whole texel lines, slots map one-to-one', () => {
    for (const cells of CELLS) {
      // capacityFor depends on cells only (sized at WHORL_MIN), so each whorl corner shares it.
      const cap = capacityFor(cells)
      const { cols, texW, texH } = tileLayout(cells, cap)
      expect(cap % cols).toBe(0)
      expect(texW).toBeLessThanOrEqual(4096)
      expect(texH).toBeLessThanOrEqual(4096)
      expect(texW).toBe(cells * cols)
      expect(texH * cols).toBe(cap)
      const seen = new Set<number>()
      let outside = 0
      for (let s = 0; s < cap; s++) {
        const { x0, y } = slotToTexel(s, cells, cols)
        if (x0 % cells !== 0 || x0 < 0 || x0 + cells > texW || y < 0 || y >= texH) outside++
        seen.add(y * texW + x0)
      }
      expect(outside).toBe(0)
      expect(seen.size).toBe(cap)
    }
  })

  it('refuses a capacity that is not a whole number of texel lines', () => {
    expect(() => tileLayout(240, capacityFor(240) + 1)).toThrow(RangeError)
  })
})

describe('never-written rows stay hidden', () => {
  it('after warm-up at whorl s and a drag to whorl d, unwritten pixels lie inside fadeInner', () => {
    for (const cells of CELLS) {
      const cap = capacityFor(cells)
      for (const s of WHORLS) {
        const filled = Math.min(cap, Math.ceil(visibleTurns(s) * rowsPerTurn(cells, s) + 100))
        for (const d of WHORLS) {
          const rpt = rowsPerTurn(cells, d)
          const fi = fadeInner(filled, rpt, d)
          // Log sweep plus a dense band just inside fadeInner, where the boundary is.
          const radii = logRadii(1e-9, 1, 240)
          for (let j = 0; j <= 60; j++) radii.push(fi * (1 - j * 1e-3))
          let count = 0
          let maxRho = 0
          let exposed = 0
          for (const rho of radii) {
            if (rho > 1) continue
            for (let a = 0; a < 720; a++) {
              for (const f of FRACS) {
                const p = pixel(rho, (a / 720) * TAU - Math.PI, d, rpt, f)
                if (p.off > -filled) continue
                count++
                maxRho = Math.max(maxRho, rho)
                if (rho > fi * (1 + 1e-12)) exposed++
              }
            }
          }
          expect(exposed, `cells ${cells}, ×${s} → ×${d}`).toBe(0)
          expect(count).toBeGreaterThan(0)
          // Tight, not vacuous: when the fade is above its floor it hugs the real boundary.
          if (fi > FADE_INNER) expect(maxRho).toBeGreaterThan(0.95 * fi)
        }
      }
    }
  })

  it('the outermost unwritten pixel, constructed on the boundary, is inside fadeInner', () => {
    // The grid above cannot resolve one row (~2e-4 of the radius). Build the worst pixel
    // directly: on the rim (θ = L) of the row just older than the oldest written one, a hair
    // inside the written/unwritten boundary at dRow = 1 − filled − fracRow.
    for (const w of WHORLS) {
      const rpt = rowsPerTurn(240, w)
      const k = Math.log(w) / TAU
      for (const filled of [1, 37, rpt, 3 * rpt + 5]) {
        for (const f of [0, 0.5, 0.99]) {
          const theta = ((1 - filled - f - 1e-6) * TAU) / rpt
          const L = theta - 1e-12
          const phi = theta - TAU * Math.round(theta / TAU)
          const { dRow } = lipAt(L, phi, k, w, rpt)
          expect(rowOffset(dRow, f)).toBe(-filled)
          expect(Math.exp(k * L)).toBeLessThanOrEqual(fadeInner(filled, rpt, w))
        }
      }
    }
  })
})
