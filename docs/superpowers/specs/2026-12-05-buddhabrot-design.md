# 🧘 Buddhabrot — design (#352)

**Status:** approved mock; spec written 2026-12-05, **amended by the plan panel (Revisions 1
and 2, same day)** — the amendments are in the body, and the plan's revision notes say why.
**Mock (the step 0 gate, confirmed by the owner 2026-12-05):**
`docs/mockups/2026-12-05-buddhabrot-probe.html` · captures
`2026-12-05-buddhabrot-10s.jpeg` / `-60s.jpeg` / `-crisp.jpeg`. The probe is the reference
for the *picture*. Its code is the reference for the sampler **except** its edge binning,
which the panel found buggy (see The sampler).

## 🎯 Intent

The Buddhabrot is the Mandelbrot set seen from the inside out: pick a random point `c`,
iterate `z ← z² + c` from `z = 0`, and if the orbit escapes, stamp **every point it visited**
into a histogram. Millions of orbits later a seated, glowing figure appears. Colouring by
orbit length — long orbits in red, medium in green, short in blue — is the *Nebulabrot*.

The piece is the **exposure**: the figure develops on screen like a photograph, from a dim
ghost (10 s) through a forming nebula (60 s) to a crisp, glowing figure (~3 min), sways
gently, and then dissolves into a fresh exposure. Calm, slow, always something on screen.

## ✅ Goals / 🚫 non-goals

- ✅ One figure, whole in frame, upright (real axis vertical, `Re = −2`, the "head", at top).
- ✅ The reveal is paced, not as-fast-as-possible.
- ✅ Everything with a viable alternative is a setting (owner directive, 2026-12-05).
- 🚫 **A zooming tour** (owner pick 2026-12-05: A, one figure) — follow-up, mocked first.
- 🚫 Anti-Buddhabrot (stamping the orbits that do **not** escape) — follow-up, mocked first.
- 🚫 GPU compute / Workers (see Engine).

## 🧭 Owner decisions (2026-12-05)

1. One figure, not a tour.
2. The probe's picture is the picture: Nebulabrot defaults, develop-style brightening,
   gentle drift, a fresh exposure every 10 min.

## ⚙️ Settings (schema)

Every edit applies live. **New exposure** means the old picture is snapshotted and
**cross-fades out** while the new one develops underneath — never a hard cut, never a wipe,
and repeated drag ticks re-snapshot rather than restart a cut.

