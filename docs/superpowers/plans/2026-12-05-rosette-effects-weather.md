# Rosette Effects Weather Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or
> superpowers:executing-plans. Steps use `- [ ]` checkboxes.

> **Revision 4 (2026-12-06) — built; moiré moved to the GPU; code panel round 1 folded in.**
> - **Moiré is an index mask, not 2D pattern fills.** The worst-case gate (`layers=16`, 32 copies,
>   width 1.6, DPR 2) failed with 2D patterns: 223 dropped frames in 10 s against 0 on `main`. The
>   owner picked the GPU route. `drawMoireMask` paints `rgb(slot·16, j·8, 0)` per copy in paint
>   order (other layers and outlines cut it with `destination-out`), uploaded unpremultiplied to a
>   NEAREST texture; the composite rebuilds each copy's angle from a 16-slot uniform table and draws
>   both stripe sets analytically. Re-measured: **0 dropped** over two 10 s runs, p99 frame 9.3 ms
>   (`main` 10.3 ms).
> - **Round 1 fixes:** idle effect buffers are freed at strength 0 (`drop()`), the mask shrinks to
>   1×1 when moiré is off; a cap at 0 no longer holds a "Most at once" slot (`visible()` counts only
>   caps > 0); glow weights are `x*x`, never `pow` of a possibly-negative base; mask codes are by
>   paint order (copy numbers mis-decoded 42 px at the wrap seam); a paused repaint skips the
>   feedback passes; `disposeFx` deletes nothing after a context loss (17 `INVALID_OPERATION`s).
> - **Accepted risks** (each with its reason):
>   - *An older moiré layer's stripes are replaced inside a newer, still-fading moiré layer's
>     footprint.* Cheaper alternative: a second mask, or dithering the new code by alpha. Rejected
>     after looking (round 2, the naysayer rejected the first reasoning): the newest layer is always
>     the innermost and sits over the opaque layer painted before it, so older stripes vanish only
>     where they show through gaps. Settle, seed 7, a fresh Petal at alpha 0.31 (r 56) over the
>     opaque Petal layer: no visible stripe loss. A fading layer is at most ~0.4 R wide in Settle
>     and ~0.06 of its life in Bloom.
> - **Round 2 (naysayer must-fix):** tracers now run on a paused repaint — `max(trail, flower)` is
>   not the identity when a paused edit hands in a new flower; only the stream skips. The shader's
>   half selection is pinned by a test (the swap mutant died), and a resize shrinks a live mask.
>   - *Slot k over slot k+2 can mis-decode a 1 px edge.* Outlines (default on) cut exactly there.
>   - *Stripes live only in the composite,* so tracers/glow/stream carry none. Moving them earlier
>     would re-stripe the feedback each frame and smear the beat.
>   - *Context restore resets the weather to t = 0.* Restore is rare; the weather re-arrives in
>     20–45 s.
>   - *iOS real-device performance and the unpremultiplied upload path* are verified only in the
>     Simulator.

