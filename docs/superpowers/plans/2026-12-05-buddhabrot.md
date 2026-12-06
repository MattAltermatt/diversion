# Buddhabrot Implementation Plan (#352)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or
> superpowers:executing-plans. Steps use `- [ ]` checkboxes.

> **Revision 3 (2026-12-05, as built) — Chrome verify and code panel round 1.** These
> supersede the body where they differ:
> - **Enums are capitalised** (`'Nebula'|'Ramp'`, `'Still'|'Drift'|'Turn'`): Segmented paints
>   the enum value as the button text (`schema.ts`).
> - **Draw order is image, then the fading snapshot over it** (and `newExposure`'s composite
>   the same). The new exposure is opaque, so the body's "snap, then image" was a hard cut to
>   black on every orbit edit — measured in Chrome before the fix.
> - **Round edge mask** (`MASK_INNER = 0.97` of the half-side → edge, to background), drawn in
>   every motion mode: at a low black point the haze reaches the square's edge, which shows
>   as a straight line (turned under Turn). 0.97 clears the spike tip (0.969).
> - **Ramp colour is `ramp(v)`**, the approved probe's formula; the body's
>   `bg + (ramp(v) − bg)·v` darkened midtones ~4× (Ember v = 0.5: #aa3214 → (87,27,13)).
>   v = 0 stays the background.
> - **Reduced motion opts out on ▶**: a dt > 0 tick with `reduceMotion` set starts a full
>   exposure (full n, develop, motion) cross-fading from the frozen frame.
> - **DPR** is `min(devicePixelRatio, 2)` (the host's backing-store cap), refreshed on resize;
>   a resize that grows n by > 1.25× starts a new exposure (else Cycle ∞ stays soft forever).
> - **Colour-only edits reuse the levels** (`relevel` flag); the image fill is a 32-bit fill +
>   `fillRect`; the scratch canvas reallocates only on a size change.
> - **Measured in Chrome**, Play at 1240×820 DPR 2 (n = 1024), `reveal` 0.5 — the worst case:
>   1801 frames in 15 s, interval p50 8.3 / p99 9.3 / max 9.4 ms, zero long-animation-frames.
>
> **Accepted risks (code panel):**
> - *Reduced-motion orbit drag* runs the 500k pre-sample per input event (~65–95 ms). Cheaper:
>   a smaller edit-time sample. Rejected: the reduced-motion frame is frozen, so the grainier
>   edit picture would be the one the viewer keeps; the path needs reduced motion AND a drag. (The ≲ 300 ms slow-phone figure is an estimate, not a measurement.)
> - *Look drag at n = 1024* re-tones the whole image per frame (~10–14 ms with levels). Cheaper:
>   a sliced edit tone. Rejected: ~8 frames of lag on every look edit is worse than a dip to
>   60 fps while a slider is held; colour-only edits now skip the levels.
> - *Bench `reveal 0.5` tone p99 sits near 8 ms* and can flake on a loaded machine. The bench is
>   opt-in (`BENCH=1`); the Chrome numbers above are the ship evidence.
> - *Nits deferred:* `MotionClock.advance` allocates its pose; `toneAll` builds a `Uint32Array`
>   view per slice; setup's placeholders allocate. (`teardown` now zeroes the three canvases;
>   `jobLook` was removed — a look edit cancels the running job, so it was dead state.)
> - *Resize from a small window* (> 1.25× n) and *▶ under reduced motion* start a new exposure
>   with the 12 s dissolve (owner, 2026-12-05); orbit edits keep the 1.5 s fade.

> **Revision 2 (2026-12-05) — plan panel rounds 1 and 2 folded in.** The body below is the
> truth, not a patch list; the spec was amended in the same commits. Notes and accepted risks
> are at the end.

**Goal:** a `kind:'2d'` diversion that develops the Buddhabrot / Nebulabrot as a paced
exposure — dim ghost, forming nebula, crisp figure — sways, and dissolves into a new exposure.

**Architecture:** a pure CPU sampler (periodicity-checked) stamps escape orbits into three
`Uint32Array` band histograms, paced in samples per ms of `dt`. A pure tone mapper computes
levels from a strided subsample and tones the whole image through per-band count LUTs, at
≤ 4 Hz of the piece's clock. Every frame blits the toned image (and a fading snapshot of the
previous exposure) through offscreen canvases with the motion transform.

