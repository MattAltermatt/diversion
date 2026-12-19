# Frost — design (#344)

🗓️ 2026-12-18 · status: approved look, ready to plan

❄️ **What it is.** A cold night seen through a window. Feathery frost ferns grow in from the
frame, heavier in the corners, while a few dust specks on the glass bloom into six-armed
stars. Growth slows as the pane fills; a soft frost fog builds behind the ice and hides the
out-of-focus streetlights beyond. Then the room warms: the frost retreats from the middle of
the glass back to the frame, the night comes clear, and a new frost begins.

**Confirmed mock:** [`docs/mockups/2026-12-18-frost-probe.html`](../../mockups/2026-12-18-frost-probe.html)
(capture: `2026-12-18-frost-probe.png`, `?seed=7&warp=150`). Owner confirmed the picture
2026-12-18 ("That's the picture"). The owner asked for the most pleasing look as the default with
every alternative kept as a setting, so the needle habit and the plain ground ship as options.

## Brainstorm outcomes

- View: **a window at night** (owner pick). The plain dark ground is the alternative (`scene`).
- Habit: **feathery plumes** default; **crystal needles** as an option (`shape`).
- Thaw: retreats from the middle of the glass to the frame (warm room), not a global fade.

## Mechanism (as proven in the probe)

**Tips.** A stem is a tip `{x, y, ang, len, gen, phi, fam, travelled, curv, nextBarb, side}`
walking in 1.5 CSS-px substeps. `phi` is the stem's crystal orientation; `fam` is the root stem's
id, shared by every barb it grows.

- *Plumes:* the heading drifts by `curv·s + noise`, then is pulled toward the nearest of the six
  `phi + k·60°` directions by `aniso·0.04` per step. Barbs alternate sides every 5.5 px (stem) /
  7.5 px (barb), at ~60° to the parent, length capped and jittered; generations 0–2.
- *Needles:* the heading is snapped to the hex lattice and never drifts; side spines every
  10–32 px at ±60°, length 35–70% of the parent's remaining length; generations 0–3.

**Collision.** A fine occupancy grid (3 px) stores the **family** id. A tip stops when it enters
a cell owned by another family, after a 5 px grace from its birth. ⚠️ Keyed per *tip* (the probe's
first version), every stem stopped on its own barbs and the pane topped out at 7% coverage. This
is the regression test the piece most needs.

**Seeding.** New stems arrive at `1.6/s · speed · room · (W+H)/1500`, 70% from the frame (side
picked uniformly, position biased toward the corners by `t^1.7`, heading inward ±46°), 30% from a
random point on existing ice. Ten edge stems at the start. `specks` interior dust specks each
nucleate a six-armed star, staggered 6–20 s apart.

**Saturation.** A coarse grid (12 px) measures coverage. `room = max(0, 1 − cover/cap)`. Tip
speed `22 px/s · speed · max(0.12, room^0.6)`, scaled per generation (1, 0.8, 0.6, 0.6). Grow
ends when cover ≥ cap and no tip is alive, or after 420 s.

**Cycle.** grow → hold (`hold` s) → thaw (`thaw` s) → clear (5 s) → a new night, from
`mulberry32(seed + night·7919)`.

**Thaw.** Each segment stores `key = distance in from the nearest frame edge + U(0,26)`. The
front sweeps from `min(W,H)/2 + 30` to 0 along a smoothstep; segments with `key ≥ front` are gone.
The frost layer is redrawn from the surviving segments at ≤ 20 Hz.

**Size scaling.** Stem lengths scale by `min(W,H)/900`, so a gallery tile is a small window, not
a cropped one.

> **Amended 2026-12-18 by plan Revision 1** (`docs/superpowers/plans/2026-12-18-frost.md`):
> segments are emitted per 1.5 px of travel (the probe emitted per call, ~0.2 px); the fog keeps
> the probe's per-stroke mechanism stroked once per fixed tick (item 2 below is superseded);
> segments store their family; an aspect change > 15% starts a new night; growth also ends on a
> stall; "coverage never exceeds cap" is not a property of the sim and is not tested.

## Changes from the probe (mechanism, not look)

1. **Fixed timestep.** The probe advanced by each frame's `dt`, so the same seed grew a different
   pane at 60 Hz and 120 Hz. The sim steps in fixed 1/60 s ticks from an accumulator (max 4 ticks
   a frame; the framework clamps `dt` at 50 ms anyway). The framework's `dt` is **milliseconds**
   — convert. Test: a 60 Hz run and a 144 Hz run of the same seed hold byte-identical segments.
2. **Fog is derived, not accumulated.** The probe stroked a fat translucent line per segment into
   a quarter-res canvas each frame, so fog density depended on how segments were batched into
   frames (frame rate again), and the thaw needed its own erase path because one rebuilt stroke
   does not stack alpha. The piece instead derives the fog from the frost layer: a quarter-res
   `drawImage` of the crisp layer through `blur(3px)`, brightened to match the probe's density,
   recomputed at ~15 Hz while the ice changes. It thaws with the ice for free and survives a
   resize. **It must still look like the mock** — that comparison is a verify step, and the gain
   is a tuning constant set against the capture.