> **Revision 3 (2026-12-05) — plan panel round 3 folded in. The panel is closed at three
> rounds.** The weather rules passed every calm target in the naysayer's re-simulation:
> - nothing on 17.2 % of the time;
> - visible = most 5.6 % of the time, never most + 2;
> - about 23.5 handoffs and 23.8 solos per hour.
>
> What changed:
> - **The Task 0 gate's primary measure is now dropped frames against `main`, and it is
>   mandatory.** The measurement was a DevTools trace over 10 s, in the same session and window.
>   - The naysayer measured that `frame()` JS and the timer query together see about 0.5 of 1.4 ms
>     on a synthetic frame. Canvas raster runs in the GPU process and neither sees it, and raster is
>     the cost design C adds.
>   - `frame()` p99 and the timer query are kept, but only as diagnostics.
>   - Both `main` and the branch run with `?fxspike=1` during the trace.
> - **The pixel diff's edge mask comes from `main`'s own screenshot:** pixels whose 3×3
>   neighbourhood spans more than 24/255. Reading the flower canvas back could have dropped it to
>   software rendering. The diff runs last, in a fresh tab.
> - **WebKit feature probe before any GL code (Task 0 Step 0b).** Desktop Safari and the iOS
>   Simulator run WebKit's WebGL2. The probe checks `EXT_color_buffer_float`, an RGBA16F FBO's
>   completeness, `texImage2D` from an `OffscreenCanvas`, and 2D `colorType: 'float16'`. A missing
>   float FBO means iOS gets the four-effect fallback by default; that goes to the owner before
>   Task 0 continues. The Safari risk is narrowed to real-device performance only.
> - **Frame-rate independence test.**
>   - The weather keeps `acc` as an integer count of microseconds, and the sub-microsecond
>     remainder of a real `dt` is dropped.
>   - The test compares runs at `s = 0.04` and `s = 0.01` (exact in µs), which must match exactly.
>   - It also compares `s = 1/30` against `s = 1/120`: the `(effect, phase)` sequences must match
>     exactly, and the tick indices may differ by ±1.
> - **Pace is applied once.** `acc` is already in weather time (`s·pace` was consumed), so the
>   envelope is read at `t + acc`.
> - **The handoff guard is stated:** a handoff is allowed only if visible, counting the outgoing
>   effect, is ≤ `most`. `cap respected` now tests the visible bound plus a live drop of `most`.
> - **Task 0's structural edits:**
>   - The three tests that expect `false` flip.
>   - `layers` outside Bloom is applied in place too.
>   - A reduced-motion edit rebuilds the static layout.
>   - Task 0 asserts `state.fx` only; Task 4 asserts the weather.
> - **Moiré reaches Task 3's Chrome check.** Task 3's `index.ts` edit passes `st.moire` and the
>   swing.
> - **Smaller items:**
>   - Task 3's Step 4 runs `index.test.ts`.
>   - The spike lives in `gl.ts` (`spikeFx`) and is deleted in Task 3. The DEV `frame()` bench
>     stays.
> - **New accepted risk:**
>   - *An in-place seed edit keeps the old seed's weather*, so a link to the new seed starts a
>     different weather from what the editor saw.
>   - Cheaper alternative: re-init the weather on a seed edit.
>   - Rejected: that snaps every active effect to 0 on a seed click, which is the anti-goal
>     Revision 2 removed. The weather is ambient, not part of the snapshot.
>
> **Revision 2 (2026-12-05) — plan panel round 2 folded in (structural: a third round follows).**
> - **The weather uses one global arrival timer, not six rest timers.** The naysayer simulated the
>   Revision 1 rules over 200 seeds × 2 h. Nothing was on 0.6 % of the time against a 10–30 %
>   target, and the cap was hit 47.8 % of the time against ≤ 25 %. With six independent timers,
>   nothing-on is about (rest/(rest+life))^6, so no rule tweak could reach the target. One arrival
>   stream instead makes nothing-on a direct function of one knob. The default gap is U(90, 210) s,
>   measured by the naysayer's `w4.mjs`: 17.7 % nothing on, 1.6 % at the cap, 0.8 % above three.
>   Gap values are owner tuning and go on the handoff's Open list.
> - **Most at once counts what is visible** (any phase but `rest`). Only a handoff's own crossfade
>   may exceed it, and by exactly one, for the length of the outgoing `out`.
> - **Strength is continuous:** the envelope is evaluated at `t + acc`. The tick-quantized
>   timeline drives only scheduling, so there is no 10 Hz staircase. The tests add a per-step
>   bound and compare timelines by tick index.
> - **The Task 0 gate measures frame cost against `main`, not absolute rAF intervals.** The
>   naysayer measured a rAF p99 of 10.3 ms on `main` **and on `about:blank`**, so the old gate
>   could only fail. The spike also carries a dummy full-res float ping-pong and a full-res post
>   draw, so the worst-case fill cost is bounded before design C is committed.
> - **A failed gate stops and goes to the owner.** Design A's fringe was never mocked and would
>   not be the approved look, so it is no longer pre-written as a silent fallback.
> - **Structural edits are applied in place in `update()`.** The world is rebuilt; the GL
>   resources and the weather are kept; `update` returns true. This deletes Revision 1's accepted
>   risk 2, whose premise was false: Rosette chooses the teardown path itself. On a seed or shape
>   click every active effect would have snapped to 0, which is exactly the anti-goal.
> - **Smaller items:**
>   - Task 3 gets a minimal Fixed→caps mapping and the DEV hook in `index.ts`, so its Chrome
>     check is reachable.
>   - `Strengths` moves to `weather.ts` in the same edit that creates it (`gl.ts` re-exports the
>     type).
>   - Tasks 1 and 2 run the joint tsc/lint gates before either commits.
>   - dpr-2 tests stub `window.devicePixelRatio`.
>   - The schema defaults get their own `schema.test.ts`.
>   - The fixture records `addColorStop` arguments too.
>   - `OffscreenCanvas` is preferred, and the flower canvas is never read back.
>   - Y orientation: the flip happens only where `flowerTex` is sampled; FBO textures stay in GL
>     orientation.
>   - The GL mock's `checkFramebufferStatus` defaults to complete.
>   - Teardown zeroes the offscreen canvas.
>
> **Revision 1 (2026-12-05) — plan panel round 1 folded in.** The body below is the truth, not a
> patch list; the spec carries a matching Revision 1. What changed:
> - **A GL foundation spike is Task 0, gated on measurement.** The naysayer measured design C's
>   fixed cost (offscreen 2D draw + `texImage2D` + composite) at 6.0–6.5 ms per frame at
>   2480×1640 device px. That is about 75 % of the 8.33 ms budget, and it would have surfaced
>   only at the old Task 5. Task 0 builds kind `'webgl'` with a passthrough composite, then
>   measures it against `main` before anything is built on it. If it fails the gate, the plan
>   switches to design A (stay `'2d'`; see Task 0's fallback).
> - **The flower canvas is transparent; the ground is drawn in the composite.** An opaque
>   flower hid everything drawn behind it, injected the ground into the stream and lifted the
>   whole ground under glow. Upload is premultiplied (the canvas is premultiplied already), and
>   the sheen mask is the texture's alpha.
> - **Moiré stripes are drawn in screen scale.** `drawLayer` fills under `scale(r, r)`, so a 1×4
>   tile became stripes about 4r px wide. The stripe fills run under `save; scale(1/r, 1/r)`.
> - **The weather is rebuilt for the owner's "calm".** The naysayer simulated the first scheduler:
>   at Most-at-once 3 it sat at the cap 51.7 % of the time with nothing on 1.4 %, and 35 of 200
>   seeds never showed a 20 s empty stretch in 2 h. The fixes:
>   - `out` releases its slot, so a handoff is a true crossfade.
>   - A blocked start re-rests instead of waiting to pounce.
>   - The first starts are staggered.
>   - Rate targets are asserted over 200 seeds, not one lucky seed.
> - **Frame-rate independence comes from a fixed 0.1 s weather tick** with the remainder
>   carried, plus one RNG stream per effect. The shared stream reordered draws on 56 of 200
>   seeds between 30 and 120 fps. Per-effect streams also mean a seventh effect will not
>   re-roll every seed.
> - **A cap is a pure multiplier.** Strength follows the hand, and a cap held at 0 leaves the
>   weather only at that effect's next `rest`. A drag that grazes 0 no longer ends the effect's
>   life. Off and Fixed freeze the weather clock.
> - **Without float targets, tracers and stream have their caps zeroed in the weather config,**
>   so they never take a slot. Glow is RGBA8 and survives.
> - **A feedback buffer is cleared when its pass resumes** after being skipped, so a stale wake
>   of an old flower never returns.
> - **Fringe and sheen are a final post pass** over a full-res RGBA8 composite target, used only
>   when either is above 0. Fringing the finished picture in the composite would cost about 12
>   fetches per pixel.
> - **Units:** `dpr = min(devicePixelRatio || 1, 2)` (the host's own formula), and
>   `cssSize = device / dpr` is stored in state and used by **every** `rmaxOf`/`buildWorld` call,
>   including `update` and `resize`.
> - **Tests:**
>   - The existing `index.test.ts` suite is migrated explicitly.
>   - Parity is checked as the layer fill/stroke argument log (prelude stripped) at dpr 2, plus a
>     Chrome pixel diff against `main`.
>   - GL tests wrap calls to record arguments.
>   - The test mocks gain `createPattern` and the constants and calls `gl.ts` needs.
>   - Shaders are compiled in Chrome at the end of Task 3, since the mock reports
>     `COMPILE_STATUS` true for anything.
> - **Performance gate:** the rAF-interval p99 and a DevTools trace at the pinned size, with a
>   stop rule. The fps pill is not evidence.
>
> **Accepted risks:**
> - *Rosette now takes a gallery GPU slot (`MAX_LIVE_GPU = 6`) while its tile mostly shows a plain
>   flower.* Cheaper alternative: stay `'2d'` (design A). Rejected unless Task 0 fails its gate:
>   design A loses tracers and stream wherever float16 2D canvases are missing, and has no
>   channel-split fringe (the owner-approved look is the GL split). A normal screen shows 2–4 GPU tiles, so the cap
>   rarely engages (gpuBudget.ts header).
> - *Real-device iOS performance (per-frame `texImage2D` cost) is unverified here* (Revision 3
>   narrowed this; the feature support is probed in Task 0 Step 0b). Cheaper alternative: none
>   without the device. The float fallback keeps four effects, and Task 5 records it as unverified.
> - *Switching Off ↔ Weather ↔ Fixed changes every strength at once.* That is the viewer's own
>   hand on a segmented control, like any setting. The anti-goal "nothing snaps" covers the
>   weather's own transitions.

**Status (2026-12-06):** Tasks 0–5 done (GPU moiré per Revision 4); code panel closed after round 2; owner look pending.
- **WebKit probe** (iOS Simulator, Safari): WebGL2 yes; `EXT_color_buffer_float` yes; RGBA16F FBO
  complete; `texImage2D(OffscreenCanvas)` yes; `OES_texture_float_linear` no (not needed: RGBA16F
  filters in core); `EXT_disjoint_timer_query_webgl2` no; 2D `colorType: 'float16'` no (only
  design A needed it).
- **Gate (a)**, dropped frames over 10 s, 2480×1640 at 120 Hz, both builds in dev mode:
  - default form: `main` 0, branch with `?fxspike=1` 0;
  - worst-case form: `main` 0, branch 0 (re-sampled). First loads after a code change dropped
    39–94 frames once and were warm-up; every re-sample dropped 0.
- **Gate (b)**, diagnostics at the worst-case form, `frame()` JS p50/p99: `main` 0.7/0.9 ms,
  branch with the spike 1.3/1.6 ms.
- **Gate (c)**, reduced-motion seed 7 against `main`: mean |Δ| 0.001/255; edge max 13/255 (edge
  pixels are 3.7 % of the frame); everywhere else max 0.
- **Changed while measuring:** the flower texture is allocated once and then updated with
  `texSubImage2D`, and re-allocated on resize.

**Goal:** six slow effects (tracers, fringe, sheen, moiré, stream, glow) on Rosette, faded in and
out in combinations by a seeded "weather", each configurable.

**Architecture:** Rosette becomes `kind: 'webgl'` (gated by Task 0). Layers are painted by
`drawLayer` into a **transparent** offscreen 2D canvas (moiré is drawn there), which is uploaded
premultiplied each frame. Tracers, stream and glow are GL passes. A composite pass draws the
ground and combines them by screen. An optional post pass adds fringe and sheen. A pure
`weather.ts` turns the integrated clock into six strengths in [0, 1].

**Tech Stack:** TypeScript, WebGL2 (RGBA16F ping-pong via `EXT_color_buffer_float`), Canvas 2D
offscreen, Zod 4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-rosette-effects-weather-design.md` (Revision 1)
**Mock:** `docs/mockups/2026-12-05-rosette-liquid-light.html`. This is the formula reference
(`composite()`, `stepTrail()`, `flowerFx()`, `glPost()`, the moiré block). The mock is **not** the
architecture.
**Precedents:** `labyrinth/gl.ts` (`link`/`makeTex`/`fboFor`/`disposeGL`, float check),
`plasma/index.ts` (webgl lifecycle, phase wrap), `kolam/render.ts` (`offscreen()` + `ctx2d` cast),
`caustics/gl.test.ts:62` (overriding `getExtension` to null), `src/test-setup.ts`.

## Global Constraints

- **Pinned size:** **2480×1640 device px** (1240×820 CSS at DPR 2). Every performance number in
  this plan is at that size.
- `dt` is **ms**. The piece's step is `s = dt/1000 · tempo`. The weather and the feedback buffers
  advance by `s`. Never `t`, never `performance.now()`.
- **Weather RNG:** one `mulberry32` per effect, seeded `(seed ^ salt_e) >>> 0`, where
  `salt_e = 0x9e3779b9 + e·0x85ebca6b` (e = effect index), plus one scheduler stream at index 6.
  The weather never touches `world.rng`. **The `layers.test.ts` goldens must not change.**
- Light reaches the visible image by **screen** only. Feedback targets are RGBA16F; glow and the
  composite target are RGBA8.
- No per-frame allocation in `frame()`. `strengths()` writes into a caller-owned object, and the
  `renderFx` uniforms object is state-owned. Moiré uses no `DOMMatrix`.
- `globalAlpha` is set explicitly on every 2D path and restored to 1.
- Field names, labels and defaults follow the spec's **Options** table (Revision 1 labels use
  American spelling: *Color fringe*). The Effects section sits between Timing and Color in schema
  key order.
- Gates per task: the task's named vitest command green, `npx tsc -b --noEmit` clean,
  `npm run lint` clean, and full `npm test` before each push. Path-scoped `git add`, never `-A`.

## Review Focus

1. **Paused Config preview while editing an effect slider** (`dt = 0`). In **Fixed** mode the new
   cap shows at once, and the weather clock does not advance. (Task 4 test.)
2. **Resize mid-weather.** Strengths are unchanged, feedback buffers are cleared, RMAX is
   computed from CSS size, and nothing throws. (Task 4 test.)
3. **Context loss and restore.** `setup` reruns, the weather restarts from nothing-on, and
   teardown frees what setup made. (Task 4 test + Task 5 Chrome.)
4. **No `EXT_color_buffer_float`**, or an incomplete RGBA16F FBO. Tracers and stream are never
   scheduled and the other four run. (Task 3 + Task 4 tests.)
5. **A light background.** Tracers and glow must still read, since the flower is transparent.
   (Task 5 Chrome at `background=#e8e4dc`.)

## File Structure (`src/diversions/rosette/`)

| File | Change |
|---|---|
| `gl.ts` (+ test) | **New.** `FxGL`, `initFx`, `resizeFx`, `renderFx`, `disposeFx`, shaders. |
| `weather.ts` (+ test) | **New.** Pure scheduler. |
| `draw.ts` (+ test) | `drawLayer(..., moire = 0, swing = 0)`. |
| `schema.ts` | The Effects section. |
| `index.ts`, `meta.ts`, `index.test.ts` | `kind: 'webgl'`; offscreen flower; weather wiring; suite migration. |
| `src/test-setup.ts` | `createPattern` on the 2D mock; `RGBA16F`, `checkFramebufferStatus`, `FRAMEBUFFER_COMPLETE`, `UNPACK_PREMULTIPLY_ALPHA_WEBGL`, TEXTURE5–7 on the GL mock. |

---

### Task 0: GL foundation + measurement gate (lead, inline)

**Files:** Create `gl.ts` (passthrough only), `gl.test.ts`; modify `meta.ts`, `index.ts`,
`index.test.ts`, `src/test-setup.ts`.

**Interfaces — Produces:**
```ts
export interface FxGL { float: boolean; w: number; h: number /* + programs, textures, FBOs, locs */ }
export interface FxUniforms { s: number; phase: number; bg: [number, number, number] } // state-owned
export function initFx(gl: WebGL2RenderingContext, w: number, h: number): FxGL
export function resizeFx(gl: WebGL2RenderingContext, fx: FxGL, w: number, h: number): void
export function renderFx(gl: WebGL2RenderingContext, fx: FxGL, flower: TexImageSource,
  st: Strengths, u: FxUniforms): void
export function disposeFx(gl: WebGL2RenderingContext, fx: FxGL): void
```
`Strengths` is defined in `gl.ts` for now (`Record<'tracers'|'fringe'|'sheen'|'moire'|'stream'|'glow', number>`).
Task 1 moves it to `weather.ts`, and `gl.ts` re-imports it from there.
State: `{ cfg, cssSize, dpr, world, look, m, reduce, gl, fx, flower, fctx, st, u, clock }`.

- [ ] **Step 0: Capture the parity fixture on the unchanged tree.** Write
  `src/diversions/rosette/__fixtures__/frame-calls.json` with a test-only script (an
  argument-recording `Proxy` over `make2DContext()`, `getTransform` returning `a: 2`). It records
  every call **and its arguments, including `addColorStop`**, between the background fill and
  the end of `frame()`, three frames at seed 7, with `dt` 16, 16, 16,
  1240×820 CSS. Commit `Rosette: pre-webgl draw-call fixture`.
- [ ] **Step 0b: WebKit feature probe** (`docs/mockups/2026-12-05-rosette-webkit-probe.html`,
  served by the dev server). Open it in desktop Safari and in the iOS Simulator, and read the
  printed table: `EXT_color_buffer_float`, an RGBA16F FBO's status, `texImage2D` from an
  `OffscreenCanvas`, and 2D `colorType: 'float16'`. Record the table in the status line. If the
  float FBO is missing in WebKit, tell the owner that iOS gets the four-effect fallback, then
  continue.
- [ ] **Step 1: Tests.**
  - Migrate `index.test.ts`: `mount()` uses `makeGLContext()`. Assertions read `state.fctx.calls`,
    and the centre-snap and globalAlpha tests proxy `state.fctx`. A seam `__setFctx(state, ctx)`
    is exported for tests only.
  - **Parity:** with every strength 0, the offscreen call log (after stripping the per-frame
    `setTransform(dpr…)` + `clearRect` prelude) equals the fixture **minus its background fill**.
    `lineWidth` equals `1/r` (1 CSS px under the dpr transform).
  - **Units:** `update` and `resize` with a device-px size at dpr 2 give
    `RMAX = cfg.size · min(cssW, cssH)/2`.
  - `gl.test.ts`: a recording wrapper captures `bindFramebuffer`/`texImage2D`/`pixelStorei` args.
    `renderFx` at all-0 sets `UNPACK_PREMULTIPLY_ALPHA_WEBGL` to true, uploads once, and draws
    once to the default framebuffer. `disposeFx` deletes every created handle.
  - Tests at dpr 2 stub `Object.defineProperty(window, 'devicePixelRatio', { value: 2,
    configurable: true })` and restore it in `afterEach`. They feed the fixture's exact `dt`
    values and its 1240×820 CSS (2480×1640 device) size.
  - **Structural edits in place:** `update` with a new `seed`, `shapes`, `minCopies`, `maxCopies`,
    `motion` or `layers` returns `true`, keeps `state.fx`, and rebuilds the world (Bloom pre-aged,
    Settle shown whole from Hold as today, Breathe whole). Under reduced motion it rebuilds the
    static layout. The three existing tests that expect `false` flip: `index.test.ts:59`, `:99`,
    `:135`. This test does not reference the weather; Task 4 asserts it.
- [ ] **Step 2:** `npx vitest run src/diversions/rosette` → the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `meta.kind = 'webgl'`.
  - Offscreen via kolam's `offscreen()` + `ctx2d` cast, at device px. Prefer `OffscreenCanvas`, and
    never read the flower canvas back: a read-back `HTMLCanvasElement` measured 89–106 ms per
    frame.
  - Each frame: `fctx.setTransform(1,0,0,1,0,0)`, `clearRect(full)`, `setTransform(dpr,…)`, then
    the layers (**no background fill**).
  - The centre snap uses `dpr` directly.
  - `renderFx` composite: buffer-less fullscreen triangle (`gl_VertexID`), `vec3 bg` +
    premultiplied flower (`bg·(1−a) + c`), the y flip in the vertex shader, NEAREST 1:1.
  - `phase` is the clock wrapped at 2π·1000 (plasma precedent).
  - **Spike load (DEV query `?fxspike=1` only):** `spikeFx(gl, fx)` in `gl.ts`, called from
    `index.ts`, does one full-res RGBA16F ping-pong draw plus one full-res post draw per frame, so
    Step 5 measures the worst-case fill cost. Task 3 deletes both. The DEV `frame()` bench stays,
    because Task 5 reuses it.
  - The flip happens only where `flowerTex` is sampled; FBO textures stay in GL orientation.
  - Teardown zeroes the offscreen canvas's width and height.
- [ ] **Step 4:** → PASS; full `npm test` → PASS (diversionSmoke now runs rosette under the GL mock).
- [ ] **Step 5: Chrome gate** (same session, same window, 2480×1640 device; branch vs `main`'s live
  build):
  - (a) **Primary, mandatory: dropped frames.** A DevTools performance trace over 10 s of
    `main`, then of the branch with `?fxspike=1`. Branch dropped frames ≤ `main`'s + 2. Re-sample
    a single outlier once.
  - (b) **Diagnostics, recorded but not gating:** the DEV bench's `frame()` p50 and p99 (`main`
    measured 0.20 / 0.30 ms), and the `EXT_disjoint_timer_query_webgl2` median around `renderFx`.
  - (c) **Pixel diff**, run last in a fresh tab: a paused reduced-motion frame at seed 7 against
    `main`. Mean |Δ| ≤ 2/255. Max ≤ 24/255 is allowed only on edge pixels, meaning those whose 3×3
    neighbourhood in **`main`'s screenshot** spans more than 24/255. Elsewhere max ≤ 4/255. The
    flower canvas is never read back.
  - Record every number in the plan's status line.
  - **If (a) or (c) fails:** stop and report the numbers to the owner. Discard the uncommitted
    Task 0 code. Design A has no approved fringe, so the next shape is the owner's call.
- [ ] **Step 6: Commit** `Rosette: webgl foundation (passthrough composite)`; push.

### Task 1: The weather (lead, inline — parallel with Task 2's subagent)

**Files:** Create `weather.ts`, `weather.test.ts`. In the same edit that creates `weather.ts`, `gl.ts`
switches to `export type { Strengths } from './weather'`. Before either Task 1 or Task 2 commits,
the lead runs the joint gate: `npx tsc -b --noEmit`, `npm run lint`, `npx vitest run src/diversions/rosette src/framework`.

**Interfaces — Produces:**
```ts
export const EFFECTS = ['tracers', 'fringe', 'sheen', 'moire', 'stream', 'glow'] as const
export type EffectName = (typeof EFFECTS)[number]
export type Strengths = Record<EffectName, number>
export type EffectsMode = 'Off' | 'Weather' | 'Fixed'
export type Phase = 'rest' | 'in' | 'hold' | 'out'
export interface WeatherCfg { mode: EffectsMode; caps: Strengths; pace: number; most: number }
export interface FxLife { phase: Phase; t: number; dur: number; starts: number }
export interface Weather { lives: Record<EffectName, FxLife>; acc: number; ticks: number; nextArrival: number; handoffs: number; solos: number }
export function initWeather(seed: number): Weather
export function stepWeather(w: Weather, s: number, cfg: WeatherCfg): void
export function strengths(w: Weather, cfg: WeatherCfg, out: Strengths): Strengths
```
**Rules** (durations in s, unscaled; the weather clock advances `s · pace`, consumed in fixed
**0.1 s ticks**; the remainder is carried in `acc` as an **integer count of µs**, and the
sub-µs remainder of a real step is dropped; within a tick, effects are processed in
index order; each effect's durations come from its own stream, and arrivals and picks come from
the scheduler stream):
- `in`/`out` U(12, 20); `hold` U(30, 90).
- **Visible = any phase but `rest`.**
- **Eligible** = `rest`, cap > 0, and at least 60 s since this effect's last `out` ended (no
  immediate repeat).