**Spec:** `docs/superpowers/specs/2026-12-05-buddhabrot-design.md` (amended, Revision 1).
**Mock (confirmed):** `docs/mockups/2026-12-05-buddhabrot-probe.html`.
**Shape precedents:** `src/diversions/hopalong/index.ts` (Uint32 counts, `ImageData`,
offscreen `drawImage` blit honouring DPR), `src/diversions/seashell/` (schema canon, presets,
`pace.ts`), `src/diversions/physarum/index.ts` (reduced-motion pre-warm),
`src/diversions/ablation/render.test.ts` L29-50 (`globalAlpha` recording proxy),
`src/test-setup.ts` (`make2DContext`, `ImageData` polyfill).

## Global Constraints

- Slug **`buddhabrot`**, `kind: '2d'`. `meta.ts` + `index.ts`; `index.ts` spreads `...meta`.
- **`dt` is MILLISECONDS**, clamped at 50. Pacing `owed += dt · samplesPerMs`, clamped to
  3 frames' quota (a tone frame's planned skip carries over; only a binding cap is dropped). Motion and levels cadence run on the piece's own
  `clockMs` (sum of dt) — never `performance.now()`, never the framework's `t`.
- **No `Math.random`.** `mulberry32` from `src/framework/rng.ts`; exposure k seeds from
  `exposureSeed(seed, k)`.
- **Every sample completes inside the call that starts it**: histograms after K samples are
  independent of batching.
- Per-frame caps are in **work units** (`MAX_ITERS_PER_FRAME` iterations). A **tone frame
  does not sample** — sampler and tone never share a frame (they sum past the budget).
- Enum literal values are lowercase (`'nebula' | 'ramp'`, `'still' | 'drift' | 'turn'`);
  labels come from `options`. Task 0 fixes them in `ToneParams`; Task 2's Zod enums must match.
- `globalAlpha` is set explicitly before **every** `drawImage` (sticky state).
- Schema canon; sections Color / Tone / Exposure / Motion / Orbits / Advanced per the spec.
- `update()` runs on every intermediate drag value; only `seed` returns `false`.
- Gates at every commit: `npx vitest run src/diversions/buddhabrot`, then repo-wide
  `npx tsc -b --noEmit` and `npm run lint` once no other task is mid-flight (the lead runs them
  after Tasks 1 and 2 both land, and makes the commits if two agents would collide on
  `index.lock`); full `npm test` before each push. Path-scoped `git add`, never `-A`.
