import { describe, it, expect } from 'vitest'
import {
  resolutionFor, crispSamples, samplesPerMs, effectiveCycleMs, exposureSeed, orderedBands,
  MotionClock, normaliseAngle, SWITCH_EASE_MS, TURN_PERIOD_MS,
} from './pace'
import type { Motion } from './schema'

describe('resolutionFor', () => {
  it('is the short side in device px', () => {
    expect(resolutionFor(1200, 700, 1)).toBe(700)
    expect(resolutionFor(400, 300, 2)).toBe(600)
  })
  it('clamps both ends, and returns an integer', () => {
    expect(resolutionFor(200, 100, 1)).toBe(256)
    expect(resolutionFor(3840, 2160, 2)).toBe(1024)
    expect(Number.isInteger(resolutionFor(333.3, 501, 1.5))).toBe(true)
    expect(resolutionFor(0, 0, 1)).toBe(256)
  })
})

describe('sampling pace', () => {
  it('crispSamples(900) = 6e7 and scales with n²', () => {
    expect(crispSamples(900)).toBe(6e7)
    expect(crispSamples(450)).toBe(1.5e7)
  })

  it('summing samplesPerMs·dt over reveal minutes reaches crispSamples ±1', () => {
    for (const reveal of [0.5, 3, 20]) {
      for (const n of [256, 1024]) {
        const rate = samplesPerMs({ reveal }, n)
        let sum = 0
        const steps = (reveal * 60000) / 16
        for (let i = 0; i < steps; i++) sum += rate * 16
        expect(Math.abs(sum - crispSamples(n)), `reveal ${reveal} n ${n}`).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('effectiveCycleMs', () => {
  it('is Infinity at the slider max', () => {
    expect(effectiveCycleMs({ cycle: 60, reveal: 3 })).toBe(Infinity)
  })
  it('is the cycle when it is long enough', () => {
    expect(effectiveCycleMs({ cycle: 10, reveal: 3 })).toBe(600000)
  })
  it('is never shorter than reveal + 1 min below max', () => {
    for (let cycle = 2; cycle < 60; cycle++) {
      for (let reveal = 0.5; reveal <= 20; reveal += 0.5) {
        const ms = effectiveCycleMs({ cycle, reveal })
        expect(ms).toBeGreaterThanOrEqual((reveal + 1) * 60000)
        expect(ms).toBeGreaterThanOrEqual(cycle * 60000)
        expect(Number.isFinite(ms)).toBe(true)
      }
    }
    expect(effectiveCycleMs({ cycle: 2, reveal: 20 })).toBe(21 * 60000)
  })
})

describe('exposureSeed', () => {
  it('is deterministic, unsigned 32-bit, and differs across k and seeds', () => {
    expect(exposureSeed(1, 0)).toBe(exposureSeed(1, 0))
    const seen = new Set<number>()
    for (let seed = -3; seed < 30; seed++) {
      for (let k = 0; k < 30; k++) {
        const s = exposureSeed(seed, k)
        expect(Number.isInteger(s) && s >= 0 && s < 2 ** 32).toBe(true)
        seen.add(s)
      }
    }
    expect(seen.size).toBe(33 * 30)
  })

  it('is well mixed: neighbouring k flip about half the bits, and the top bit is reachable', () => {
    let bits = 0, pairs = 0, high = 0
    for (let seed = 0; seed < 50; seed++) {
      for (let k = 0; k < 50; k++) {
        const a = exposureSeed(seed, k), b = exposureSeed(seed, k + 1)
        let x = (a ^ b) >>> 0
        while (x) { bits += x & 1; x >>>= 1 }
        pairs++
        if (a >= 2 ** 31) high++
      }
    }
    expect(bits / pairs).toBeGreaterThan(14)
    expect(bits / pairs).toBeLessThan(18)
    expect(high / pairs).toBeGreaterThan(0.4)
    expect(high / pairs).toBeLessThan(0.6)
  })
})

describe('orderedBands', () => {
  it('sorts the three orbit lengths descending, including reversed input', () => {
    expect(orderedBands({ longOrbit: 5000, midOrbit: 500, shortOrbit: 50 })).toEqual([5000, 500, 50])
    expect(orderedBands({ longOrbit: 50, midOrbit: 500, shortOrbit: 5000 })).toEqual([5000, 500, 50])
    expect(orderedBands({ longOrbit: 500, midOrbit: 5000, shortOrbit: 50 })).toEqual([5000, 500, 50])
  })
})

/** Advance a fresh clock to `ms` in 50 ms steps (the framework's dt clamp). */
function poseAt(ms: number, motion: Motion) {
  const c = new MotionClock()
  let pose = c.advance(0, motion)
  for (let t = 0; t < ms; t += 50) pose = c.advance(Math.min(50, ms - t), motion)
  return pose
}

describe('MotionClock', () => {
  it('drift sways ±0.06 rad over 97 s and breathes ±3 % over 131 s', () => {
    expect(poseAt(24250, 'Drift').angle).toBeCloseTo(0.06, 9)
    expect(poseAt(97000, 'Drift').angle).toBeCloseTo(0, 9)
    expect(poseAt(32750, 'Drift').scale).toBeCloseTo(1.03, 9)
    expect(poseAt(131000, 'Drift').scale).toBeCloseTo(1, 9)
  })

  it('turn makes one revolution per 20 minutes, unscaled', () => {
    expect(TURN_PERIOD_MS).toBe(1.2e6)
    const p = poseAt(1.2e6, 'Turn')
    expect(p.angle).toBeCloseTo(2 * Math.PI, 6)
    expect(p.scale).toBe(1)
  })

  it('still is 0 / 1', () => {
    expect(poseAt(40000, 'Still')).toEqual({ angle: 0, scale: 1 })
  })

  it('time is the clock’s own sum of dt', () => {
    const c = new MotionClock()
    c.advance(16, 'Still'); c.advance(0, 'Still'); c.advance(34, 'Drift')
    expect(c.t).toBe(50)
  })

  it('normaliseAngle wraps to (−π, π]', () => {
    expect(normaliseAngle(Math.PI)).toBeCloseTo(Math.PI, 12)
    expect(normaliseAngle(-Math.PI)).toBeCloseTo(Math.PI, 12)
    expect(normaliseAngle(1.5 * Math.PI)).toBeCloseTo(-0.5 * Math.PI, 12)
    expect(normaliseAngle(7)).toBeCloseTo(7 - 2 * Math.PI, 12)
  })

  /** Run turn to phase `atMs`, switch to `to`, and record the per-step angular motion
   *  (mod 2π — a rotation by 2π is no rotation). */
  function switchRun(atMs: number, to: Motion, from: Motion = 'Turn') {
    const c = new MotionClock()
    c.advance(0, from)
    let t = 0
    let prev = c.advance(0, from).angle
    while (t < atMs) { const dt = Math.min(16, atMs - t); prev = c.advance(dt, from).angle; t += dt }
    const before = prev
    const steps: number[] = []
    const scales: number[] = []
    for (let i = 0; i < Math.ceil((SWITCH_EASE_MS + 2000) / 16); i++) {
      const p = c.advance(16, to)
      steps.push(Math.abs(normaliseAngle(p.angle - prev)))
      scales.push(p.scale)
      prev = p.angle
    }
    return { before, steps, scales, final: prev, clock: c }
  }

  it('Turn→Still never moves more than 0.016 rad per 16 ms step, at any phase, and settles in 8 s', () => {
    for (let phase = 0; phase < 1; phase += 1 / 64) {
      const { steps, final } = switchRun(phase * TURN_PERIOD_MS, 'Still')
      expect(Math.max(...steps), `phase ${phase}`).toBeLessThanOrEqual(0.016)
      // Settled: after the ease the angle is exactly the new mode's.
      expect(final, `phase ${phase}`).toBe(0)
      const settleStep = Math.ceil(SWITCH_EASE_MS / 16)
      for (const s of steps.slice(settleStep)) expect(s).toBe(0)
    }
  })

  it('the switch itself does not jerk: the first step after it is near-still (smoothstep, not linear)', () => {
    // Worst phase: turn at π, the largest offset the normalisation allows.
    const { steps } = switchRun(TURN_PERIOD_MS / 2, 'Still')
    expect(steps[0]).toBeLessThan(1e-3)
    // And the ease is really moving the angle by the middle of it.
    expect(steps[Math.round(SWITCH_EASE_MS / 32)]).toBeGreaterThan(0.005)
  })

  it('Still→Turn and Drift→Turn mid-session carry the visible angle across', () => {
    for (const from of ['Still', 'Drift'] as Motion[]) {
      const { before, steps } = switchRun(300000 + 12345, 'Turn', from)
      expect(Math.max(...steps), from).toBeLessThanOrEqual(0.016)
      expect(Math.abs(normaliseAngle(before)), from).toBeLessThanOrEqual(0.061)
    }
  })

  it('Drift→Still eases the scale too, never snapping it', () => {
    const { scales } = switchRun(32750, 'Still', 'Drift')
    expect(scales[0]).toBeGreaterThan(1.029)
    for (let i = 1; i < scales.length; i++) expect(Math.abs(scales[i] - scales[i - 1])).toBeLessThan(1e-4)
    expect(scales[scales.length - 1]).toBe(1)
  })
})