- **Arrivals:** one global timer. The first is at U(20, 45). Each later gap is **U(90, 210)**.
  - When an arrival fires: if visible < `most` and some effect is eligible, the scheduler stream
    picks one uniformly and it enters `in` (a solo). Otherwise the next arrival is drawn at
    U(20, 60).
- **Handoff:** on entering `out`, the scheduler stream draws `u < 0.5`. It is allowed only if
  visible, counting the outgoing effect, is ≤ `most`. If both hold, it starts one eligible effect
  (picked uniformly) at once. Visible can then be `most + 1` for the length of that `out`, and
  never more.
- **A live drop of `most`** below the visible count starts nothing new; the extras finish their
  lives.
- `strengths`:
  - Off → all 0.
  - Fixed → `caps`.
  - Weather → `cap · smoothstep(env)`, where env is evaluated at the effect's `t + acc` (`acc` is already weather time)
    (continuous between ticks): 0→1 over `in`, 1 in `hold`, 1→0 over `out`.
  - Off and Fixed do not advance the clock.
- A cap of 0 never cuts a running fade; strength is `cap · env`. The effect only becomes
  ineligible.

- [ ] **Step 1: Tests** (`weather.test.ts`; `run(seed, cfg, seconds, s)` records per step
  `{ strengths, phases }` plus the counters):
  - `cap respected`: at `most` = 1, 2, 3 over 2 h × 50 seeds, visible ≤ `most` at every step.
    The exception is `most + 1` while a handoff's outgoing effect is in `out`. Never `most + 2`.
  - `live most drop`: dropping `most` from 3 to 1 while three are visible starts nothing new
    until visible < 1. The three finish their lives.
  - `anti-strobe`: at pace 1 and 3, every **per-step** |Δstrength| at `s = 1/120` is
    ≤ `cap·1.5·pace/12·s + 1e-6`. Mutants to kill: a linear 2 s ramp, and `env` read from the
    tick-quantized `t` (the 10 Hz staircase).
  - `calm at defaults` (200 seeds × 2 h, pace 1, most 3; **statistics taken from t > 120 s**):
    the **means** are measured from the built scheduler and pinned with a 20 % margin. Design
    targets the implementation must land inside, or stop and report:
    - nothing-on fraction 10–30 %;
    - visible = `most` fraction ≤ 25 %;
    - visible > `most` only during a handoff crossfade, and never `most + 2`;
    - ≥ 3 handoffs per hour;
    - ≥ 3 solo starts per hour;
    - ≥ 90 % of seeds show a ≥ 20 s nothing-on stretch after t = 120 s.
  - `no-float opening`: with tracer and stream caps 0, the first `in` still begins before 60 s
    in ≥ 90 % of seeds (the first pick is among eligible effects only).
  - `cap 0`: a sheen cap of 0 from the start means sheen's phase is never `in`.
  - `cap edits follow the hand`: mid-`hold`, cap 0.2 → strength = 0.2 on that step, and the phase
    is unchanged.
  - `fixed/off freeze`: after a Fixed or Off stretch, Weather resumes with identical `lives`.
  - `frame-rate independence`, 50 seeds × 1 h:
    - The `(tick index, effect, phase entered)` lists at `s = 0.04` and `s = 0.01` are
      identical.
    - At `s = 1/30` vs `1/120`, the `(effect, phase)` sequences are identical and the tick
      indices agree within ±1.
  - `golden`: the first 8 starts at seed 7 as `(effect, kind: solo|handoff, time to 0.1 s)`.
