// Slider ranges shared by the schema and the geometry. The ring buffer is sized at
// WHORL_MIN (the worst case), so the schema must never allow a smaller whorl than this.
export const WHORL_MIN = 2
export const WHORL_MAX = 8
export const TURN_SECONDS_MIN = 30
export const TURN_SECONDS_MAX = 600
export const CELL_OPTIONS = ['120', '240', '480'] as const
/** Fastest the endless zoom may run, as a fraction of the rim radius per second (owner
 *  deferred the call 2026-12-05; ~3%/s chosen to keep every corner calm — default is 1.4%/s).
 *  Zoom rate = ln(whorl) / turnSeconds, so the effective turn time is floored per whorl. */
export const ZOOM_CAP = 0.03
