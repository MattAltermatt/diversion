import { describe, expect, it } from 'vitest'
import {
  EFFECTS, initWeather, stepWeather, strengths,
  type EffectName, type Strengths, type Weather, type WeatherCfg, type WeatherEvent,
} from './weather'

const caps = (over: Partial<Strengths> = {}): Strengths => ({
  tracers: 1, fringe: 1, sheen: 1, moire: 1, stream: 1, glow: 1, ...over,
})
const wcfg = (over: Partial<WeatherCfg> = {}): WeatherCfg => ({ mode: 'Weather', caps: caps(), pace: 1, most: 3, ...over })
const zero = (): Strengths => ({ tracers: 0, fringe: 0, sheen: 0, moire: 0, stream: 0, glow: 0 })
const visibleOf = (w: Weather) => EFFECTS.filter((e) => w.lives[e].phase !== 'rest').length
const outgoingHandoff = (w: Weather, prevHandoffs: number) => w.handoffs > prevHandoffs

/** Per-tick stats from a run stepped once per 0.1 s tick (the scheduler's own grain). */
function stats(seed: number, cfg: WeatherCfg, secs: number, from = 120) {
  const w = initWeather(seed)
  w.log = []
  let n = 0, nothing = 0, atMost = 0, overMost = 0, over2 = 0, zrun = 0, has20 = false
  const ticks = Math.round(secs * 10)
  let solos0 = 0, hand0 = 0
  for (let k = 1; k <= ticks; k++) {
    stepWeather(w, 0.1, cfg)
    if (k === from * 10) { solos0 = w.solos; hand0 = w.handoffs }
    if (k <= from * 10) continue
    n++
    const v = visibleOf(w)
    if (v === 0) { nothing++; zrun += 0.1 } else { if (zrun >= 20) has20 = true; zrun = 0 }
    if (v === cfg.most) atMost++
    if (v > cfg.most) overMost++
    if (v > cfg.most + 1) over2++
  }
  if (zrun >= 20) has20 = true
  const firstIn = w.log.find((e) => e[2] === 'in')
  return {
    nothing: nothing / n, atMost: atMost / n, overMost: overMost / n, over2,
    solosPerH: (w.solos - solos0) / ((secs - from) / 3600), handoffsPerH: (w.handoffs - hand0) / ((secs - from) / 3600),
    has20, firstInAt: firstIn ? firstIn[0] / 10 : Infinity,
  }
}

function events(seed: number, s: number, secs: number): WeatherEvent[] {
  const w = initWeather(seed)
  w.log = []
  const steps = Math.round(secs / s)
  const cfg = wcfg()
  for (let i = 0; i < steps; i++) stepWeather(w, s, cfg)
  return w.log
}