- [ ] **Step 2:** `npx vitest run src/diversions/rosette/weather.test.ts` → FAIL.
- [ ] **Step 3: Implement** `weather.ts`.
- [ ] **Step 4:** → PASS. **Mutation-check** each test: let a handoff exceed `most + 1`, drop
  the 60 s no-repeat, use a shared RNG, use a linear ease, read `env` from the quantized `t`. Each must
  kill a test. If a design target cannot be met by the rules above, **stop and report the
  measured numbers**: the durations are tuning, and the owner decides them.
- [ ] **Step 5: Commit** `Rosette: effects weather scheduler`.

### Task 2: Schema + moiré in `drawLayer` (subagent, parallel with Task 1)

**Files:** `schema.ts`, `schema.test.ts` (new), `draw.ts`, `draw.test.ts`, `src/test-setup.ts`
(`createPattern` on `make2DContext`, returning a recorded stub object). The draw.test recording
proxy must return that stub for `createPattern`, not `undefined`.

**Interfaces — Consumes:** nothing new; the effect names are spelled as in Task 1. **Produces:**
`drawLayer(ctx, L, cx, cy, look, W, H, moire = 0, swing = 0)`, plus the config fields `effects`,
`tracers`, `fringe`, `sheen`, `moire`, `stream`, `glow`, `weatherPace`, `mostAtOnce`.

