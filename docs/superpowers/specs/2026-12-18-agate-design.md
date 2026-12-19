# Agate — design (#343)

🗓️ 2026-12-18 · status: approved look, ready to plan

💎 **What it is.** A polished slice of stone lying on velvet. Inside a rind of dark host rock is
an irregular cavity, and the cavity fills from its wall inward, band after band, each band
following the wall's shape. The bands keep its sharp corners the way fortification agate does,
and they wander together a little. Here and there an "eye" sits on the wall, and the bands bulge
around it in rings. When there is room left at the centre it finishes as druzy quartz: small
faceted crystals that catch the light. The stone holds, fades, and a new one begins, usually in
a different colour family.

**Confirmed mock:** [`docs/mockups/2026-12-18-agate-probe.html`](../../mockups/2026-12-18-agate-probe.html)
(capture: `2026-12-18-agate-probe.png`, `?seed=11&palette=carnelian&warp=170`). Owner confirmed
the picture on 2026-12-18 ("That's the picture"). The owner asked for the most pleasing look as
the default, with every alternative kept as a setting.

## Mechanism (as proven in the probe)

**Stone geometry**, per stone from `mulberry32(seed + stone·104729)`:
- centre jittered ±2.5% of the view; `R = 0.43·min(w,h)`; random rotation and aspect
  `ax ∈ [0.85, 1.2]`, `ay = 1/ax`;
- outer edge `r_o(θ) = 1 + Σ_{k=2..6} a_k cos(kθ + p_k)`, amplitudes `0.12·U(−½,½)/(k−1)`, plus
  a little fbm;
- cavity wall `r_c(θ) = (1 − rind)·0.92·(1 + Σ a'_k cos(kθ + p'_k))`, amplitudes `0.42·U(−½,½)/(k−1)`,
  with `rind ∈ [0.12, 0.20]`. A pixel is in the cavity when `r < min(r_c, r_o − 0.04)`.

**Depth field.** The exact Euclidean distance from each cavity pixel to the nearest non-cavity
pixel (Felzenszwalb–Huttenlocher two-pass EDT). This is what keeps the corners sharp.

**Eyes.** `round(eyes·U(0.4, 1.6))` point sources, each at a cavity pixel whose depth is between
6 and 14, with radius 4–14. They are smooth-min'd into the field (`k = 8`), giving
`d_eff = smin(D, |p − c| − r)`. Fill order uses `max(0, d_eff + wobble)`. Colour uses
`|d_eff| + wobble`, so an eye reads as a ringed bullseye. (Coloured by `max(0, d)`, the probe's
first eyes were white blobs.)

**Wobble.** `wobble·7·fbm(p·0.012)·min(1, D/24)`: a coherent band wander that dies out at the
wall, so the first band still hugs it.

**Band table** along depth, at 4 samples per px. Each band's thickness random-walks
(55% thin: 1–4 px; otherwise 4–16 px, times `bands`). Its colour random-walks around the family
(a step of ±1 half the time), and 18% of thin laminae are milky white chalcedony. Lightness
alternates on thin bands, every band carries a small internal gradient and fine striations
(`1 + 0.04·sin(4.8·d)`), and the inner bands get a little more translucent. The table is
box-blurred over ±3 samples (a 0.75 px blend).

**Quartz core.** Depth past `core·maxK` (default: the deepest ~20%) becomes druzy quartz:
Worley cells on **one** 7 px lattice per stone (a per-pixel cell size scrambled the probe's first
version into scribble), each lit as a four-faced pyramid from the upper left, with darker cell
edges, tinted 30% toward the family's second colour. Glints twinkle at random quartz points.

**Host rock and ground.** The rind is warm dark grey (`rind` colour) with fbm grain and a pale
crust where it meets the cavity (`r < 1.04·r_c`). The ground is `background` with faint grain.
A broad diagonal sheen lies over everything (the polish).

**Cycle.** fill (`fillSeconds`, front linear in depth) → hold (`hold` s) → fade (4 s) → the next stone.

## Changes from the probe