3. **Resize keeps the frost.** Segments are stored in CSS px; on resize each is remapped by
   per-axis scale `(x·W'/W, y·H'/H)` and both grids are rebuilt from the remapped segments. Stems
   stay attached to the frame and nothing restarts on a fullscreen toggle (a slight stretch on an
   aspect change is accepted). Growth continues from there.

## Rendering (`kind: '2d'`)

The probe holds 120 fps in Canvas 2D at 1728×1080 with 170k segments, including the thaw redraw,
so this stays 2D. Layers, composited each frame:

1. **Backdrop**, baked once per night/config: night sky gradient (`background` at the top, a
   darker foot), a warm town-glow at the horizon, disc bokeh (soft disc with a brighter rim) from
   the `Palette` colours, placed mostly in the lower 65%, count by area × `lights`; vignette.
   `scene: 'Plain'` is `background` + vignette only.
2. **Fog** (derived, above).
3. **Frost**: per-frame new segments stroked in one path per generation, widths 1.35/0.85/0.55/0.45,
   alphas 0.95/0.8/0.6/0.5, round caps, colour `frost`.

Segment store: a growable `Float32Array` (x1,y1,x2,y2,gen,key). Hard cap 450k segments (needles
reached ~310k in 90 s); at the cap, growth stops spawning and the phase moves on.

`prefers-reduced-motion`: grow the whole pane synchronously in `setup` (in bounded fixed ticks)
and hold it; no thaw. (Seashell precedent: a `dt === 0` test cannot tell a frozen repaint from
the first tick.)

## Schema (canon #256)

| Field | ui | Default | Notes |
|---|---|---|---|
| `shape` | segmented `Plumes` / `Needles` | Plumes | restarts the night |
| `scene` | segmented `Night window` / `Plain` | Night window | live |
| `speed` | slider 0.25–4 | 1 | Growth speed; live |
| `branch` | slider 0.3–2 | 1 | Branchiness; live, affects new barbs |
| `cap` | slider 0.3–0.95 | 0.8 | Coverage the pane fills to; live |
| `aniso` | slider 0–1 | 0.5 | Crystal pull; `showWhen shape = Plumes`; live |
| `specks` | slider 0–12, int | 5 | Dust specks per night; applies next night |
| `hold` | slider 0–120 s | 25 | section `Cycle` |
| `thaw` | slider 15–180 s | 45 | section `Cycle` |
| `colors.frost` | color | `#e8f4ff` | section `Color`, group "Ice" |
| `fog` | slider 0–2 | 1 | section `Color`; live |
| `lights` | slider 0–2 | 1 | Light density, `showWhen scene = Night window`; section `Color` |
| `palette` | colorList `Palette` | `#ffb060`, `#ffdea0`, `#78aaff` | the bokeh lights; section `Color` |
| `background` | color `Background` | `#0b1634` | sky top / plain ground; section `Color` |
| `seed` | number, pin-only | — | section `Advanced`, collapsed |

Help text on every slider whose effect is not obvious (`cap`, `aniso`, `branch`, `fog`, `specks`,
`lights`).

**Presets.** `Palette` group (patches `palette`, `background`, `colors`): **Streetlights**
(= defaults), **Moonlight** (cold whites and pale blues), **Dawn** (rose and gold on a lightening
sky), **Firelight** (warm amber, the room's own glow). `Frost` group (patches `shape`, `branch`,
`aniso`, `specks`): **Fern window** (= defaults), **Needle frost**, **Starry glass** (specks 12,
branch 0.8). Both open on a name at defaults (`presetSweep.test.ts`).

`update()` applies everything live except `shape`, which returns false (a new night).

## Modules

- `growth.ts` — pure sim: state, `stepFixed()`, tips, both grids, segment store, coverage,
  `remap(W', H')`. No DOM.
- `cycle.ts` — phase machine and thaw front.
- `backdrop.ts` — seeded bokeh layout (pure) + bake into a canvas.
- `render.ts` — frost layer, fog derivation, thaw redraw, composite.
- `schema.ts`, `presets.ts`, `meta.ts`, `index.ts`.

## Tests that matter

- Same seed + fixed ticks → identical segments; different seeds differ; 60 Hz vs 144 Hz `dt`
  partitions → identical (the fixed-timestep contract).
- **A lone edge stem reaches ≥ 80% of its length** (the self-collision regression), and a stem
  aimed at another family's ice stops at it.
- Coverage never exceeds `cap` by more than one tick's growth; spawning is zero at `cap`.
- Thaw: the kept set shrinks monotonically and is exactly `key < front`; at the end it is empty.
- Remap keeps every segment inside the new bounds and an edge stem's root on the edge.
- Reduced motion: setup returns a held, grown pane within a bounded tick count.
- Mutation-check each threshold test (CLAUDE.md: a threshold nobody tried to break guards nothing).

## Verify

Chrome at 1728×1080 and a gallery tile, side by side with the probe at the same seed: plumes,
needles, plain scene, thaw from the middle, fog density vs the mock, a fullscreen toggle mid-grow
(no restart), 120 fps through grow and thaw, console clean.

## Out of scope

Breath/wipe interaction (pointer), condensation droplets, a visible window frame. File as a
`future-diversion` follow-up if wanted.