- **Count hook:** `.claude/hooks/diversion-count-guard.sh` runs after edits to `index.ts`,
  `docs/gallery.md` and README, comparing folders with gallery entries and README's
  `**N diversions**`. Expect one transient "count drift" message while the three are
  mid-edit; do not chase it. All of it — plus gallery.md's title and CLAUDE.md line 3's count
  — lands in one commit. (Other stale numbers in CLAUDE.md are not this change's.)

## Review Focus

1. **Frame budget** — Task 3's bench: p99 `frame()` < 8 ms at n=1024 for defaults,
   `longOrbit` 20000 and `reveal` 0.5, first tick excluded (cold JIT); `dt = 0` repaint and a
   look-drag tick reported.
2. **Probe fidelity** — the sampler is checked against an inline port of the probe's `batch()`
   (with the floor-binning fix) as an oracle, not against a self-pinned hash.
3. **Transitions** — no wipe, no flash, no snap: orbit drags, cycle restarts, motion switches.
4. **Hours of runtime** — Uint32 + stamp-counter halving; owed clamp.

## File Structure (`src/diversions/buddhabrot/`)

| File | Responsibility |
|---|---|
| `sampler.ts` | View constants, rejection, periodicity-checked `sampleBatch`, `setBands`, halving. Pure. |
| `tonemap.ts` | `ToneParams`/`Look`/`Levels` types, subsample quantiles, LUTs, `buildLook`, `toneAll`. Pure. |
| `pace.ts` | `resolutionFor`, `crispSamples`, `samplesPerMs`, `effectiveCycle`, `exposureSeed`, motion clock. Pure. |
| `schema.ts`, `presets.ts` | Config, presets. |
| `bench.test.ts` | Frame-budget bench, skipped unless `BENCH=1`. |
| `meta.ts`, `index.ts` | Identity; lifecycle. |

---

### Task 0: Sampler + shared contracts (lead, inline)

- [ ] `sampler.ts` — view `RE0=-2.05, RE1=1.15, IM0=-1.6, IM1=1.6`; box `Re∈[-2,1], Im∈[-1.5,1.5]`.
  `inMainBodies(cr, ci)`; `ORBIT_CAP = 20001` (schema max + 1) so `ox`/`oy` never resize;
  `createSampler(n, bands, seed)`; `setBands(s, bands)` (sorted descending, ≥ 2);
  `sampleBatch(s, count, iterCap)` — Brent periodicity check (ε 1e-13), stamps z₂…z_len with
  `Math.floor` binning and mirror `n−1−c`, `samples` counts every draw, returns drawn (≥ 1
  when `count ≥ 1`); `maxBin(s)` = exact max of band 0 (bands nest, so it is the global max);
  `halveIfDue(s, max)` halves every bin when `max ≥ 2³¹` (called at each levels tick, reusing
  the max); `clearBins(s)`.
- [ ] `tonemap.ts` — **types only** in this task: `ToneParams` (structural: `colorMode`,
  `longColor`, `midColor`, `shortColor`, `palette`, `background`, `gamma`, `blackPoint`,
  `brightness`, `develop`), `Look`, `Levels`, and the signatures Task 1 fills:
  `buildLook(p): Look`, `computeLevels(s, p, crisp): Levels`, `toneAll(out, s, levels, look)`.
  Stubs throw and take `_`-prefixed params so tsc and `oxlint --deny-warnings` pass at commit.
- **Produces:** `Sampler`, `createSampler`, `setBands`, `sampleBatch`, `maxBin`,
  `halveIfDue`, `clearBins`, `inMainBodies`, `ORBIT_CAP`, `ToneParams`, `Look`, `Levels` +
  signatures.
- [ ] Tests (`sampler.test.ts`):
  - **oracle**: an inline port of the probe's `batch()` (Uint32, floor binning, no
    periodicity check) and `sampleBatch` give byte-identical histograms for seed 7, n=64,
    bands [500,50,10], 5000 samples, **and** seed 11, n=64, bands [5000,500,50], 50 000
    samples (long orbits, where periodicity checking matters) — evidence for these seeds, not
    a proof (an escaping orbit could in principle pass within ε of a saved point);
  - `sum(h[0]) > 0` (non-vacuity), exact mirror symmetry, band nesting;
  - split independence: 1000 ≡ 400 + 600 ≡ capped calls repeated to 1000;
  - `iterCap = 1` still draws ≥ 1 sample;
  - rejection: (0,0), (−1,0), (0.24,0) true; (−1.3,0), (0.26,0), (0.5,0.5) false;
  - `setBands` to a longer orbit then sampling writes no stamp at bin 0 from `undefined`
    (histogram equals the oracle at the new bands);
  - `halveIfDue` with a bin forced to 2³¹ halves every bin (ratios kept within 1); below it,
    nothing changes.
- **Done:** `npx vitest run src/diversions/buddhabrot` — sampler tests pass; tsc + lint green;
  commit `buddhabrot: sampler and tone contracts`.

### Task 1: Tone map — `tonemap.ts` bodies (subagent; parallel with Task 2)

- [ ] `subsampleQuantiles(a, ps, stride=17)`: max + 512-bin log histogram over every 17th bin,
  zeros included; all-zero → `[0, …]`. (When 17 divides n the subsample is every 17th column —
  still unbiased for a quantile.)
- [ ] `computeLevels`: per band `black = q(blackPoint)`, `white = max(black+1, q(0.9995))`,
  then `white *= crisp / max(1, s.samples)` when `develop` and samples < crisp. Black untouched.
- [ ] Per-band `Float32Array` LUT of `v` over counts `0..min(ceil(white), 65535)`; counts
  past the table use the formula directly (hot bins only). Never allocate per tick: grow-only
  buffers.
- [ ] `buildLook`: parse colours with `framework/color.ts` `parseHex6`; Ramp LUT of 256 RGB
  from `palette` (local interpolation; no cross-diversion import).