- [ ] **Step 1: Tests.**
  - `draw.test.ts` (argument-recording proxy):
    - With `moire = 0.5`, a `serial % 3 === 1` layer, after each copy's ink fill, issues
      `save`, `scale(1/r, 1/r)`, a pattern fill at `globalAlpha = 0.55·0.5·layerAlpha`,
      `rotate(swing)`, a second pattern fill, then `restore` **before** the outline stroke.
    - `serial % 3 !== 1` layers and `moire = 0` issue none.
    - The pattern is created once per context (two frames → one `createPattern`).
    - The existing symmetry test stays green.
  - `schema.test.ts`: `rosetteSchema.parse({})` gives `effects: 'Weather'`, every cap 1,
    `weatherPace: 1`, `mostAtOnce: 3`.
- [ ] **Step 2:** `npx vitest run src/diversions/rosette/draw.test.ts src/diversions/rosette/schema.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
  - Pattern: a 1×4 tile, one row `rgba(8,4,14,0.9)` of height 1.4, cached in a
    `WeakMap<object, CanvasPattern>`.
  - Schema fields: segmented `effects`; sliders 0–1 step 0.05; `weatherPace` 0.25–3 step 0.05;
    `mostAtOnce` 1–6 step 1, with `showWhen effects = Weather` on the last two.
  - Help on each cap: what it looks like, plus *"In Weather mode this is the most it reaches; pick
    Fixed to see it now."*
- [ ] **Step 4:** `npx vitest run src/diversions/rosette/draw.test.ts src/diversions/rosette/schema.test.ts` → PASS. Then
  `npx vitest run src/framework` (the meta, codec, urlKeys, accessible-name and preset sweeps) →
  PASS.
- [ ] **Step 5:** do not commit; the lead commits after Task 1 lands:
  `Rosette: effects schema and screen-scale moiré`.

### Task 3: The effect passes (lead, inline)

**Files:** `gl.ts`, `gl.test.ts`, `src/test-setup.ts` (GL constants/calls listed above;
`checkFramebufferStatus` returns `FRAMEBUFFER_COMPLETE` by default), `index.ts`: a minimal
`st = effects === 'Fixed' ? caps : 0` mapping and a DEV-only `window.__rosetteFx`, so the Chrome
check is reachable. `drawLayer` receives `st.moire` and the clock's swing here, so moiré shows too.
Task 4 replaces the mapping. The `?fxspike` load (`spikeFx` in `gl.ts` and its call in `index.ts`)
is deleted here.

- **Float:** the extension is present **and** a probe RGBA16F FBO reports `FRAMEBUFFER_COMPLETE`.
  Otherwise `fx.float = false` and the tracer and stream buffers are never allocated.
- **Tracers** (full-res RGBA16F ping-pong):
  `next = max(prev·e^(−s/1.1), flower)`; the composite uses `mix(flower, trBuf, st.tracers)`.
- **Stream** (half-res RGBA16F ping-pong), from the mock's `stepTrail`:
  - zoom `e^(0.1 s)`, swirl `0.03 s` rad;
  - a 5-tap blur at `0.35·√(s·60)` px;
  - hue rotate `20°·s` (YIQ rotation in-shader);
  - fade `e^(−s/4)`, inject the flower at `0.5 s`.
- **Glow** (quarter-res RGBA8, separable 9-tap blur, two passes).
- **Resume rule:** a feedback buffer whose pass was skipped on the previous frame is cleared
  before it runs.
- **Composite:** bg → screen(stream·st.stream) → screen(glow·st.glow) → flower/tracers over →
  screen(stream·0.2·st.stream) → screen(glow·0.3·st.glow). The target is the screen when
  `fringe = sheen = 0`, else a full-res RGBA8 target.
- **Post** (only then): fringe `d = (uv−½)·0.014·st.fringe`, then sheen at `0.33·st.sheen`,
  masked by the flower's alpha.

- [ ] **Step 1: Tests** (`gl.test.ts`, with the recording wrapper):
  - Each single strength at 1 adds exactly its pass's draws and FBO binds (tracers 1, stream 1,
    glow 2, post 1).
  - With `getExtension → null` (caustics precedent), or `checkFramebufferStatus` ≠ complete,
    `fx.float` is false and tracers/stream at 1 bind no float FBO.
  - Resume: stream at 1, then 0, then 1 issues a `clear` on the stream FBO on the third frame
    only, and the same holds for tracers.
  - `resizeFx` reallocates and clears the feedback buffers.
  - `disposeFx` balances `create*`/`delete*`.
- [ ] **Step 2:** `npx vitest run src/diversions/rosette/gl.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `npx vitest run src/diversions/rosette/gl.test.ts src/diversions/rosette/index.test.ts`
  → PASS. **Then compile in Chrome:** `/d/rosette/play?seed=7&effects=Fixed`.
  - The console is clean, and `gl.getProgramParameter(LINK_STATUS)` is true for every program
    (read through a DEV-only `window.__rosetteFx`).
  - Each effect alone (`tracers=1&fringe=0&…`) visibly matches its pane in
    `2026-12-05-rosette-trippy-compare.html`.
