// Growth bench (plan Task 0). Skipped unless BENCH=1:
//   BENCH=1 npx vitest run src/diversions/frost/growth.bench.test.ts
// Runs whole grow phases and reports segment count, cover over time, when growth ends and why,
// and sim cost per tick. The numbers are recorded in the plan's execution log.
import { describe, expect, it } from 'vitest'
import { coverage, createGrowth, tick, TICK, type GrowthParams } from './growth'

const node = (globalThis as unknown as {
  process: { env: Record<string, string | undefined>; stderr: { write(s: string): void } }
}).process

const BASE: GrowthParams = { shape: 'Plumes', speed: 1, branch: 1, cap: 0.8, aniso: 0.5, specks: 5 }

function grow(label: string, w: number, h: number, p: GrowthParams, seeds: number[]) {
  for (const seed of seeds) {
    const g = createGrowth(w, h, seed, 1, p)
    const marks: string[] = []
    let closedAt = -1
    const t0 = performance.now()
    while (!g.done) {
      tick(g, p)
      if (closedAt < 0 && g.closing) closedAt = g.elapsed
      if (g.ticks % (60 * 60) === 0) marks.push(`${g.elapsed.toFixed(0)}s:${coverage(g).toFixed(2)}`)
    }
    const ms = performance.now() - t0
    node.stderr.write(
      `${label} seed ${seed}: done ${g.elapsed.toFixed(0)}s (closed ${closedAt.toFixed(0)}s) ` +
      `cover ${coverage(g).toFixed(3)} segs ${g.segN} / cap ${g.segCap} ` +
      `${(ms / g.ticks).toFixed(3)} ms/tick | ${marks.join(' ')}\n`,
    )
  }
}

describe.skipIf(!node.env.BENCH)('frost growth bench', () => {
  it('runs', () => {
    const s = [7, 8, 9]
    grow('1728 Plumes', 1728, 1080, BASE, s)
    grow('1728 Needles', 1728, 1080, { ...BASE, shape: 'Needles' }, s)
    grow('1728 Plumes speed .25', 1728, 1080, { ...BASE, speed: 0.25 }, [7])
    grow('tile Plumes', 300, 190, BASE, s)
    grow('tile Needles', 300, 190, { ...BASE, shape: 'Needles' }, s)
    grow('tile Plumes speed .25', 300, 190, { ...BASE, speed: 0.25 }, [7])
    grow('1728 densest', 1728, 1080, { shape: 'Needles', speed: 4, branch: 2, cap: 0.95, aniso: 0.5, specks: 12 }, [7])
    expect(TICK).toBeGreaterThan(0)
  }, 600_000)
})
