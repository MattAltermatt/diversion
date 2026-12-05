// Timing: how many rows a frame may compute, and how fast the shell turns. Pure.
import { ZOOM_CAP } from './constants'
import { ITERS_PER_ROW } from './model'

/** Warm-up work per frame, in cell-iterations — never wall clock, which would break seed
 *  determinism and flake under CI load. ≈ 4.4 ms at the measured 2.2 ns per cell-iteration,
 *  leaving headroom on a 120 Hz display. Default warm-up (240 cells, ×4): ~8 frames. */
export const WARM_BUDGET = 2_000_000

export function warmRowsPerFrame(cells: number): number {
  return Math.max(1, Math.floor(WARM_BUDGET / (cells * ITERS_PER_ROW)))
}

/** The zoom runs at ln(whorl) / turnSeconds of the rim radius per second; floor the turn
 *  time so it never exceeds ZOOM_CAP. Changes nothing at ×2, and nothing at the default. */
export function effectiveTurnSeconds(turnSeconds: number, whorl: number): number {
  return Math.max(turnSeconds, Math.log(whorl) / ZOOM_CAP)
}

export function zoomRate(turnSeconds: number, whorl: number): number {
  return Math.log(whorl) / effectiveTurnSeconds(turnSeconds, whorl)
}