- [ ] **Step 5: Commit** `Rosette: effect passes (tracers, stream, glow, fringe, sheen)`; push.

### Task 4: Wire the weather (lead, inline)

**Files:** `index.ts`, `index.test.ts`.

**Interfaces — Consumes:** Tasks 0–3. Adds `weatherCfgOf(cfg, float): WeatherCfg`
(`caps.tracers = caps.stream = 0` when `!float`), rebuilt on every `update`.

- [ ] **Step 1: Tests.**
  - `!fx.float` → the weather never starts tracers or stream over 1 h.
  - **Review Focus 1:** a paused repaint (`dt = 0`) after `update` to Fixed + `sheen: 0.5` gives
    `st.sheen = 0.5`, and `weather.time` is unchanged.
  - Reduced motion: every strength is 0 (Fixed included) until the first `dt > 0` frame.
  - `update` with any Effects field, **or a structural field**, returns `true` and keeps the same
    `weather` object, with no strength jump.
  - **Review Focus 2:** `resize` calls `resizeFx`, resizes the offscreen canvas, recomputes `dpr`
    and `cssSize`, and leaves the strengths unchanged.
  - **Review Focus 3:** `teardown` calls `disposeFx`, and a fresh `setup` starts with every
    strength 0.
  - Moiré: `st.moire` and each layer's `swing = 0.035 + 0.03·sin(0.12·clock + L.phase)` reach
    `drawLayer` (a spy).
