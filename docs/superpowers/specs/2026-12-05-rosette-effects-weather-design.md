# Rosette — effects weather (design)

**Date:** 2026-12-05 · **Branch:** `feature/rosette-liquid-light` · **Follows:** #422 (Rosette shipped), #423 (look calls)
**Mocks:** `docs/mockups/2026-12-05-rosette-liquid-light-compare.html` (stream / pool),
`docs/mockups/2026-12-05-rosette-trippy-compare.html` (the five kept, each alone),
probe `docs/mockups/2026-12-05-rosette-liquid-light.html` (`fx=`, `fx2=`, `sheen=`).

> **Revision 2 (2026-12-05, plan panel round 2)** supersedes Revision 1 where they differ:
> - **The weather is one global arrival timer:** the first arrival at U(20, 45) s, then a gap of
>   U(90, 210) s. Each arrival starts one eligible effect if fewer than Most at once are visible.
>   An effect cannot repeat within 60 s.
> - **Handoffs stay** at probability 0.5. Only a handoff may briefly make visible = Most at
>   once + 1, during the crossfade.
> - **Most at once counts visible effects.**
> - **The calm targets are unchanged.** The simulated default gives 17.7 % nothing on and 1.6 % at
>   the cap. The gap values are owner tuning.
> - **Structural edits keep the weather and GL state** (applied in `update`, which returns true).
> - **The performance gate compares frame cost with `main`**, not an absolute rAF interval, which
>   measures 10.3 ms p99 even on a blank page.

