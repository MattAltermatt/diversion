// Meinhardt's Oliva porphyria lip model, ported line for line from his BASIC
// (docs/mockups/2026-12-05-seashell-flat-probe.html). Pure: no DOM, all randomness injected.
import type { SpeciesParams } from './species'

/** Iterations per drawn row (Meinhardt's KP). */
export const ITERS_PER_ROW = 12
/** Pigment threshold on the activator. */
export const PIGMENT_THRESHOLD = 0.5

export interface Lip {
  cells: number
  /** Activator, length cells + 2; index 0 and cells + 1 are padding. */
  a: Float64Array
  /** Inhibitor, same layout. */
  b: Float64Array
  /** Raw autocatalysis fluctuation 0.96 + 0.08·rnd; RA is applied per step. */
  jitter: Float64Array
  /** Global hormone. */
  c: number
  /**
   * Inhibitor decay factor. Starts at 1 − RB − 2·DB (the hormone treated as 1 on the first
   * iteration) and is set to 1 − 2·DB − RB/c AFTER each step — exactly as the BASIC does.
   * Recomputing it from the current c before each step moves the pattern (3e-3 at 120 steps).
   */
  dbcc: number
}

export function createLip(cells: number, rnd: () => number, sp: SpeciesParams): Lip {
  const a = new Float64Array(cells + 2)
  const b = new Float64Array(cells + 2)
  const jitter = new Float64Array(cells + 2)
  // Draw order is load-bearing: every jitter first, then the initially active cells.
  for (let i = 1; i <= cells; i++) {
    b[i] = 0.1
    jitter[i] = 0.96 + 0.08 * rnd()
  }
  for (let i = 10, j = 0; j < 30; j++) {
    a[i] = 1
    i = Math.floor(i + 100 * rnd() + 10)
    if (i > cells) break
  }
  return { cells, a, b, jitter, c: 0.5, dbcc: 1 - sp.RB - 2 * sp.DB }
}

/** One iteration of the reaction–diffusion along the lip. */
export function stepLip(lip: Lip, sp: SpeciesParams): void {
  const { cells, a, b, jitter } = lip
  const { DA, RA, SA, DB, RB, SB, RC } = sp
  const dac = 1 - RA - 2 * DA
  const dbcc = lip.dbcc
  let a1 = a[1]
  let b1 = b[1]
  a[cells + 1] = a[cells]
  b[cells + 1] = b[cells]
  let bsa = 0
  for (let i = 1; i <= cells; i++) {
    const af = a[i]
    const bf = b[i]
    const aq = (RA * jitter[i] * af * af) / (1 + SA * af * af)
    a[i] = af * dac + DA * (a1 + a[i + 1]) + aq / (SB + bf)
    b[i] = bf * dbcc + DB * (b1 + b[i + 1]) + aq
    bsa += RC * af
    a1 = af
    b1 = bf
  }
  lip.c = lip.c * (1 - RC) + bsa / cells
  lip.dbcc = 1 - 2 * DB - RB / lip.c
}

/** Advance one drawn row and write its pigment (1 = pigmented) into `out` (length cells). */
export function stepRow(lip: Lip, sp: SpeciesParams, out: Uint8Array): void {
  for (let k = 0; k < ITERS_PER_ROW; k++) stepLip(lip, sp)
  const a = lip.a
  for (let i = 1; i <= lip.cells; i++) out[i - 1] = a[i] > PIGMENT_THRESHOLD ? 1 : 0
}
