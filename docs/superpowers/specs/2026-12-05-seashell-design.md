# 🐚 Seashell — design (#359)

**Date:** 2026-12-05 · **Status:** approved by the owner in brainstorm; amended by plan Revision 2 (Oliva only) · **Slug:** `seashell`

## 🎯 Intent

Nature's own slow printer. A mollusc lays its pigment down one thin line at a time at the
growing lip of its shell; Meinhardt & Klingler (1987) showed that a 1-D activator–inhibitor
system running along that lip reproduces the real patterns — *Oliva porphyria*'s nested
triangles, *Conus textile*'s tents. The piece shows that process happening, on a shell that
grows forever.

What makes it worth watching (owner pick, 2026-12-05, after comparing two probes side by
side): **a top-down logarithmic spiral**, new pattern landing only at the open lip while
everything already grown stays still, and the view zooming out at exactly the shell's own
growth rate — so the piece **never resets, never wipes, never scrolls**. A log spiral is
invariant under scale+rotation, which is what makes the endless zoom seamless.

Distinct from the gallery: `grayscott` is 2-D reaction–diffusion; nothing here runs the 1-D
activator–inhibitor family, and nothing uses the scroll-is-time "history ribbon" idea
wrapped onto a growth form (`grep` of `docs/gallery.md` for shell/Meinhardt: zero hits).

## ✅ Goals / 🚫 non-goals / ☠️ anti-goals

- **Goal:** the shipped default reads as a nautilus-like shell whose rim is visibly
  *printing* a recognisable Meinhardt pattern, calm enough to leave on.
- **Goal:** every species preset reproduces a **published** Meinhardt figure.
- **Non-goal:** 3-D shell geometry, lighting, or a turning 3-D object (considered and
  dropped — the growing edge is hidden half the time and the motion becomes the turn, not
  the print).
- **Non-goal:** anatomical shell shape per species. *Oliva* and *Conus* are not
  planispiral; the spiral is a borrowed frame, the **patterns** are what stay true.
- **Anti-goal:** a pattern parameter set invented or tuned by eye and labelled with a
  species name. If a species can't be sourced and reproduced, it doesn't ship.
- **Anti-goal:** any visible reset, cut, or wipe in the default view.

## 🧭 Owner decisions (2026-12-05)

| Decision | Owner's call |
|---|---|
| Composition | **Spiral** (over flat strip and turning 3-D shell) |
| Configurability | **"If something can be configured, it should be"** — every viable alternative ships as a setting; the defaults below are the landing look |
| Defaults | approved as listed in the next table |

## ⚙️ Settings (schema) — all live-editable unless noted

| Field | Label | UI | Options / range | Default | Section |
|---|---|---|---|---|---|
| `view` | View | segmented | `Spiral` · `Flat strip` | **Spiral** | — |
| `motion` | Motion | segmented | `Lip sweeps` · `Shell turns` | **Lip sweeps** | — (`showWhen view=Spiral`) |
| `turnSeconds` | Seconds per turn | slider | 30–600 | **100** | — |
| `whorl` | Whorl growth | slider | ×2–×8 per turn | **×4** | Shape (`showWhen view=Spiral`) |
| `suture` | Suture line | toggle | — | **on** | Shape (`showWhen view=Spiral`) |
| `colors` group | Shell / Pigment / Background | color ×3 | — | cream `#eee2ce` / brown `#783214` / near-black `#0b0a09` | Color |
| `cells` | Lip cells | segmented | `120` · `240` · `480` (a string enum) | 240 | Advanced (**restarts**) |
| `seed` | Seed | number | canon | random per visit | Advanced, collapsed |

Help text is required on `whorl`, `suture`, `cells` (*how many features fit across the lip — not sharpness*).

**Owner, 2026-12-05: Oliva only.** `species`/`driftTurns` were dropped when sourcing beyond
*Oliva* failed; Drift is a follow-up issue, gated on a source that shares *Oliva*'s equation form.
Presets: a **`Palette`** group (canon) of 3–5 shell colourways.

## 🧪 The model (source of truth)

Meinhardt's own BASIC, *"A Simple Basic Program to simulate the Patterns on Oliva
Porphyria"*, published at
https://www.bio.mpg.de/270405/a-simple-basic-program-to-simulate-the-patterns-on-oliva-porphyria
(Meinhardt & Klingler 1987, J. theor. Biol. 126, 63–69). Ported line for line in
`docs/mockups/2026-12-05-seashell-flat-probe.html`; its output matches the published figure
(nested triangles, zig-zag lines, occasional large empty tents — capture
`docs/mockups/2026-12-05-seashell-flat.png`).

- Activator `a`, inhibitor `b`, global hormone `c` along `KX` lip cells; impermeable ends.
- Published constants: `DA .015, RA .1, SA .25, DB 0, RB .014, SB .1, RC .1`; per-cell
  autocatalysis fluctuation `zx = RA·(0.96 + 0.08·rnd)`; `b₀ = .1`, `c₀ = .5`; ~30
  initially active cells spaced `10 + 100·rnd`.
