export type Phase = 'grow' | 'hold' | 'thaw' | 'clear'
/** p is thaw progress 0..1, accumulated so that changing `thaw` mid-thaw never moves the front back. */
export interface Cycle { phase: Phase; t: number; p: number; night: number }
export interface CycleParams { hold: number; thaw: number; frozen: boolean }
export const CLEAR_SECONDS = 5

function smoothstep(p: number): number {
  const x = p < 0 ? 0 : p > 1 ? 1 : p
  return x * x * (3 - 2 * x)
}

export function thawFront(w: number, h: number, p: number): number {
  return (Math.min(w, h) / 2 + 30) * (1 - smoothstep(p))
}

/** Advance by sec. Leftover time is NOT carried across a phase boundary. When frozen, never leaves 'hold'. */
export function advance(c: Cycle, sec: number, growDone: boolean, q: CycleParams): 'newNight' | null {
  switch (c.phase) {
    case 'grow':
      if (growDone) { c.phase = 'hold'; c.t = 0 }
      return null
    case 'hold':
      if (q.frozen) return null
      c.t += sec
      if (c.t >= q.hold) { c.phase = 'thaw'; c.t = 0; c.p = 0 }
      return null
    case 'thaw':
      c.t += sec
      c.p += sec / q.thaw
      if (c.p >= 1) { c.p = 1; c.phase = 'clear'; c.t = 0 }
      return null
    case 'clear':
      c.t += sec
      if (c.t >= CLEAR_SECONDS) {
        c.night += 1; c.phase = 'grow'; c.t = 0; c.p = 0
        return 'newNight'
      }
      return null
  }
}
