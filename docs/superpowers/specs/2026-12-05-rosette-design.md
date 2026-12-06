# Rosette — design

**Status:** owner confirmed the picture on 2026-12-05 ("the gist is great, please continue").
**Mock:** [`docs/mockups/2026-12-05-rosette-probe.html`](../../mockups/2026-12-05-rosette-probe.html)
(captures `2026-12-05-rosette-bloom.jpeg`, `2026-12-05-rosette-settle.jpeg`). The probe is the
reference implementation: every formula below is lifted from it, and the build is diffed against it.
**Kind:** `2d`. **Slug:** `rosette`.

> **Revision 1 (2026-12-05, plan panel round 1).** Supersedes the body where they differ; the plan
> (Revision 1) carries the reasoning and accepted risks.
> - **Overlap** is a two-pass half-plane paint, not a copy-0 repaint (the repaint left 4–15 % of the
>   area out of order at wide widths and double-painted during fades). Probe updated and checked.
> - **Paint order key** is stable: Bloom by birth, Settle/Breathe by target R (not current r).
> - **Every time-like knob integrates** (Spin, Tempo, Life, Grow/Stagger/Hold/Fade); per-layer
>   angle and progress are state. **Width** is applied at draw time. All are live.
> - **Copy counts** come from the list {3–10, 12, 14, 16, 18, 24, 28, 32} filtered to [min, max];
>   the default 5–24 is the probe's distribution. min/max may be set in either order.
> - **Leaf's midrib** is drawn whether or not outlines are on. Lancet/Scallop/Leaf start **off**.
> - **Reduced motion:** a static layout (r = R, alpha 1, rotation fixed); ▶ opts in to motion.
> - The Form option formerly "Lotus" is **Waterlily** (Palette already has a Lotus).
> - Slider ranges and steps are fixed in the plan's Task 3. Copy counts are a **select** over the
>   list (a 3–32 slider had half its positions dead).
> - The overlap clip line is snapped with the context's real transform scale, not
>   `canvas.width / size.width` (that ratio drifts on fractional DPR and leaves a seam row).

## 🌸 What it is

Shapes come out of the middle and are repeated around a circle. A **layer** is N copies of one
shape. Each copy is anchored at the centre and stretches out to the layer's radius, so a layer fills
the disc from the middle to its edge. Several layers with different radii, copy counts, shapes and
inks are stacked, **big behind small**, so the whole thing reads as a flower seen from above
(dahlia, lotus). Neighbouring layers counter-rotate slowly.