- **`KP = 12` iterations per drawn row**; pigment where `a > 0.5`.
- All `rnd` comes from `mulberry32(seed)` (`framework/rng.ts`), never `Math.random`.

### Species beyond *Oliva* — deferred (owner, 2026-12-05: Oliva only)

Only *Oliva porphyria* is verified today. Each further species needs its equations and
constants **taken from a Meinhardt source** (the book *The Algorithmic Beauty of Sea
Shells*, its accompanying programs, or the 1987/1995 papers) and a capture that matches
the corresponding published figure. Target list, in order of payoff: *Conus textile*
(tents), a parallel-stripes species, an oblique-lines species. Ship whatever verifies;
**Drift with only one verified species is not a valid release** — if fewer than two
verify, the `species` field and `driftTurns` are dropped from the schema and that is
reported to the owner rather than papered over.

If the species need different equation forms, the simulation is one **superset model**
whose species are parameter points (Meinhardt's general shell program works this way) —
so Drift is a parameter switch, never a cross-fade.

### Drift — deferred with the species above (kept as the design for the follow-up)

Every `driftTurns` turns, pick the next species from the seeded stream (never the current
one) and switch the model's parameters in place. The running state is **not** reset: the
pattern reorganises on its own over the next rows, which reads as a growth change, the way
real shells show bands. The coil therefore carries a history — old species on the inner
whorls, new at the rim.

## 🌀 Geometry (from the spiral probe, `docs/mockups/2026-12-05-seashell-spiral-probe.html`)

- Log spiral, rim radius `R(θ) = R₀·e^{kθ}`, `k = ln(whorl)/2π`. The lip at angle θ spans
  radially from the previous whorl `R(θ−2π)` (the suture) to `R(θ)`; lip cell `i`
  sits at fraction `u = i/KX` across that band.
- Row `n` is drawn at `θ = n·dθ`, with `ROWS_PER_TURN = round(2π·KX/(1−1/whorl))` so cells
  are near-square at the rim (240 cells, ×4 → 2011 rows/turn; at 100 s/turn that is ~20
  rows/s, ~240 sim iterations/s of 240 cells — trivial on CPU).
- **Render by inverse mapping** each screen pixel to (θ, u) → (row, cell). In log-polar
  screen coordinates the camera (scale + optional rotation) is a pure offset, so per-pixel
  `ln r` and `atan2` are precomputed once per resize. Probe formula:
  `L = ln(r/Rs)/k + θ_now`, `m = ceil((L−φ)/2π)`, `θ = φ + 2πm`,
  `u = (e^{k(L−θ)} − 1/whorl)/(1 − 1/whorl)`.
- **Camera:** screen radius `Rs` always equals `R(θ_now)`, so the rim holds its size.
  `motion = Lip sweeps`: shell orientation fixed, lip angle advances. `Shell turns`:
  rotate by `θ_now` so the lip stays put. `θ_now` interpolates sub-row so the zoom is
  smooth between rows.
- History: a ring buffer sized so its oldest row lies inside the centre fade at the
  smallest whorl (see plan Task 2, `capacityFor`); rows older than the ring or never written
  render as the shadowed centre tone, and the fade's inner edge tracks the oldest written row. The tight centre fades into
  that tone (not into the background — the probe's first fade to black read as a hole).
- Antialiasing: 2×2 supersampling removed the stair-stepping in the probe; the shipped
  renderer needs an equivalent.
- **Warm-up:** simulate the visible turns at setup, sliced by a per-frame work budget, so the
  piece opens on a whole shell after a few frames rather than a seed.

### Flat strip view

The same history drawn as rows, newest at the top edge, scrolling down; cells span the
canvas width.

## 🖥️ Renderer — builder's call, with the measured constraint

The probe draws on CPU: 760² px with 2×2 AA costs **14.4 ms/frame** in Chrome (4.0 ms
without AA). Fullscreen at device pixels is ~10× the pixels, so the shipped piece should be
**`kind: 'webgl'`**: history as an `R8` texture (`KX × rows`, ring-indexed), the inverse
mapping in a fragment shader, sim on CPU uploading one row per step. Keep `θ_now` and row
indices **relative to the newest row** in the shader — absolute θ grows without bound and
float32 loses it within hours.

## 🔒 Constraints & conventions

- Framework `dt`/`t` are **milliseconds** (CLAUDE.md); integrate a sim-row accumulator
  from `dt`, never from `t × rate`.
- `turnSeconds`, `motion`, `view`, colours, `suture`: live via
  `update()` (no history loss). `whorl`: live — it re-maps existing history (the shell
  reshapes); acceptable. `cells`: structural → return false (rebuild + warm-up).
- `seed` canon (`randomizeOnFreshLoad`, Advanced, collapsed).
- Gallery tile: spiral at tile size must still read as a shell — check at 300 px.

## 🔨 Left to the builder

Exact WebGL structure, AA method, palette preset list, the per-species sourcing, row
ring-buffer size, and test design (mutation-checked; the model port gets a golden-vector
test against the BASIC so a transposed term fails).
