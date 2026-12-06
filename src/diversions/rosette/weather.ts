import { mulberry32 } from '../../framework/rng'

/** The effects "weather": a seeded schedule that fades effects in and out, sometimes one at a
 *  time, sometimes handing one to the next, so the piece keeps changing on a scale of minutes.
 *
 *  One global arrival clock (not one timer per effect): with independent timers the chance that
 *  nothing is on is the product of six rest fractions, which no duration choice can lift into a
 *  calm 10–30 %. Scheduling runs on a fixed 0.1 s tick of weather time, counted in whole
 *  microseconds, so the timeline is the same at any frame rate; strength is read continuously
 *  between ticks, so there is no 10 Hz staircase. */

export const EFFECTS = ['tracers', 'fringe', 'sheen', 'moire', 'stream', 'glow'] as const
export type EffectName = (typeof EFFECTS)[number]
export type Strengths = Record<EffectName, number>
export type EffectsMode = 'Off' | 'Weather' | 'Fixed'
export type Phase = 'rest' | 'in' | 'hold' | 'out'

export interface WeatherCfg {
  mode: EffectsMode
  caps: Strengths
  /** Weather time per piece second. */
  pace: number
  /** The most effects visible at once (a handoff's crossfade may show one more). */
  most: number
}

export interface FxLife {
  phase: Phase
  /** Seconds into the current phase, on the tick grid. */
  t: number
  /** Length of the current phase, s. */
  dur: number
  starts: number
  /** Weather time the last `out` ended, s. */
  endedAt: number
}

export type WeatherEvent = [tick: number, effect: number, phase: Phase]

export interface Weather {
  lives: Record<EffectName, FxLife>
  /** Weather time not yet consumed by a tick, in whole µs. */
  acc: number
  ticks: number
  /** Seconds of weather time until the next arrival. */
  nextArrival: number
  handoffs: number
  solos: number
  /** Per-effect duration streams (0–5) and the scheduler stream (6). */
  rng: (() => number)[]
  /** Set by tests to record every phase entered. */
  log?: WeatherEvent[]
}

const TICK_US = 100_000
const TICK = TICK_US / 1e6
const IN_OUT: [number, number] = [12, 20]
const HOLD: [number, number] = [30, 90]
const FIRST: [number, number] = [20, 45]
const GAP: [number, number] = [90, 210]
const RETRY: [number, number] = [20, 60]
const NO_REPEAT = 60
const HANDOFF_P = 0.5
const SCHED = 6

const draw = (r: () => number, [a, b]: [number, number]) => a + (b - a) * r()

/** Per-stream seeds: one stream per effect plus the scheduler, so changing one effect's cap
 *  cannot reshuffle another effect's durations. */
function stream(seed: number, i: number): () => number {
  return mulberry32((seed ^ ((0x9e3779b9 + Math.imul(i, 0x85ebca6b)) >>> 0)) >>> 0)
}

export function initWeather(seed: number): Weather {
  const rng = Array.from({ length: SCHED + 1 }, (_, i) => stream(seed, i))
  const lives = {} as Record<EffectName, FxLife>
  for (const e of EFFECTS) lives[e] = { phase: 'rest', t: 0, dur: 0, starts: 0, endedAt: -1e9 }
  return { lives, acc: 0, ticks: 0, nextArrival: draw(rng[SCHED], FIRST), handoffs: 0, solos: 0, rng }
}

/** Effects on screen: out of rest AND with a cap above 0 — an effect dragged to 0 mid-life shows
 *  nothing, so it must not hold a "Most at once" slot. */
function visible(w: Weather, cfg: WeatherCfg): number {
  let n = 0
  for (const e of EFFECTS) if (w.lives[e].phase !== 'rest' && cfg.caps[e] > 0) n++
  return n
}

function eligible(w: Weather, cfg: WeatherCfg, now: number): number[] {
  const out: number[] = []
  EFFECTS.forEach((e, i) => {
    const L = w.lives[e]
    if (L.phase === 'rest' && cfg.caps[e] > 0 && now - L.endedAt >= NO_REPEAT) out.push(i)
  })
  return out
}

