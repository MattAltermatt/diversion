import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../framework/rng'
import { createLip, stepLip, stepRow } from './model'
import { OLIVA, type SpeciesParams } from './species'

// Two independent ports of Meinhardt's BASIC (plan panel, 2026-12-05) agree on these to the
// last digit. A transposed term, a dropped /cells or a pre-step dbcc each move them by > 1e-3.
const GOLDEN_A = [
  0.008149183839515541, 0.180130451734799, 1.8205154209039198, 0.997725919880164,
  0.6335032466074565, 0.5189945071330658, 0.6185894177210814, 0.8134206822650247,
  0.9406301128403636, 0.9867753416117877,
]
const GOLDEN_C = 0.18970172102516536

interface Stats {
  fraction: number
  /** Longest run of consecutive rows that were all-0 or all-1, over every seed. */
  worstDeadRun: number
}

function sweep(cells: number, sp: SpeciesParams, seeds = 20, rows = 2000): Stats {
  const out = new Uint8Array(cells)
  let on = 0
  let worst = 0
  for (let s = 1; s <= seeds; s++) {
    const lip = createLip(cells, mulberry32(s), sp)
    let run = 0
    for (let r = 0; r < rows; r++) {
      stepRow(lip, sp, out)
      let n = 0
      for (let i = 0; i < cells; i++) n += out[i]
      on += n
      if (n === 0 || n === cells) {
        run++
        if (run > worst) worst = run
      } else run = 0
    }
  }
  return { fraction: on / (seeds * rows * cells), worstDeadRun: worst }
}

const memo = new Map<string, Stats>()
function stats(cells: number, sp: SpeciesParams = OLIVA.params, seeds = 20): Stats {
  const key = `${cells}|${JSON.stringify(sp)}|${seeds}`
  let s = memo.get(key)
  if (!s) memo.set(key, (s = sweep(cells, sp, seeds)))
  return s
}

describe('seashell model', () => {
  it('reproduces the golden vector of Meinhardt’s BASIC', () => {
    const lip = createLip(630, mulberry32(7), OLIVA.params)
    for (let n = 0; n < 120; n++) stepLip(lip, OLIVA.params)
    for (let i = 0; i < 10; i++) expect(Math.abs(lip.a[i + 1] - GOLDEN_A[i])).toBeLessThan(1e-9)
    expect(Math.abs(lip.c - GOLDEN_C)).toBeLessThan(1e-9)
  })

  it.each([120, 240, 480])('holds the published pigment fraction at %i cells', (cells) => {
    // Measured 0.152–0.157 across sizes; the A1-order mutant reads 0.118, RB×3 reads 0.405.
    expect(stats(cells).fraction).toBeGreaterThan(0.154 * 0.9)
    expect(stats(cells).fraction).toBeLessThan(0.154 * 1.1)
  })

  it.each([120, 240, 480])('never dies or floods at %i cells', (cells) => {
    expect(stats(cells).worstDeadRun).toBeLessThanOrEqual(50)
  })

  it.each<[string, Partial<SpeciesParams>]>([
    ['SB × 10', { SB: OLIVA.params.SB * 10 }],
    ['RC × 0.1', { RC: OLIVA.params.RC * 0.1 }],
  ])('the dead-pattern check catches %s', (_name, patch) => {
    expect(stats(240, { ...OLIVA.params, ...patch }, 4).worstDeadRun).toBeGreaterThan(50)
  })

  it('writes 0/1 pigment for every cell of a row', () => {
    const lip = createLip(240, mulberry32(3), OLIVA.params)
    const out = new Uint8Array(240).fill(9)
    stepRow(lip, OLIVA.params, out)
    expect(out.every((v) => v === 0 || v === 1)).toBe(true)
  })
})