| Field | Section | UI | Default | Range / notes |
|---|---|---|---|---|
| `colorMode` | Color | segmented Nebula / Ramp | Nebula | |
| `longColor` / `midColor` / `shortColor` | Color | `color` ×3 in a group field `bandColors` ("Band colours"), `showWhen` Nebula | `#ff0000` / `#00ff00` / `#0000ff` | Distinct roles. Additive; pure RGB reproduces the probe exactly. |
| `palette` | Color | `colorList` 'Palette', `showWhen` Ramp | ember stops from the probe | 2–8 stops; meta min/max match the Zod bounds (#304). |
| `background` | Color | `color` 'Background' | `#050507` | Ramp mode mixes over it, so the image square never shows. |
| `gamma` | Tone | slider 0.2–1.5 step 0.05 | 0.5 | |
| `blackPoint` | Tone | slider 0–0.95 step 0.05 | 0.6 | Help: "quantile shown as black — lifts the figure off the haze". |
| `brightness` | Tone | slider 0.5–2 step 0.05 | 1.0 | |
| `develop` | Tone | toggle | on | On: brightens as it fills. Off: auto-exposed grain sharpening out of static. |
| `reveal` | Exposure | slider 0.5–20 min step 0.5 | 3 | Help: a **target** pace; a slow device or very long orbits stretch it. |
| `cycle` | Exposure | slider 2–60 min step 1, `maxLabel: '∞'` | 10 | At max: refine forever. The consumer clamps the effective cycle to ≥ `reveal` + 1 min, and the help says so. |
| `motion` | Motion | segmented Still / Drift / Turn | Drift | Drift: ±0.06 rad sway (97 s) + ±3 % breathe (131 s). Turn: one revolution / 20 min. Switching never snaps the angle. |
| `longOrbit` | Orbits | slider 500–20000 step 100 | 5000 | Max orbit length per band; **new exposure**. |
| `midOrbit` | Orbits | slider 50–5000 step 10 | 500 | **new exposure**. |
| `shortOrbit` | Orbits | slider 5–500 step 5 | 50 | **new exposure**. Consumer sorts the three descending, so a crossed drag never empties a band. |
| `seed` | Advanced | canon (collapsed, pin-only) | 1 | Exposure k uses a seed derived from `seed` and k, so a pinned `?seed` reproduces every exposure. |

**Presets** — one group 'Palette'; every option patches the **same keys** (`colorMode`,
`bandColors`, `palette`, `background`) or `matchPresets` breaks: **Nebula** (= defaults),
**Ember**, **Ice**, **Moonlight**. No 'Exposure' group: three numbers do not earn a second
picker (decided by the panel; revisit if the owner asks).

Histogram resolution is **derived, not a knob** (CLAUDE.md, Salvage #319): the canvas's short
side in device px, clamped to [256, 1024], re-derived at each **new exposure** (so a window
that mounted small sharpens at the next exposure); a resize mid-exposure rescales the blit.
The crisp-sample count scales with resolution²: `6e7 · n²/900²` (probe, by eye).

## 🧪 The sampler

- `c` uniform in `Re ∈ [−2, 1]`, `Im ∈ [−1.5, 1.5]`, from `framework/rng.ts` `mulberry32`.
  `samples` counts **every** drawn `c`, rejected ones included (the crisp count is calibrated
  on that). Reject the main cardioid and the period-2 bulb analytically.
- Iterate to `max(bands)` with **periodicity checking** (Brent, ε 1e-13): an orbit found
  periodic cannot escape, so it stops early. The panel measured an identical escape set and
  2.5× (at 5000) to 15× (at 50 000) less work: 94 % of iterations were trapped orbits.
- An escaping orbit has `len` points `z₁ … z_len` (`len = n + 1` in the probe's loop). Stamp
  **z₂ … z_len** (⚠️ stamping z₁ = c paints the sampling box as a rectangle); a point counts in
  band k when `len ≤ bands[k]`.
- Binning with `Math.floor`, and the mirror as `n − 1 − col` (⚠️ the probe's `|0` truncates
  toward zero and double-stamps row 0 / column 0 — measured 2× edge density and 935
  asymmetric pairs at n=1024; fixed here, not inherited).
- Pacing in **work units**: `owed += dt · samplesPerMs`, clamped to three frames' quota
  (CLAUDE.md's gate-accumulator rule); the per-frame iteration cap stops between samples, never
  inside one, and always admits at least one. A frame that tones does not sample. Same seed + same sample count ⇒
  identical histogram, however the samples were batched.
- **Counts** are `Uint32Array`. At each levels tick the exact max of the long band (the
  global max — bands nest) is taken; at 2³¹ every bin halves. Scale-invariant tone map ⇒ no
  visible change. (A stamp counter was rejected: it passes 2³¹ in 5–11 min and would halve
  every exposure.)

## 🎨 The tone map

- **Levels** ≤ 4 times per second of the piece's own clock, plus on any look change or new
  exposure: quantiles from a **stride-17 subsample**, 512-bin log histogram,
  **zeros included**. White = 0.9995 quantile, black = `blackPoint` quantile; an all-zero band
  gives black 0, white 1. Develop multiplies **white only** by `crisp / max(1, samples)`.
  *(Deliberate divergence from the probe, which returned the max when a quantile landed in the
  zero bins; compare the 10 s capture in Chrome.)*
- **Per-band LUT** indexed by integer count, capped at 65 536 entries (counts past it use the
  formula), rebuilt with the levels, replaces per-pixel `pow`: 18.9 → 4.5 ms at n=1024.
  ⚠️ Uncapped, develop at `samples = 0` made it 78M entries (233 MB, 672 ms). Never tone while
  `samples === 0` — the image is already background.
- Nebula channel = `bg + (255 − bg) · min(1, Σₖ bandColourₖ/255 · vₖ)` — with pure RGB this is
  the probe's formula exactly. Ramp = `bg + (ramp(v) − bg) · v`.
- One full tone + one `putImageData` per levels tick (~6 ms at n=1024); every other frame only
  blits with the motion transform. A static repaint (`dt = 0`) re-tones only if something is
  dirty — it also happens on the first tick after every resume.
- **Transitions:** a second offscreen canvas holds a snapshot. New exposure (cycle end, orbit
  edit, a resolution change) = snapshot **what is on screen** (the fading snapshot composited
  with the image, so repeated drag ticks keep the old picture), clear the image to background,
  clear the bins, and fade the snapshot out over 12 s (cycle) or 1.5 s (an edit) while the new
  exposure develops beneath it. Under reduced motion no frame will fade it, so it starts at 0.

## 🖥️ Engine — decided, and survived the naysayer's measurements

**CPU sampler inside `frame()`, `kind: '2d'`, no Workers, no GPU.** Measured on the panel's
port at n=1024, defaults: 2.19 ms mean, 3.03 ms p99 per 60 Hz frame for the sampler; tone
frame ~6.7 ms at ≤ 4 Hz, on frames that do not sample. Workers would be the repo's first (a new chunk class for `check:cache`,
per-tile lifetimes); WebGPU contends for the shared device and narrows browser support; WebGL2
has no cheap scatter path. The pacing, not the machine, is the bottleneck.

## 🔒 Constraints & conventions

- `dt` is milliseconds. Motion integrates its own clock from `dt`.
- `prefers-reduced-motion`: the host paints **exactly one** frozen frame (#39), so there is no
  later frame to slice a warm-up into. Use n = 256 and pre-sample a **fixed** ~500k samples
  in `setup()` (physarum precedent; ~65 ms here, ≲ 300 ms on a slow phone; never a timed loop),
  motion Still. A partial exposure — clearly the figure, grainier halo — is the frozen frame.
- Gallery tile: same code; the derived resolution makes it cheap. It is a dim ghost for its
  first ~10 s by design; check it at the 60 s mark.
- Pin a `?seed=` in every capture; seedless URLs re-roll.

## 🔨 Left to the builder

Exact Ember / Ice / Moonlight stops (the probe's ramps are the start) and the help wording.
**Credit:** the Buddhabrot technique is commonly attributed to Melinda Green (1993) — verify
from a primary source before writing the README credit and the source header; this spec does
not claim it as checked.