describe('rosette weather', () => {
  it('cap respected: visible ≤ most, one over only during a handoff crossfade, never most + 2', () => {
    const bad: string[] = []
    for (const most of [1, 2, 3]) {
      const cfg = wcfg({ most })
      for (let seed = 1; seed <= 50; seed++) {
        const w = initWeather(seed)
        let lastHandoffAt = -Infinity
        for (let k = 0; k < 72_000; k++) {
          const h = w.handoffs
          stepWeather(w, 0.1, cfg)
          if (outgoingHandoff(w, h)) lastHandoffAt = k
          const v = visibleOf(w)
          if (v > most + 1) bad.push(`most ${most} seed ${seed} tick ${k}: ${v} visible`)
          else if (v === most + 1) {
            // the extra exists only while some effect is in `out` and a handoff happened within
            // the longest out (20 s)
            const out = EFFECTS.some((e) => w.lives[e].phase === 'out')
            if (!out || k - lastHandoffAt > 200) bad.push(`most ${most} seed ${seed} tick ${k}: extra without a handoff`)
          }
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([])
  })

  it('a live drop of most starts nothing new until visible falls below it; the extras finish', () => {
    // find a moment with three visible
    const w = initWeather(11)
    const cfg = wcfg({ most: 3 })
    let k = 0
    while (visibleOf(w) < 3 && k < 200_000) { stepWeather(w, 0.1, cfg); k++ }
    expect(visibleOf(w)).toBe(3)
    const dropped = wcfg({ most: 1 })
    const starts0 = EFFECTS.reduce((n, e) => n + w.lives[e].starts, 0)
    let sawRunDown = false
    let bad = 0
    for (let i = 0; i < 6000; i++) {
      const before = visibleOf(w)
      const startsBefore = EFFECTS.reduce((n, e) => n + w.lives[e].starts, 0)
      stepWeather(w, 0.1, dropped)
      const startsAfter = EFFECTS.reduce((n, e) => n + w.lives[e].starts, 0)
      if (startsAfter > startsBefore && before > 1) bad++
      if (visibleOf(w) <= 1) sawRunDown = true
    }
    expect(bad).toBe(0)
    expect(sawRunDown).toBe(true)
    expect(EFFECTS.reduce((n, e) => n + w.lives[e].starts, 0)).toBeGreaterThanOrEqual(starts0)
  })

  it('anti-strobe: every per-step change is within cap · 1.5 · pace / 12 · s', () => {
    const s = 1 / 120
    let worst = 0
    let moved = 0
    for (const pace of [1, 3]) {
      const cfg = wcfg({ pace })
      const bound = (1.5 * pace) / 12 * s + 1e-6
      for (let seed = 1; seed <= 6; seed++) {
        const w = initWeather(seed)
        const prev = strengths(w, cfg, zero())
        const cur = zero()
        for (let i = 0; i < 120 * 900; i++) {
          stepWeather(w, s, cfg)
          strengths(w, cfg, cur)
          for (const e of EFFECTS) {
            const d = Math.abs(cur[e] - prev[e])
            if (d > 0) moved++
            if (d / bound > worst) worst = d / bound
            prev[e] = cur[e]
          }
        }
      }
    }
    expect(moved).toBeGreaterThan(1000) // non-vacuous: strengths actually changed
    expect(worst).toBeLessThanOrEqual(1)
    expect(worst).toBeGreaterThan(0.5) // the bound is near-tight: a 2 s ramp or a tick-sized step exceeds it
  }, 60_000)

  it('calm at defaults: 200 seeds × 2 h, measured from t > 120 s', () => {
    const cfg = wcfg()
    const S = 200
    let nothing = 0, atMost = 0, over2 = 0, overMost = 0, solos = 0, hand = 0, has20 = 0
    for (let seed = 1; seed <= S; seed++) {
      const r = stats(seed, cfg, 7200)
      nothing += r.nothing; atMost += r.atMost; over2 += r.over2; overMost += r.overMost
      solos += r.solosPerH; hand += r.handoffsPerH; has20 += r.has20 ? 1 : 0
    }
    const m = { nothing: nothing / S, atMost: atMost / S, overMost: overMost / S, solos: solos / S, hand: hand / S, has20: has20 / S }
    // design targets
    expect(m.nothing).toBeGreaterThanOrEqual(0.1)
    expect(m.nothing).toBeLessThanOrEqual(0.3)
    expect(m.atMost).toBeLessThanOrEqual(0.25)
    expect(over2).toBe(0)
    expect(m.hand).toBeGreaterThanOrEqual(3)
    expect(m.solos).toBeGreaterThanOrEqual(3)
    expect(m.has20).toBeGreaterThanOrEqual(0.9)
    // pinned means (measured from the built scheduler, ±20 %)
    expect(m.nothing).toBeGreaterThan(PIN.nothing * 0.8)
    expect(m.nothing).toBeLessThan(PIN.nothing * 1.2)
    expect(m.atMost).toBeGreaterThan(PIN.atMost * 0.8)
    expect(m.atMost).toBeLessThan(PIN.atMost * 1.2)
    expect(m.hand).toBeGreaterThan(PIN.hand * 0.8)
    expect(m.hand).toBeLessThan(PIN.hand * 1.2)
    expect(m.solos).toBeGreaterThan(PIN.solos * 0.8)
    expect(m.solos).toBeLessThan(PIN.solos * 1.2)
  }, 60_000)

  it('no-float opening: with tracers and stream at 0 the first effect still arrives before 60 s', () => {
    const cfg = wcfg({ caps: caps({ tracers: 0, stream: 0 }) })
    let early = 0
    for (let seed = 1; seed <= 100; seed++) if (stats(seed, cfg, 70, 0).firstInAt < 60) early++
    expect(early).toBeGreaterThanOrEqual(90)
  })

  it('a cap of 0 from the start means that effect never begins', () => {
    const cfg = wcfg({ caps: caps({ sheen: 0 }) })
    for (let seed = 1; seed <= 20; seed++) {
      const w = initWeather(seed)
      for (let k = 0; k < 36_000; k++) {
        stepWeather(w, 0.1, cfg)
        expect(w.lives.sheen.phase).toBe('rest')
      }
    }
  })

  it('cap edits follow the hand: mid-hold a cap of 0.2 is the strength on that step, phase unchanged', () => {
    const w = initWeather(3)
    const cfg = wcfg()
    let held: EffectName | undefined
    for (let k = 0; k < 100_000 && !held; k++) {
      stepWeather(w, 0.1, cfg)
      held = EFFECTS.find((e) => w.lives[e].phase === 'hold')
    }
    expect(held).toBeDefined()
    const edited = wcfg({ caps: caps({ [held!]: 0.2 }) })
    stepWeather(w, 1 / 60, edited)
    expect(w.lives[held!].phase).toBe('hold')
    expect(strengths(w, edited, zero())[held!]).toBeCloseTo(0.2, 12)
  })

  it('Fixed and Off freeze the weather; Weather resumes from identical lives', () => {
    const w = initWeather(5)
    for (let k = 0; k < 900; k++) stepWeather(w, 0.1, wcfg())
    const snap = JSON.stringify({ lives: w.lives, acc: w.acc, ticks: w.ticks, next: w.nextArrival })
    for (let k = 0; k < 900; k++) stepWeather(w, 0.1, wcfg({ mode: 'Fixed' }))
    for (let k = 0; k < 900; k++) stepWeather(w, 0.1, wcfg({ mode: 'Off' }))
    expect(JSON.stringify({ lives: w.lives, acc: w.acc, ticks: w.ticks, next: w.nextArrival })).toBe(snap)
    expect(strengths(w, wcfg({ mode: 'Fixed', caps: caps({ glow: 0.4 }) }), zero()).glow).toBe(0.4)
    expect(Object.values(strengths(w, wcfg({ mode: 'Off' }), zero())).every((v) => v === 0)).toBe(true)
  })

  it('frame-rate independence: the timeline does not depend on the step size', () => {
    for (let seed = 1; seed <= 50; seed++) {
      // exact in µs: identical, tick for tick
      expect(events(seed, 0.04, 3600)).toEqual(events(seed, 0.01, 3600))
      // 1/30 vs 1/120: the same sequence, ticks within ±1
      const a = events(seed, 1 / 30, 3600)
      const b = events(seed, 1 / 120, 3600)
      const n = Math.min(a.length, b.length)
      expect(Math.abs(a.length - b.length)).toBeLessThanOrEqual(1)
      for (let i = 0; i < n; i++) {
        expect([a[i][1], a[i][2]]).toEqual([b[i][1], b[i][2]])
        expect(Math.abs(a[i][0] - b[i][0])).toBeLessThanOrEqual(1)
      }
    }
  }, 60_000)

  it('golden: the first 8 starts at seed 7', () => {
    const w = initWeather(7)
    w.log = []
    const cfg = wcfg()
    const starts: [EffectName, 'solo' | 'handoff', number][] = []
    let solos = 0
    for (let k = 0; k < 72_000 && starts.length < 8; k++) {
      const n = w.log.length
      stepWeather(w, 0.1, cfg)
      for (const [t, i, ph] of w.log.slice(n)) {
        if (ph !== 'in') continue
        const kind = w.solos > solos ? 'solo' : 'handoff'
        starts.push([EFFECTS[i], kind, Math.round(t) / 10])
      }
      solos = w.solos
    }
    expect(starts).toEqual(GOLDEN)
  })
})

// Measured from the built scheduler (see the calm test); a mutation that moves any mean by more
// than 20 % fails.
const PIN = { nothing: 0.17, atMost: 0.056, hand: 23.5, solos: 23.8 }
const GOLDEN: [EffectName, 'solo' | 'handoff', number][] = [
  ['glow', 'solo', 25.6], ['fringe', 'handoff', 108.9], ['moire', 'handoff', 164.7], ['glow', 'solo', 196.5],
  ['tracers', 'solo', 298.5], ['fringe', 'handoff', 368.5], ['moire', 'solo', 396.5], ['glow', 'handoff', 416.3],
]

describe('weather: a zeroed cap', () => {
  it('an effect whose cap is dragged to 0 mid-life gives its "Most at once" slot back', () => {
    const cfg = wcfg({ most: 1 })
    const w = initWeather(7)
    let held: EffectName | undefined
    for (let k = 0; k < 6000 && !held; k++) {
      stepWeather(w, 0.1, cfg)
      held = EFFECTS.find((e) => w.lives[e].phase === 'hold')
    }
    // The cap goes to 0 mid-hold and the next arrival comes due at once: with most = 1 it can only
    // land if the zeroed (invisible) effect no longer holds the slot.
    const zeroed = wcfg({ most: 1, caps: caps({ [held!]: 0 }) })
    w.nextArrival = 0.05
    const solos = w.solos
    stepWeather(w, 0.1, zeroed)
    expect(w.lives[held!].phase).toBe('hold')
    expect(w.solos).toBe(solos + 1)
  })
})