> **Revision 1 (2026-12-05, plan panel round 1).** This supersedes the body where they differ.
> The plan (`docs/superpowers/plans/2026-12-05-rosette-effects-weather.md`, Revision 1) carries
> the reasoning and the measurements.
> - **Weather rules.** Only `in` and `hold` count toward Most at once; `out` releases its slot, so
>   a handoff is a true crossfade. A blocked start re-rests for 20–60 s instead of waiting to
>   pounce. First starts are staggered, so one effect arrives at about 20–45 s and the others
>   follow spread out. The clock runs in fixed 0.1 s ticks scaled by pace, with one RNG stream
>   per effect. The calm targets at defaults are pinned by test over 200 seeds:
>   - nothing on 10–30 % of the time;
>   - at the cap ≤ 25 %;
>   - ≥ 3 handoffs and ≥ 3 solo starts per hour.
>
>   The durations are first guesses and remain owner tuning.
> - **Caps are pure multipliers.** Strength follows the slider. A cap at 0 only makes the effect
>   ineligible to start. Off and Fixed freeze the weather clock, and switching modes changes
>   strengths at once (the viewer's own hand, not the weather). This replaces "a disallowed effect
>   fades out over its normal out".
> - **The anti-strobe bound** is `cap · 1.5 · pace / 12` per second (the peak slope of the
>   smoothstep).
> - **Rendering.**
>   - The flower canvas is transparent and uploaded premultiplied; the ground is drawn in the
>     composite.
>   - Moiré stripes are drawn in screen scale.
>   - Fringe and sheen are a post pass, run only when either is above 0.
>   - A feedback buffer is cleared when its pass resumes after being skipped. This replaces "the
>     buffer keeps integrating"; the wake now builds during the 12–20 s fade-in.
>   - Without float targets, the tracer and stream caps are zeroed in the weather config.
>   - Glow is RGBA8.
> - **Units:** `dpr = min(devicePixelRatio || 1, 2)`, and the CSS size is used for all layout.
> - **The webgl switch is gated on measurement** (plan Task 0), with a design-A fallback. The
>   earlier line "the mock runs 9 such panes at 120 fps" was wrong. The mock is design A+B in
>   4–5 small iframes; it supports the effects' look, not this architecture.
> - **Performance** is pinned at 2480×1640 **device** px: rAF-interval p99 ≤ 9.0 ms with
>   everything at cap.
> - Labels use *Color fringe* (canon spelling).

## 🎯 Intent

The owner wants Rosette to "pop and become almost hallucinogenic", and the owner was clear that
it should be **slow**: *"imagine liquid light coming off, everything slow."* After two rounds of
mocks the owner kept six effects. The owner then added the idea that makes this more than a
settings page: *"have them appear in combos slowly throughout the life of the rosette. It is
another dimension."* Life here means the whole time the piece runs on screen, not one layer's
life. Effects *"should slowly turn on and off. Sometimes in sequence with others, sometimes
not."*

So this is two things:
1. **Six effects** that can each sit on the flower at any strength.
2. **The weather**: a slow, seeded scheduler that fades combinations of those effects in and out
   over minutes. Some of its changes are handoffs (one effect fades out as another fades in) and
   some are independent overlaps.

## ✅ Goals

- The six effects, each matching its mock: **tracers, fringe, sheen, moiré, stream, glow**
  ("glow" is the mock's *pool*; the halo that bleeds in place).
- A weather scheduler that is calm. Nothing snaps on or off, there is never a strobe, and the
  plain flower sometimes shows with nothing on.
- Each effect is configurable, and the weather itself has a pace and a cap.
- With effects off, the picture looks the same as Rosette today (same CSS-px outline width, same
  colours).
- 120 fps on the reference machine at 2480×1640, DPR 2, with every effect at full strength at once.

## 🚫 Non-goals

- The three dropped candidates: **colour drift, light pulses, liquid warp**. They stay in the
  probe (`fx2=hue|pulse|warp`) for reference only.
- Per-layer effect mixes. The owner chose whole-flower weather, and a layer-scoped fringe or glow
  would need its own render path.
- Any change to the layer lifecycle, shapes, motions or palettes.

## ⛔ Anti-goals (fail even if it "works")

- Flashing, strobing, or any effect whose strength moves faster than a slow fade (see the rate
  bound in Testing).
- Mud. Too many effects at once is a failure, which is why there is a cap.
- Blowout. Additive light that clips the yellows to white was mock round one's defect. Light is
  combined with **screen**, never **lighter/add**, onto the visible image.
- Frozen ghosts. An 8-bit feedback buffer cannot hold a ~0.1%-per-frame fade and leaves
  hard-edged ghosts (mock round one). Every feedback buffer is float.
- A silent blank. A missing GPU feature degrades to *fewer effects*, never to an empty canvas.

## 🧪 The six effects (as mocked)

Every effect takes a **strength s ∈ [0, 1]** each frame (the weather's output times the
viewer's cap for that effect). At s = 0 an effect costs nothing visible and skips its pass.

| Effect | Look | Mechanism (mock values; the builder may refine) |
|---|---|---|
| **Tracers** | Fading ghosts of each ring along its spin | Full-res float ping-pong: `next = max(prev · e^(−dt/1.1 s), flower)`; the flower is drawn *from* this buffer. s blends between the plain flower and the tracer buffer. |
| **Fringe** | A thin red/blue split at edges, growing outward | Final pass: R sampled at `uv − d`, B at `uv + d`, `d = (uv − ½) · 0.014 · s` |
| **Sheen** | A faint thin-film rainbow drifting over the shapes only | Final pass: cosine palette over a slowly drifting "thickness" field, screened onto pixels away from the background colour (`smoothstep(0.03, 0.18, |c − bg|)`). The owner asked for it **toned down**: the mock's 1.0 was loud, and **0.33 is the full-strength look**, so the effect's s = 1 maps to the mock's 0.33. |
| **Moiré** | Interference bands sweeping through **some** rings only | Drawn by the GPU in the composite from a 2D **index mask** (revised in build: 2D pattern fills dropped frames at the densest form; see the plan's Revision 4). About **one layer in three** (by `serial % 3 === 1`, so no RNG draw) carries two stripe sets per copy, one along the copy's axis and one swinging a few degrees (`0.035 + 0.03·sin(0.12t + phase)` rad), at alpha `0.55 · s · layerAlpha`. Each copy carries the same pattern, so the ring keeps its rotational symmetry. |
| **Stream** | Light peels off and flows outward as curling, hue-drifting wakes | Half-res float ping-pong: each step, zoom about the centre by `e^(0.1·dt)`, swirl `0.03·dt` rad, blur `0.35·√(dt·60)` px, hue-rotate `20°·dt`, fade `e^(−dt/4 s)`, then inject the flower at `0.5·dt`. Shown with **screen** behind the flower and again over it at 0.2. s scales what is shown (the buffer keeps integrating, so a wake fading in arrives already formed). |
| **Glow** | A soft halo that bleeds into the gaps and lifts colours | Quarter-res blurred copy of the flower, **screened** behind (s) and over (0.3·s). |

## 🌦️ The weather

A pure module (`weather.ts`) with no DOM or GL, advanced by the piece's integrated clock.

**Per effect, a slow life:** `rest → in → hold → out → rest`.
- `in` and `out` are each **12–20 s**. `hold` is **30–90 s**. `rest` is **60–150 s**. Each is
  drawn per occurrence from the weather's own RNG and scaled by **1 / pace**.
- Visible strength = `cap_e · ease(envelope)`, where the envelope is 0 → 1 across `in`, 1 in
  `hold`, and 1 → 0 across `out`, with a smooth (C¹) ease.

**Starts (the "sometimes in sequence, sometimes not"):**
- **Handoff:** when an effect enters `out`, with probability **0.5** one resting, allowed effect
  enters `in` at the same moment. This is a crossfade.
- **Solo:** independently, each resting effect whose rest has elapsed starts with a small hazard
  (mean wait ~40 s × 1/pace), but only while fewer than **Most at once** effects are active
  (`in`, `hold` or `out` all count).
- A handoff also respects the cap. A handoff that would exceed it simply does not happen.
- The weather starts with **nothing on**, so the first effect fades in over the first minute or
  so of a visit, not at frame 0.

**Allowed** = the viewer's strength cap for that effect is > 0. A disallowed effect never starts,
and one that is disallowed mid-life fades out over its normal `out`, never snapping.

**Determinism:** the weather has its **own** RNG stream (`framework/rng.ts`, seeded from `seed`
plus a fixed salt), so adding it changes **no** layer: same seed, same flower as today. A golden
vector pins the weather's draw order (CLAUDE.md, *stratify a jitter / pin its draw order*).

## 🎛️ Options (schema)

A new **Effects** section, between Timing and Color:

| Field | ui | Default | Notes |
|---|---|---|---|
| `effects` | segmented `Off / Weather / Fixed` | **Weather** | *Fixed* holds every allowed effect at its cap, which is the "always on" combo. *Off* is today's picture. |
| `tracers`, `fringe`, `sheen`, `moire`, `stream`, `glow` | slider 0–1, step 0.05 | **1** each | The strength cap. 0 = never appears. Persistent help per field saying what it looks like. |
| `weatherPace` | slider 0.25–3 | **1** | `showWhen effects = Weather`. Higher changes faster. |
| `mostAtOnce` | slider 1–6, step 1 | **3** | `showWhen effects = Weather` |

Field names are globally unique URL leaf keys (the codec keystone). Labels: *Tracers, Color
fringe, Oil-slick sheen, Moiré, Light stream, Glow, Effects, Weather pace, Most at once.* Every
change applies live through `update()` with no rebuild, and the weather state carries across.

⚠️ **Owner look calls, flagged for the verify handoff:** the default being **Weather on** (so
every visitor sees the trip) and the default caps. The mocks support both, but the owner has not
seen the weather running.

## 🏗️ Rendering: Rosette becomes `kind: 'webgl'`

**Approaches considered:**
- **A. Stay `2d` and add Chrome's float16 2D canvases** (what the mock does). Rejected: the
  float16 `colorType` is a recent Chrome feature with no guarantee in Safari, and this app's PWA
  targets iOS. Fringe and sheen also need per-pixel shading that 2D can only fake.
- **B. Stay `2d` and own a private WebGL2 canvas, copied back with `drawImage`.** Rejected: a
  private context per mount sits *outside* the gallery's GPU-slot budget (`Gallery.tsx`
  `isGpu = meta.kind !== '2d'`). Gallery context exhaustion is a known failure in this repo.
- **C. Switch to `kind: 'webgl'`** (chosen). The layers are still drawn by the existing
  `drawLayer` into an **offscreen 2D canvas** (`OffscreenCanvas`, with an `HTMLCanvasElement`
  fallback; jsdom has neither working, see the `kolam`/`lichen` precedent). That canvas is
  uploaded with `texImage2D` each frame, and every effect is a GL pass. The tile joins the GPU
  budget, and context loss and restore come from the host's existing webgl path. The mock runs
  9 such panes at 120 fps.

**Units.** A webgl diversion gets device-px `size`. The offscreen 2D canvas is device-px, drawn
under `setTransform(dpr)` with `dpr = drawingBufferWidth / canvas.clientWidth`, and the layout
(RMAX, centre, clip halves) stays in CSS px. That keeps the outline at 1 CSS px and the "effects
off looks like today" goal intact.

**Float targets.** The tracer and stream buffers are `RGBA16F` and need `EXT_color_buffer_float`.
12 diversions already require it and throw without it. Rosette must **not** go blank: without
the extension, **tracers and stream are disallowed** (forced to 0, reading as never chosen by the
weather) and the other four still run. Not a fallback to an 8-bit target (CLAUDE.md: an `R8`
additive target is a blank field, not a fallback).

**Lifecycle.** Same as `plasma`/`labyrinth`: stash `gl` in state; `teardown` frees every
program, texture and FBO; set `gl.viewport` every frame; `resize` reallocates the buffers (and
clears the feedback buffers, which is acceptable because a resize is rare).

**Reduced motion.** The static flower paints with every effect at 0 and the weather does not
advance. ▶ starts both, as it starts the motion today.

## 🧷 Constraints carried in

- The two-pass half-plane overlap paint in `drawLayer` is load-bearing (memory
  `gotcha-rotational-overlap-needs-two-passes`). The moiré mask walks the same two passes in the
  same order (revised in build: a separate index-mask pass, stripes drawn by the GPU; plan Revision 4).
- `dt` is **milliseconds**. The weather and the feedback buffers integrate `dt/1000 · tempo`
  (Tempo slows everything), never wall clock and never `t`.
- No per-frame allocation in `frame()`. Mask code strings, gradients and GL uniforms are cached
  (a gradient per layer per frame already exists today and stays as it is).
- `globalAlpha` is set explicitly on every 2D path (memory: sticky `globalAlpha` across a loop).

## 🧪 Testing (what a green suite must establish)

- **Weather (pure):** never more than `mostAtOnce` active; any strength changes by at most
  `1 / (12 s / pace)` per second (the slowest-fade bound, which is the anti-strobe guarantee);
  over a long seeded run, handoffs *and* solo starts *and* nothing-on periods all occur; a cap of
  0 never appears; disallowing mid-life fades out rather than jumping; Fixed equals the caps;
  same seed gives the same timeline; the golden vector holds. Each of these must be
  **mutation-checked** (project lore: a threshold is worth writing down only if a mutation kills
  it).
- **Layers unchanged:** same seed gives the same layers as before this change (a regression
  guard over `initWorld`/`stepWorld` output).
- **GL:** the existing GL test idiom (mock context). Passes are skipped at s = 0; without the
  float extension, tracers and stream are disallowed and nothing throws; teardown frees what
  setup made.
- **Schema/codec:** the existing sweeps (meta, codec, accessible name, preset) stay green. The
  Palette and Form presets still open on a name, since they patch none of the new keys.
- **Chrome:** the weather visibly hands off at an elevated pace; 120 fps with everything at cap;
  effects Off looks like today; the gallery tile mounts within the GPU budget; the console is
  clean.

## 🧰 Left to the builder

The exact shader code, blur kernels, file split (`gl.ts`, `weather.ts`), the hazard formula
(within the stated mean), the ease curve (C¹, within the fade bounds), and whether the stream
buffer is updated every frame or at a fixed sub-rate (only if measurements say so).