**Distinct from:** `mandala` (#49), which draws motif *rings* in place at fixed radii;
`phyllotaxis` (#184), whose Flow mode streams florets outward in golden-angle *spirals*;
`kaleidoscope` (#82), mirrored shards with no radial growth; `pedal-rose` (#65), stroked curves.
Here every element is a filled shape whose base is the centre itself.

The owner wants to keep exploring **shapes and timing** after the build, so both are open-ended
sets of knobs, not hard-coded choices (owner directive 2026-12-05: "if it can be configured, it should be").

## 🧭 Geometry (from the probe)

- A copy is drawn in a local frame whose +x axis points from the centre out; the shape spans
  x ∈ [0, r] with half-width `h = r · min(sin(π/N), 0.3) · width`.
  The `0.3` cap is load-bearing: at low N the full slot is so wide that neighbouring copies merge
  into one flat hull (seen in the first probe capture, fixed before the owner's look).
- Since `h ∝ r`, a shape is a **uniform scale** of a unit shape: build the unit outline once per
  layer and scale by r. Stroke width must then be divided by r to stay 1 CSS px.
- **Overlap cycle (owner-verified defect in the probe):** the copy at the larger angle is on top,
  everywhere. A painter's order is linear and the circle is not, so each layer is painted in **two
  passes**, each clipped to one screen half-plane and painting every copy in increasing angle from
  90° before its half; the halves meet on a device-pixel-aligned line through the centre, so no
  pixel is painted twice and the clip has no antialiased seam. (A single repaint of copy 0 left
  4–15 % of the area out of order at wide widths and double-painted during fades.) Tested on the
  picture: a symmetry metric over sampled outlines.
- **Fill:** a radial gradient per layer from the ink mixed 75% toward the background at the centre,
  30% at 0.55 r, full ink at the tip. The outline is the ink mixed 45% toward white at 0.85 alpha,
  1 px. The dark heart is what makes overlapping layers read by their edges.
- **Draw order:** a key that never changes while a layer lives — Bloom by birth (older is bigger),
  Settle/Breathe by target R. Sorting by current radius swaps layers when Breathe's radii cross.
- **Outer radius** `RMAX = size · min(w, h) / 2`.

## 🌀 Shapes

A library of unit outlines, each a closed path from the origin to x = 1. The probe's six are
proven: **Petal** (pointed lens), **Teardrop** (narrow at the centre, round tip), **Spike** (thin
ray), **Diamond**, **Heart** (notched tip), **Flame** (ogee, flicked tip). The build adds three
more for the owner's exploration, verified by eye in Chrome before the merge:
**Lancet** (long narrow ellipse), **Scallop** (fan whose tip is a row of three bumps),
**Leaf** (Petal plus a midrib stroke). A shape must stay inside its slot at `width = 1`
(test: each shape's measured `max|y|/hw` is pinned and ≤ 2.0, x ∈ [0, 1]; and — the condition the
two-pass paint rests on — no shape spans 90° or more about the centre at the maximum width).

## ⏱ Motion

Three motions, one field. **Default: Bloom** (endless, never resets — the zen-screensaver default
for this gallery; Settle and Breathe are one click away and the owner can flip the default).

- **Bloom.** A layer lives `life` seconds; one is born every `life / layers` seconds, so `layers`
  are on screen. Radius `r = RMAX · 1.12 · p^0.75` with `p` the layer's integrated progress (`p += s/life` per step) — it grows a little past
  RMAX while fading so it leaves rather than stops. Alpha ramps in over p < 0.06, out over p > 0.82.
  A full set is pre-aged at setup so the first frame is already a flower.
- **Settle.** `layers` layers with target radii `R_i = RMAX · (1 − 0.85 · i / layers)`, biggest
  first. Each grows out over `grow` s (ease-out cubic), staggered by `stagger` s; then hold `hold` s,
  fade `fade` s, and reseed from the next draw of the same rng stream.
- **Breathe.** The Settle set, fully grown, each radius `R_i · (0.86 + 0.14 · sin(0.25 t + φ_i))`.

All timing integrates per-layer state by `s = dt/1000 · tempo` (framework dt is **ms**; a Tempo knob
must integrate, never multiply `t` — CLAUDE.md). Spin is `±(0.02 + 0.05·u)` rad/s per layer,
alternating sign by birth order, times the Spin knob.

**Reduced motion:** a static layout — the Settle set fully grown (r = R, alpha 1), rotation fixed.
▶ opts in to motion (the first `dt > 0` frame starts the chosen motion).

## 🎲 Per-layer draws

Each new layer draws, in this order from one seeded `mulberry32` stream (`framework/rng.ts`):
shape (uniform over the enabled shapes, always drawn), N (uniform over the entries of
{3–10, 12, 14, 16, 18, 24, 28, 32} inside the copies range — default 5–24 is the probe's list),
base rotation, spin magnitude, width jitter `0.75 + 0.5·u`, breathe phase. Ink is the palette entry
at `serial mod palette.length`, so adjacent layers always differ. The order is pinned by a golden
vector test (CLAUDE.md: a dispersion test cannot see a transposed draw).

## ⚙️ Schema (canon per #256)

| Field | UI | Default | Notes |
| --- | --- | --- | --- |
| `motion` | segmented Bloom / Settle / Breathe | Bloom | |
| `layers` | slider 3–16 | 8 | Bloom: on screen; Settle/Breathe: set size |
| `tempo` | slider 0.25–3 | 1 | integrates the clock |
| `spin` | slider 0–3 | 1 | 0 = still |
| **Shape** section | | | |
| `shapes` | group of 9 toggles | all on except Leaf, Lancet, Scallop | none on ⇒ Petal (consumer guard) |
| `minCopies`, `maxCopies` | select over {3–10, 12, 14, 16, 18, 24, 28, 32} | 5, 24 | either order |
| `width` | slider 0.4–1.6 | 1 | relative width; 1 is the designed overlap |
| `size` | slider 0.5–1.2 | 0.95 | outer radius / half the short side |
| `outline` | toggle | on | |
| **Timing** section | | | `showWhen` by motion |
| `life` | slider 10–120 s | 40 | Bloom |
| `grow`, `stagger`, `hold`, `fade` | sliders | 6, 3.2, 14, 4 s | Settle |
| **Color** section | | | |
| `palette` | colorList `'Palette'` 2–12 | Lotus inks | |
| `background` | color `'Background'` | `#0a0710` | |
| **Advanced** (collapsed) | | | |
| `seed` | number, pin-only | 1 | |

**Presets:** `Palette` group — Lotus / Ember / Ocean / Jewel / Moonlight (each patches `palette`
and `background`, values from the probe). `Form` group — Mixed (the defaults) / Dahlia (Teardrop +
Petal, 12–24 copies) / Star (Spike + Diamond, 6–16) / Waterlily (Petal + Flame, 5–10, width 1.2) /
Heart (Heart + Teardrop, 6–14) — each patches `shapes`, `minCopies`, `maxCopies`, `width`. Both
groups open on a name at defaults (`presetSweep.test.ts`).

**Live apply (`update`)**: everything except `motion`, `seed` and `shapes`/copies applies live —
colours, outline, spin, tempo, width, size, timing (all integrated, so nothing jumps). `layers`
applies live in Bloom (the birth gap changes) unless the piece is showing its reduced-motion static
layout. The rest returns false (setup rebuild).

## 🧪 Must-have tests

Overlap symmetry metric (above) · shapes stay in their slot · stable paint order · Bloom keeps
`layers` alive at steady state and every layer's alpha is 0 at death (no pop) · Settle completes,
holds, fades to 0, reseeds a different set · Breathe radii stay within [0.72, 1.0]·R · determinism +
golden vector · Tempo integrates (changing tempo mid-run moves no layer) · `dt` is ms (one frame at
16.7 ms advances the clock 0.0167 s at tempo 1) · `globalAlpha` set on every fill path (sticky-state
gotcha) · no `shapes` on ⇒ Petal, not a throw.

## 📏 Budget

Probe: 8 layers, up to 24 copies, 120 fps at 2480×1640 (Canvas 2D, a gradient per layer per frame).
Worst case is 16 layers × 32 copies = 1024 path fills (two passes);
bench the frame body in Chrome and report to the owner if p99 exceeds 8 ms.