1. **WebGL (`kind: 'webgl'`).** The probe painted pixels into a CSS-resolution `ImageData` and
   upscaled it, so on a 2× display every edge was stair-stepped. The piece instead uploads the
   depth fields as **R16F** textures (`LINEAR` filtering; float32 is not filterable without an
   extension — soap-film's note) and draws in a fragment shader at device px:
   - the outline (`r_o`, `r_c`) is evaluated in the shader from uniform harmonics, so edges are
     crisp at any DPR;
   - the band colour is a texture lookup into the band table (RGBA8, width `ceil((maxK+2)·res)`
     with `res = min(4, 2048/(maxK+2))`, since WebGL2 only guarantees 2048 — seashell's note);
   - the **fill front is a uniform** (`key ≤ front`), so the fill costs nothing per frame and
     needs no deposit loop;
   - wobble, the core fraction, the fade and the glints are uniforms or shader math too.
   Fields are uploaded once per stone. Precedent: `src/diversions/soap-film/gl.ts` (an R16F field
   plus a LUT texture; `texImage2D`, never `texStorage2D`, because of the mock).
2. **Two fields, not one.** The probe baked the wobble into the key. The piece uploads
   `F1 = d_eff` (signed) and `F2 = D` (raw wall distance). The shader computes the wobble from
   `fbm(p)` and `min(1, F2/24)`, so the **wobble is a live slider**. Fill key: `max(0, F1 + w)`.
   Colour key: `|F1| + w`.
3. **The field is built in work-unit chunks.** The EDT plus field pass over a 1728×1080 CSS
   grid is a measurable stall (the plan measures it). The next stone's fields are built during
   the current stone's hold and fade, in row chunks budgeted in **work units** (rows), never in
   ms (a determinism hazard). They are uploaded at the swap. The first stone is built
   synchronously in `setup`, at a resolution capped so a gallery tile stays cheap.
4. **Fixed field resolution.** The fields are built at CSS px, capped to a 1.6 M-cell budget
   (the probe's `S`). The shader samples them in normalized coordinates, so a resize needs no
   rebuild: the stone is a picture, fitted to the view. Changing the aspect ratio letterboxes the
   stone; it is never stretched (the stone's frame is a square of side `min(w,h)` around the centre).

## Schema (canon #256)

| Field | ui | Default | Notes |
|---|---|---|---|
| `family` | select: Every stone, Blue lace, Carnelian, Moss, Fortification, Botswana, Custom | Every stone | *Every stone* draws a family per stone; live |
| `palette` | colorList `Palette` (2–8) | Blue lace's colours | `showWhen family = Custom`; section `Color` |
| `background` | color `Background` | `#0e0c12` | section `Color` |
| `rind` | color | `#3a322e` | the host rock; section `Color` |
| `fillSeconds` | slider 60–600 | 160 | Fill time; live |
| `hold` | slider 0–120 s | 30 | |
| `bands` | slider 0.4–2.5 | 1 | Band thickness; live (rebuilds the 1-D table only) |
| `wobble` | slider 0–2.5 | 1 | live (shader) |
| `core` | slider 0–0.5 | 0.2 | Crystal core: the fraction of the deepest fill that is quartz; 0 = solid; live |
| `eyes` | slider 0–6 | 2 | Average eyes per stone; **applies to the next stone** (the help says so) |
| `glints` | toggle | on | section `Advanced` |
| `seed` | number, pin-only | — | `Advanced`, collapsed |

Help on `family`, `core`, `eyes`, `wobble`, `bands`.

**Presets.** A Palette group would only wrap `family` (CLAUDE.md #363: a group earns its place by
patching several fields), so there is none. Agate joins the declared abstainers, as soap-film
does. A **`Stone`** group patches `bands`, `wobble`, `eyes`, `core`: **Agate** (= defaults),
**Fortification** (bands 0.7, wobble 0.4, eyes 1, core 0.15), **Geode** (core 0.45, eyes 0),
**Onyx** (bands 1.8, wobble 0.2, eyes 0, core 0). It opens on **Agate**.

`update()`: `seed` → false. Everything else is live. `eyes` is stored and used by the next build.

## Modules

- `stone.ts` — pure: geometry (harmonics), cavity mask, EDT, eyes, the F1/F2 fields, as a
  resumable chunked builder `buildStep(builder, rows)`.
- `bands.ts` — pure: band table from a family and `bands`; the family colour data.
- `gl.ts` — program, field textures (R16F), table texture, uniforms, draw, dispose.
- `schema.ts`, `presets.ts`, `meta.ts`, `index.ts`.

## Tests that matter

- EDT against a brute-force distance on small random masks (exact to 1e-6).
- The same seed builds identical fields; the chunked build equals the one-shot build bit for bit,
  whatever the chunk size.
- Eye bullseye: around an eye, the colour key rises away from the centre on both sides (rings,
  not a blob). This test catches the `max(0, d)` regression.
- The band table is deterministic, at most 2048 wide, every entry finite, and the white-lamina
  share falls between 0.1 and 0.3 over many stones.
- Quartz: the shader's Worley lattice is the same for every pixel (cell size is a constant
  uniform). Checked by a JS mirror of the GLSL function.
- `gl.test.ts` with `makeGLContext`: R16F + `texImage2D`, a draw within 5 frames, teardown frees
  everything.
- Mutation-check every threshold test.

## Verify

Chrome at 1728×1080 (dpr 2), compared with the probe at the same seed: edges crisp, bands match,
eyes ringed, quartz faceted with glints. Check every family, Custom, and a 300 px gallery tile.
120 fps through fill, hold and the stone swap (no hitch at the swap; record the longest frame).
The console must be clean, and a resize must not rebuild.

## Out of scope

A rotating 3-D geode, translucent backlighting (holding the slice up to a light), and plume or
moss inclusions. File these as a `future-diversion` follow-up if wanted.