function enter(w: Weather, i: number, phase: Phase, dur: number): void {
  const L = w.lives[EFFECTS[i]]
  L.phase = phase
  L.dur = dur
  if (phase === 'in') L.starts++
  w.log?.push([w.ticks, i, phase])
}

function pick(w: Weather, list: number[]): number {
  return list[Math.floor(w.rng[SCHED]() * list.length)]
}

function tick(w: Weather, cfg: WeatherCfg): void {
  // An effect starts at t = 0 and does not advance on the tick it starts, or its envelope would
  // open with a step of one tick (0.1 s / dur) between two frames.
  const fresh = new Set<number>()
  w.ticks++
  const now = w.ticks * TICK
  w.nextArrival -= TICK
  if (w.nextArrival <= 1e-9) {
    const e = eligible(w, cfg, now)
    if (visible(w, cfg) < cfg.most && e.length > 0) {
      const i = pick(w, e)
      w.lives[EFFECTS[i]].t = 0
      enter(w, i, 'in', draw(w.rng[i], IN_OUT))
      fresh.add(i)
      w.solos++
      w.nextArrival = draw(w.rng[SCHED], GAP)
    } else {
      w.nextArrival = draw(w.rng[SCHED], RETRY)
    }
  }
  EFFECTS.forEach((name, i) => {
    const L = w.lives[name]
    if (L.phase === 'rest' || fresh.has(i)) return
    L.t += TICK
    if (L.t < L.dur - 1e-9) return
    L.t = Math.max(0, L.t - L.dur)
    if (L.phase === 'in') enter(w, i, 'hold', draw(w.rng[i], HOLD))
    else if (L.phase === 'hold') {
      enter(w, i, 'out', draw(w.rng[i], IN_OUT))
      // Handoff: only while the visible count, the outgoing effect included, is within `most`,
      // so the crossfade shows at most one extra.
      if (w.rng[SCHED]() < HANDOFF_P) {
        const e = eligible(w, cfg, now)
        if (e.length > 0 && visible(w, cfg) <= cfg.most) {
          const j = pick(w, e)
          w.lives[EFFECTS[j]].t = 0
          enter(w, j, 'in', draw(w.rng[j], IN_OUT))
          fresh.add(j)
          w.handoffs++
        }
      }
    } else {
      L.phase = 'rest'
      L.t = 0
      L.dur = 0
      L.endedAt = now
      w.log?.push([w.ticks, i, 'rest'])
    }
  })
}

/** Advance by `s` seconds of piece time. Off and Fixed freeze the weather where it is. */
export function stepWeather(w: Weather, s: number, cfg: WeatherCfg): void {
  if (cfg.mode !== 'Weather' || !(s > 0)) return
  // Whole µs; the sub-µs remainder of a step is dropped (it cannot add up to a tick in a session).
  w.acc += Math.floor(s * cfg.pace * 1e6 + 1e-6)
  while (w.acc >= TICK_US) {
    w.acc -= TICK_US
    tick(w, cfg)
  }
}

const smooth = (x: number) => {
  const c = x < 0 ? 0 : x > 1 ? 1 : x
  return c * c * (3 - 2 * c)
}

/** Each effect's strength now: Off → 0, Fixed → its cap, Weather → cap · smoothstep(envelope),
 *  the envelope read between ticks (`t + acc`, both already weather time). */
export function strengths(w: Weather, cfg: WeatherCfg, out: Strengths): Strengths {
  const between = w.acc / 1e6
  for (const e of EFFECTS) {
    if (cfg.mode === 'Off') { out[e] = 0; continue }
    if (cfg.mode === 'Fixed') { out[e] = cfg.caps[e]; continue }
    const L = w.lives[e]
    const x = L.dur > 0 ? (L.t + between) / L.dur : 0
    const env = L.phase === 'in' ? smooth(x) : L.phase === 'hold' ? 1 : L.phase === 'out' ? smooth(1 - x) : 0
    out[e] = cfg.caps[e] * env
  }
  return out
}