- [ ] `toneAll(out, s, levels, look)`: Nebula `bg + (255−bg)·min(1, Σ colourₖ/255 · vₖ)`;
  Ramp `bg + (ramp(v) − bg)·v` on the long band; alpha 255.
- [ ] Tests (`tonemap.test.ts`): subsample quantiles within one log bin of an exact sort on
  seeded data with ≥ 50 % zeros, **and** subsample levels within 10 % of full-pass levels on a
  real developed histogram (sampler, n=256, 2M samples); all-zero band → black 0, white 1;
  develop scales white by exactly `crisp/samples` and leaves black; at `samples = 0` with
  develop on, levels are finite **and every LUT length ≤ 65 536**; Nebula v=0 → background
  `(5,5,7)`; long band only lit → pure long colour over bg; pure RGB at v=1 → white; Ramp v=0
  → background, v=1 → last stop; LUT tone equals a `Math.pow` reference within 1/255
  (including counts past the table).
- **Done:** `npx vitest run src/diversions/buddhabrot/tonemap.test.ts` passes; commit
  `buddhabrot: tone map` (path-scoped add).

### Task 2: Schema, presets, pacing — `schema.ts`, `presets.ts`, `pace.ts` (subagent; parallel with Task 1)

- [ ] Schema exactly per the spec's settings table (sections, ranges, steps, `showWhen`,
  `maxLabel`, help on `blackPoint`, `reveal`, `cycle`, `develop`, orbits). Zod `.min/.max`
  equal the meta bounds (`diversionMeta.test.ts`). The band colours live in a `ui:'group'`
  field named **`bandColors`** with `showWhen: { field: 'colorMode', equals: 'nebula' }`.
  Config (with `bandColors` flattened by a `toneParams(cfg)` helper) must be assignable to
  `ToneParams` (compile-time check in the test).
- [ ] Presets 'Palette': Nebula (= defaults) / Ember / Ice / Moonlight, identical key-sets
  (`colorMode`, `bandColors`, `palette`, `background`); every `palette` 2–8 stops.
- [ ] `pace.ts`: `resolutionFor(w,h,dpr)` clamp [256,1024]; `crispSamples(n)=6e7·n²/810000`;
  `samplesPerMs(cfg,n)`; `effectiveCycleMs(cfg)` (∞ at max, else ≥ reveal + 1 min);
  `exposureSeed(seed,k)`; `orderedBands(cfg)`; `MotionClock` with `advance(dt, motion)` →
  `{angle, scale}` that carries the current angle across motion switches: the offset is
  normalised to (−π, π] and eased out by smoothstep over 8 s.
- [ ] Tests: `schema.parse({})` equals the spec defaults; help present on the named fields;
  presets equal key-sets, Nebula matches defaults; `resolutionFor` clamps both ends;
  `crispSamples(900) = 6e7`; summing `samplesPerMs·dt` over `reveal` minutes of dt reaches
  `crispSamples` ±1; `effectiveCycleMs` at max is ∞ and never < reveal + 60 s; drift
  `angle(24 250 ms) ≈ 0.06`, `angle(97 000) ≈ 0`, `scale(32 750) ≈ 1.03`; turn
  `angle(1.2e6) ≈ 2π`; Turn→Still at the worst phase never moves more than 0.016 rad in one
  16 ms step and settles within 8 s;
  `orderedBands` on reversed input.
- **Done:** `npx vitest run src/diversions/buddhabrot/schema.test.ts src/diversions/buddhabrot/presets.test.ts src/diversions/buddhabrot/pace.test.ts`
  passes; commit `buddhabrot: schema, presets, pacing` (path-scoped add). The lead then runs
  repo-wide tsc + lint once both Task 1 and Task 2 have landed.

### Task 3: Measure before wiring — `bench.test.ts` (lead, inline; starts after Tasks 1 and 2)

- [ ] `bench.test.ts`, `it.skipIf(!process.env.BENCH)` with an explicit 180 s timeout: n=1024,
  3 simulated minutes of 16.67 ms frames — sampling frames run `sampleBatch` under the cap,
  tone frames (every 250 ms) run levels + `halveIfDue` + `toneAll` and **no sampling**; report
  mean / p99 / max per frame kind for defaults, `longOrbit` 20000, `reveal` 0.5; also one
  `toneAll` alone (the `dt = 0` repaint) and the first-tick cost.