- [ ] **Step 2:** `npx vitest run src/diversions/rosette/index.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `frame` runs these steps in order:
  - `s = dt/1000·tempo` (0 when `dt = 0`);
  - `stepWorld`;
  - `stepWeather(weather, s, wcfg)`;
  - `strengths(…, st)`, all 0 while `reduce`;
  - `clock += s`;
  - draw the layers;
  - `gl.viewport`;
  - `renderFx`.
- [ ] **Step 4:** → PASS; full `npm test` → PASS.
- [ ] **Step 5: Commit** `Rosette: effects weather wired`; push.

### Task 5: Chrome verify + capture (lead, inline)

Each check has its own bar:
- **Worst case** (`effects=Fixed`, every cap 1, `layers=16`, `minCopies=32`, `maxCopies=32`,
  `width=1.6`) at the pinned size:
  - Task 0's primary metric: dropped frames over a 10 s trace ≤ `main`'s + 2. The `frame()` p99
    and the timer-query median are recorded as diagnostics.
  - **Stop rule:** if either fails, stop and report the numbers. Do not tune.
- **`weatherPace=3` for 3 min:** at least one handoff and one empty stretch, and nothing pops.
  Record a screencast.
- **Effects:**
  - Off pixel-diff against `main` (same bar as Task 0).
  - A light background (`#e8e4dc`): tracers and glow read.
  - The gallery tile mounts and animates inside the budget.
  - `WEBGL_lose_context` lose, then restore, recovers.
- **Unverified:** iOS Safari is listed as unverified in the handoff.
- **Capture:** `docs/mockups/2026-12-05-rosette-effects-shipped.jpeg` plus an index row.
  Commit.

### Task 6: Docs (lead, inline)

- [ ] `docs/gallery.md` Rosette entry: two sentences on the effects and the weather.
- [ ] `CLAUDE.md` *Gotchas*: "an 8-bit feedback buffer freezes a slow fade into hard ghosts; float
  targets, and screen not add" — only what memory `gotcha-persistence-buffers-and-glow` lacks.
- [ ] This plan's status line. Commit, push.
- [ ] **Handoff Open list:** the owner look calls (Weather on by default; default caps; the weather
  durations, which are tuning) and iOS unverified.
