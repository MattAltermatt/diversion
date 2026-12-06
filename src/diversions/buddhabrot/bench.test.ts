// Frame-budget bench (plan Task 3). Skipped unless BENCH=1:
//   BENCH=1 npx vitest run src/diversions/buddhabrot/bench.test.ts
// Simulates the frame loop's work at n=1024 with 16.67 ms frames. Every 250 ms of clock a tone
// job starts (halving + levels on its first frame) and tones TONE_PIXELS_PER_FRAME pixels per
// frame into the off-screen image; every frame also samples under the iteration cap. Reports
// mean / p99 / max for frames with and without tone work.
import { describe, expect, it } from 'vitest'
import { createSampler, sampleBatch, maxBin, halveIfDue } from './sampler'
import { buildLook, computeLevels, toneAll, type Levels } from './tonemap'
import { buddhabrotSchema, toneParams } from './schema'
import { crispSamples, samplesPerMs, MAX_ITERS_PER_FRAME, OWED_FRAMES, TONE_INTERVAL_MS, TONE_PIXELS_PER_FRAME } from './pace'

const FRAME = 1000 / 60
// src/ is typed for the browser; reach Node's process without @types/node.
const node = (globalThis as unknown as {
  process: { env: Record<string, string | undefined>; stderr: { write(s: string): void } }
}).process

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b)
  const mean = s.reduce((a, b) => a + b, 0) / Math.max(1, s.length)
  return { n: s.length, mean, p99: s[Math.floor(s.length * 0.99)] ?? 0, max: s[s.length - 1] ?? 0 }
}

function run(label: string, patch: Record<string, number>, seconds: number) {
  const cfg = buddhabrotSchema.parse(patch)
  const n = 1024
  const tp = toneParams(cfg)
  const s = createSampler(n, [cfg.longOrbit, cfg.midOrbit, cfg.shortOrbit], 7)
  const look = buildLook(tp)
  const out = new Uint8ClampedArray(4 * n * n)
  const crisp = crispSamples(n)
  const spm = samplesPerMs(cfg, n)
  let levels: Levels | undefined
  let owed = 0
  let clock = 0
  let nextTone = TONE_INTERVAL_MS
  let crispAt = -1
  let job = -1
  const sampling: number[] = []
  const tone: number[] = []
  const frames = Math.round((seconds * 1000) / FRAME)
  for (let f = 0; f < frames; f++) {
    clock += FRAME
    owed = Math.min(owed + FRAME * spm, OWED_FRAMES * FRAME * spm)
    const t0 = performance.now()
    let toned = false
    if (job < 0 && clock >= nextTone && s.samples > 0) {
      nextTone = clock + TONE_INTERVAL_MS
      const mx = maxBin(s)
      halveIfDue(s, mx)
      levels = computeLevels(s, tp, crisp, levels, mx)
      job = 0
    }
    if (job >= 0 && levels) {
      const end = Math.min(n * n, job + TONE_PIXELS_PER_FRAME)
      toneAll(out, s, levels, look, job, end)
      job = end >= n * n ? -1 : end
      toned = true
    }
    const want = Math.floor(owed)
    if (want > 0) owed -= sampleBatch(s, want, MAX_ITERS_PER_FRAME)
    if (f > 0) (toned ? tone : sampling).push(performance.now() - t0)
    if (crispAt < 0 && s.samples >= crisp) crispAt = clock / 1000
  }
  const a = stats(sampling), b = stats(tone)
  const f2 = (x: number) => x.toFixed(2)
  node.stderr.write(
    `BENCH ${label.padEnd(14)} sampling mean ${f2(a.mean)} p99 ${f2(a.p99)} max ${f2(a.max)} | ` +
    `tone mean ${f2(b.mean)} p99 ${f2(b.p99)} max ${f2(b.max)} (${b.n}) | ` +
    `reveal ${cfg.reveal * 60}s target, crisp at ${crispAt < 0 ? 'never' : crispAt.toFixed(1) + 's'}\n`)
  return { a, b, crispAt, reveal: cfg.reveal * 60 }
}

describe.skipIf(!node.env.BENCH)('buddhabrot frame budget', () => {
  it('stays under 8 ms p99 per frame kind at n=1024', () => {
    const secs = Number(node.env.BENCH_SECONDS ?? 180)
    const cases = [
      run('defaults', {}, secs),
      run('longOrbit 20k', { longOrbit: 20000 }, secs),
      run('reveal 0.5', { reveal: 0.5 }, Math.max(secs, 90)),
    ]
    // One toneAll alone: the dt = 0 static repaint.
    const cfg = buddhabrotSchema.parse({})
    const s = createSampler(1024, [5000, 500, 50], 3)
    sampleBatch(s, 300_000, Infinity)
    const lv = computeLevels(s, toneParams(cfg), crispSamples(1024), undefined, maxBin(s))
    const out = new Uint8ClampedArray(4 * 1024 * 1024)
    const look = buildLook(toneParams(cfg))
    const alone: number[] = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      toneAll(out, s, lv, look)
      alone.push(performance.now() - t0)
    }
    node.stderr.write(`BENCH toneAll alone (whole image, dt = 0 repaint) ${alone.map((x) => x.toFixed(1)).join(' / ')} ms\n`)
    for (const c of cases) {
      expect(c.a.p99).toBeLessThan(8)
      expect(c.b.p99).toBeLessThan(8)
    }
  }, 600_000)
})