- [ ] Pick `MAX_ITERS_PER_FRAME` so a sampling frame's p99 < 8 ms and `reveal` 0.5 is met at
  n=1024; reduced-motion pre-sample is a **fixed sample count** (~500k at n=256 — ~65 ms here,
  ≲ 300 ms on a slow phone), never a timed loop. Write the numbers into this plan.
- [ ] Note: a headless bench cannot see `putImageData`/`drawImage`; Task 5 takes a Chrome
  performance trace for those.
- **Done:** `BENCH=1 npx vitest run src/diversions/buddhabrot/bench.test.ts` prints the table,
  p99 < 8 ms for both frame kinds in all three cases; commit `buddhabrot: frame-budget bench`.
- **Measured (2026-12-05, M-series, vitest, n=1024, 3 simulated min):**

  | Case | sampling frames mean / p99 | tone-slice frames mean / p99 | reveal |
  |---|---|---|---|
  | defaults | 1.03 / 1.61 ms | 2.30 / 4.65 ms | 3 min |
  | `longOrbit` 20000 | 1.39 / 2.14 ms | 2.66 / 5.10 ms | 3 min |
  | `reveal` 0.5 | 3.30 / 4.91 ms | 4.65 / 7.96 ms | **60 s** (cap binds) |

  Whole-image `toneAll` (a paused look edit): ~9.5 ms. **Design change found here:** one tone
  pass is ~7 ms per million pixels even after the fixes below — the 9-way colour mix itself —
  so "a tone frame does not sample" could not meet 8 ms at n=1024. The tone now runs as a
  **job**: halving + levels on its first frame, then `TONE_PIXELS_PER_FRAME` = 131 072 pixels a
  frame into the off-screen image, `putImageData` when complete (8 frames at n=1024, one at a
  tile's n). Sampling continues every frame under `MAX_ITERS_PER_FRAME` = 500 000. Fixes on the
  way: one 32-bit store per pixel; LUTs sized to the real max count (passed in from `maxBin`)
  with clamped lookups — a formula fallback inside the loop cost ~4.5 ms even untaken — and an
  exact fix-up pass only for counts past the 65 536 cap. `reveal` 0.5 at n=1024 stretches to
  60 s on this machine; its help already says it is a target.

### Task 4: Wiring — gallery/README counts first, then `meta.ts`, `index.ts` (lead, inline)

- [ ] `docs/gallery.md` entry (registry order) + title 146, README `**146 diversions**`,
  CLAUDE.md line 3's count, `meta.ts`, `index.ts` — one commit.
- [ ] State: sampler, `n`, `image`/`snap` offscreen canvases + `ImageData`, `look`, `levels`,
  `owed`, `clockMs`, `ageMs`, `exposure k`, `snapAlpha`, `snapFadeMs`, `nextToneMs`,
  `dirty`, CSS `w`/`h`, `motion` clock, `reduceMotion`.
- [ ] `setup`: background; derive n (`window.devicePixelRatio`); sampler with
  `exposureSeed(seed,0)`; under reduced motion n=256, pre-sample the Task 3 fixed count,
  develop off, motion Still, tone once.
- [ ] `frame(state, ctx, _t, dt)` *(as built, after Task 3's bench)*: if `dt > 0` → clocks,
  `owed` (clamp), snapshot fade, motion; exposure end → `newExposure('dissolve')`. If `dirty` (a
  look edit, playing or paused) → tone the **whole** image now and put it (~9.5 ms at n=1024,
  only while editing). Else, with `dt > 0`: start a tone job every `TONE_INTERVAL_MS` once
  `samples > 0` (halving + levels from `maxBin`), tone `TONE_PIXELS_PER_FRAME` pixels into the
  `ImageData`, `putImageData` only when the job completes; then sample under the cap. Always:
  fill bg, draw `snap` at `snapAlpha`, draw `image`, both with the motion transform,
  `globalAlpha` set before each and reset to 1.
- [ ] `newExposure(kind)`: snapshot **what is on screen** into `snap` — if `snapAlpha > 0`,
  composite (`snap` at `snapAlpha`, then `image`) into a scratch canvas first, so a second drag
  tick keeps the old picture; else `image` alone. `snapAlpha = 1` (0 under reduced motion,
  where no frame will ever fade it), fade over 12 s (cycle) / 1.5 s (edit); fill `image` with
  bg; `k++`; re-derive n (realloc if changed); reseed; `clearBins`; `samples = 0`; `ageMs = 0`.
- [ ] `update`: `seed` → false. Orbits → `setBands` + `newExposure('edit')`. Look/tone →
  `buildLook`, `dirty`. Others swap `cfg`. Under reduced motion an orbit edit re-runs the
  bounded pre-sample.
- [ ] `resize`: record CSS `w`/`h` only.
- [ ] `teardown`: none. Source header credits the technique (wording after Task 6's check).
- [ ] Tests (`index.test.ts`): smoke draws within 5 frames; **absolute dt**: frames summing
  1000 ms at n=256 (cap not binding; tone frames' skipped quota carried) give `samples` within
  ±1 of `1000·samplesPerMs`; dyadic-dt split pacing equal; `update` false only for seed; an
  orbit change calls no setup, sets `snapAlpha` 1, and the next frame's image pixels equal
  background; **two orbit changes in a row: the second snapshot still holds the original
  picture** (pixel check on `snap`); cycle end does the same; under reduced motion an orbit
  change leaves `snapAlpha` 0; `expect(ctx.globalAlpha).toBe(1)` after a frame **during a
  snapshot fade**, plus the ablation-style proxy (a set before every draw); `dt = 0` with
  nothing dirty does not re-tone and does not sample; resize keeps `samples`.
- **Done:** full `npm test`, `npx tsc -b --noEmit`, `npm run lint` green; commit
  `buddhabrot: wiring + gallery entry`.

### Task 5: Chrome (lead, inline)

- [ ] `verify-diversion`: `http://localhost:5180/d/buddhabrot/play?seed=7` at 10 s / 60 s /
  3 min beside the probe captures; config screen (every control, help, presets, URL, orbit drag
  cross-fade, motion switch); gallery tile at 60 s; fullscreen keeps the exposure; Turn with
  `blackPoint` 0.3 (square edge must not show); console clean; Chrome performance trace for
  the blit; click-test every new control.
- **Done:** every item above checked, console clean, captures at 10 s / 60 s / 3 min saved
  under `docs/mockups/` and read side by side with the probe's; commit
  `buddhabrot: Chrome captures`.

### Task 6: Docs, credit, tracker (lead, inline)

- [ ] Verify the Buddhabrot attribution from a primary source; write README credit and the
  `index.ts` header (or say it is unverified).
- [ ] Shipped capture + `docs/mockups/README.md` row (seed, size, fps, minute mark).
- [ ] Batch for the handoff (GitHub writes need the owner's yes): follow-ups — zooming tour,
  Anti-Buddhabrot (`future-diversion`); close #352 at ship with evidence; CLAUDE.md line-3
  future-diversion tally.
- **Done:** README credit and header written (or marked unverified), mockups row committed,
  `npm test` + tsc + lint green; commit `buddhabrot: docs and credit`; hand off.

---

## Revision notes (Revision 1)

Panel round 1: Reviewer A (design vs code), Reviewer B (plan vs design), naysayer (executor;
ported the probe and measured). What changed and why:

- **Tone pipeline rebuilt** (all three): quantile pass measured at 27 ms per call over 3M bins
  and never scheduled; per-pixel `pow` 18.9 ms. Now stride-17 subsample levels (~1.5 ms) +
  count LUT (~4.5 ms), whole image at ≤ 4 Hz, `putImageData` only then. Row chunking dropped.
- **Transitions** (all three): "develops over itself" was a top-to-bottom wipe per drag tick,
  and a cycle restart flashed the old image. Now a snapshot canvas cross-fades out while the
  cleared image develops.
- **Orbit buffers** (all three): live band raise wrote out of bounds silently. Now sized at the
  schema max once; `setBands` tested.
- **Edge binning** (naysayer): the probe's `|0` double-stamps row/col 0 — 935 asymmetric pairs
  at n=1024. Floor + `n−1−c` mirror; the oracle carries the fix.
- **Halving** (A, naysayer): per-frame 3M-bin scan cost 3.1 ms; now a stamp counter.
- **Periodicity checking** (naysayer): 94 % of iterations were trapped orbits; identical escape
  set at 2.5–15× less work, which is what makes `longOrbit` 20000 and `reveal` 0.5 honest.
- **Slider ranges, sections, presets key-sets, `owed` clamp, reveal/cycle clamp, motion-switch
  easing, reproducible exposures, Ramp over background, develop NaN guard, quantile semantics,
  derived n per exposure, reduced-motion n=256** (A, B, naysayer): all in the spec now.
- **Task order** (B, naysayer): Task 0 now fixes the shared `ToneParams` contract so Tasks 1/2
  can run in parallel; the bench moved **before** wiring (it was the task that would have
  invalidated Task 3's constants halfway).
- **Tests** (B): oracle instead of a self-pinned golden; absolute-dt test through `frame()`;
  non-vacuity, rejection-edge, cap-progress, motion-value and in-fade `globalAlpha` tests.

### Accepted risks

1. **Main-thread sampler.** *Objection:* long orbits are bursty and could blow a frame.
   *Cheaper alternative:* Workers. *Rejected because:* measured 2.19 ms mean / 3.03 p99 at
   defaults; the iteration cap bounds the worst case; Workers add a chunk class and per-tile
   lifetimes for nothing the viewer sees.
2. **Pace is a target on slow devices.** *Objection:* a phone may not reach `reveal`.
   *Alternative:* adaptive resolution. *Rejected because:* the cap + `owed` clamp degrade to a
   slower reveal, never a stall or burst; the help text says "target"; adaptive n would change
   the picture mid-exposure.
3. **Quantile semantics differ from the probe in the first ~0.3 s.** *Objection:* the probe
   is the reference. *Alternative:* copy the probe's "return the max when the quantile lands in
   the zero bins". *Rejected because:* both count zeros; they differ only while fewer than
   (1 − blackPoint) of bins are non-zero — measured ~0.3 s at defaults (54 % non-zero at
   0.5 s, 99.9 % at 10 s) — and under develop white is ×200+ then, so the frame is background
   either way. No capture can tell them apart, so there is nothing to verify.
4. **Reduced-motion frozen frame is a partial exposure.** *Objection:* it is grainier than the
   crisp figure. *Alternative:* a longer synchronous pre-sample. *Rejected because:* the
   Seashell 389 ms freeze lesson; n=256 + periodicity checking reads clearly at ~500k samples
   (naysayer render, ~10 % of crisp), a fixed count costing ~65 ms here and ≲ 300 ms on a slow
   phone.

## Revision notes (Revision 2)

Panel round 2 (all three members; the naysayer re-measured on its port):

- **Sampler and tone never share a frame** (B, naysayer): sampler p99 ~3 ms + tone ~6.5 ms
  summed past 8 ms, and one cap could not serve both — at `reveal` 0.5 it would have stretched
  the reveal 4×. Tone frames skip sampling; the `owed` clamp (3 frames) carries the skip.
- **LUT bounded** (A, naysayer): at `samples = 0` develop made white ×7.8e7 — a 78M-entry LUT,
  measured 672 ms and 233 MB, at every cycle end and every paused drag tick. LUT capped at
  65 536 with direct formula above; never tone while `samples === 0`; test asserts the cap.
- **Halving on the real max** (B): the stamp counter passed 2³¹ in 5–11 min at defaults —
  every exposure would have been halved. Now the exact max of band 0 at each levels tick.
- **Second drag tick** (A, B): the snapshot copied a near-blank image. Now it snapshots the
  composite on screen; tested with two updates in a row. Reduced motion: snapshot alpha 0.
- **Motion-switch bound** (B): a linear 5 s ease from π moved 0.01005 rad/step; now
  normalised offset, smoothstep over 8 s, bound 0.016.
- **Accepted risk 3 rationale corrected** (naysayer): the probe counts zeros too; the
  divergence is ~0.3 s and invisible.
- **Smaller:** reduced-motion pre-sample is a fixed count (~500k); oracle adds a long-band
  case; subsample levels checked against a full pass on a real histogram; enum literals fixed
  in Task 0; stub hygiene; `bandColors` group named; presets 2–8 stops; Ramp test matches its
  formula; bench timeout + p99 target; count-hook note corrected; done lines for Tasks 5–6.
