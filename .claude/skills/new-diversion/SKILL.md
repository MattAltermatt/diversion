---
name: new-diversion
description: Use when adding a new diversion (a screensaver-like generative-art piece) to this Diversion project — e.g. "add a diversion", "new diversion", "scaffold a <name> diversion", "add a flow-field-style piece", or starting any new entry under src/diversions/, or picking a `future-diversion` issue to brainstorm. Starts with a design phase gated on a runnable mock the owner confirms, then walks the fixed contract so the piece auto-registers and gets the config screen, URL-driven animation screen, pause/fps/fullscreen for free.
---

# Adding a new diversion

A diversion is a self-contained generative-art piece that plugs into the shared framework. You write a Zod schema + a draw lifecycle; the framework gives you the gallery tile, the config screen (form + live preview), the URL-driven full-screen animation screen, pause, tab-hidden auto-pause, an FPS readout, and fullscreen — for free. New folders under `src/diversions/<slug>/` are auto-discovered by the registry (Vite globs); there is no registration step — but since #288 a folder needs **both** `meta.ts` (identity, eager) and `index.ts` (code, lazily loaded). Miss `meta.ts` and the piece silently never appears.

Read `CLAUDE.md` and `src/framework/types.ts` before starting. Mirror the reference diversion `src/diversions/flow-field/` for the contract, and `src/diversions/seashell/` for the current schema canon.

**A new piece runs in three phases: design (step 0, mock-gated), build (steps 1–9), finish (step 10).** A piece doesn't get a scaffold until the owner has seen a working mock of it and confirmed the picture.

## Step 0 — Design (gated on the mock)

1. **Pick an idea** from GitHub Issues under the `future-diversion` label rather than scouting again. Read its look / mechanism / distinct-from sections. (For a port of an existing hack, also follow `port-xscreensaver` / `the-user-has-no-idea`.)
2. **Brainstorm the concept, not the knobs.** Ask the owner only about what the piece *is*. A choice between viable looks becomes a config field (see step 2), not a question.
3. **⛔ Mock — required gate (owner directive, 2026-12-05).** Build a runnable, self-contained HTML probe of the real mechanism (not a static drawing) and save it as `docs/mockups/YYYY-MM-DD-<slug>-probe.html`, plus a PNG capture, with a row in `docs/mockups/README.md`. Expose the candidate looks as URL params (Seashell's `?spin=1&whorl=…`) so the owner can A/B them live. Serve it, hand a clickable URL, and **wait for the owner to confirm the picture.** No spec, no plan and no `src/diversions/<slug>/` folder until then. If the owner asks for changes, revise the probe and ask again. Why: every recent piece that had a runnable mock (Seashell, Kolam, Lichen, Caustics, Soap Film, Parquet) settled its look before the plan existed. Pool Navy had none, and shipped with five open look/tuning issues (#412–#414, #416, #417).
4. **Spec + plan.** Write the spec (it cites the confirmed mock by path), then hand off to `build-this-out`, which owns the plan, its panel, execution and the code panel. Thresholds come from the probe's running code, not from prose.

## The five UX invariants (MUST — implement in the first pass)

1. **Readability is key.** 2. **Discoverable, not buried** — every param stays discoverable and carries help when its effect isn't obvious. Values needn't be on-screen 100% of the time: collapsible sections, subpanels, and `showWhen` mode-swaps are fine as long as the control is easy to find and its value returns when you open the section / switch the controlling field. 3. **Add inline help** when a param is confusing (`.meta({ help })`, persistent — not hover-only). 4. **Sliders only when bounds are defined** — `ui:'slider'` requires `min`+`max`; open-ended numbers use `ui:'number'`. 5. **Err toward more contrast.**

## Checklist

1. **Pick a slug + kind.** Kebab-case slug (folder name == `id`). `kind: '2d'` (Canvas 2D), `'webgl'` (WebGL2) or `'webgpu'` (see CLAUDE.md's WebGPU notes: shared device, ready-flag setup). Create `src/diversions/<slug>/`.

2. **Write the schema** (`schema.ts`) — one Zod object, one source of truth for the form, the URL codec, and the `Config` type. Every field carries `.meta({...})`:
   - `ui`: `'slider' | 'number' | 'segmented' | 'select' | 'toggle' | 'color' | 'colorList' | 'group' | 'matrix' | 'image' | 'hidden'` (`select` and `segmented` need `options`)
   - always `label`; add `help` when non-obvious
   - `'slider'` → also `min`, `max`, `step`; `'segmented'` → `options` (mirror the enum); `'group'` → nest a `z.object(...).default({...}).meta({ ui:'group', label })`
   - Every field needs a `.default(...)`. The URL codec encodes **every** field (a link is a full snapshot); only pin-only `seed` fields and `local: true` fields are left out.
   - **Schema canon (#256; only partly test-guarded — `presetSweep.test.ts` for named presets, `seedContract.test.ts` for pin-only seeds — so follow it by hand):** a palette that cycles many colours is one `ui:'colorList'` field labelled `'Palette'`; the ground is a `ui:'color'` field named `background`, labelled `'Background'`, with a dark default; colour controls go in section `'Color'`; the power-user tail goes in section `'Advanced'`, which starts collapsed. A colour/appearance preset axis is a `PresetGroup` labelled `'Palette'`, and every preset group must open on a **named** option at defaults (not "Custom"); `presetSweep.test.ts` checks this.
   - **If it can be configured, it should be** (owner directive, 2026-12-05). Any design call with viable alternatives — motion model, which pattern family, palette, loop behaviour, view — ships as a field (`segmented`/`select`/`toggle`/slider), plus a preset group where several fields combine into a named look. Pick a calm default; don't hard-code the alternative away, and in a brainstorm don't spend a question choosing between two knob values — ask only which is the *default* when that is a look call. Only single-answer facts get hard-coded.
   - Include a `seed` field if the piece is random, and make randomness **seeded** (see step 4) so the same seed reproduces the same look. The seed is **pin-only**: a shared link carries no seed, so each visit rolls a fresh world, while an explicit `?seed=N` reproduces one exactly (`seedContract.test.ts`).

   ```ts
   import { z } from 'zod'
   export const mySchema = z.object({
     count: z.number().int().min(10).max(5000).default(800)
       .meta({ ui: 'slider', min: 10, max: 5000, step: 10, label: 'Count' }),
     seed: z.number().int().default(1)
       .meta({ section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true,
               randomizeOnFreshLoad: true,
               help: 'Fixes the run. Left alone, every visit is a new one.' }),
   })
   export type MyConfig = z.infer<typeof mySchema>
   ```

3. **Write the simulation** in a framework-agnostic module (e.g. `myPiece.ts`) — pure functions that take a context + config + size and draw. Keep DOM/browser-instantiating imports out so it stays unit-testable. Drive motion by `dt` (ms) so speed is frame-rate independent.

4. **Seed your randomness.** Do NOT use global `Math.random()` — it breaks the "same seed → same pattern" promise. Use `mulberry32` (and `makeNoise3D`) from `src/framework/rng.ts`, the canonical home, seeded from `config.seed`. Never hand-roll a PRNG or a hash (CLAUDE.md: an arithmetic `>>` once halved a hash's range). If particles/agents respawn over time, they must respawn from the seeded stream too.

5. **Write `meta.ts`** — the gallery card + routing identity. **Required (#288):** the
   registry eager-globs `meta.ts` for identity and lazy-globs `index.ts` for code, so a
   folder without a `meta.ts` silently vanishes from the gallery and 404s its route —
   no type error, nothing thrown. `contract.test.ts` fails loudly if you forget it.

   ```ts
   import type { DiversionMeta } from '../../framework/types'

   export const meta = {
     id: 'my-slug',            // MUST equal the folder name — routing keys on it
     title: 'My Title',
     description: 'One-line gallery blurb.',
     kind: '2d',
   } as const satisfies DiversionMeta
   ```

   `as const satisfies` is load-bearing: it keeps `kind` at its literal type so
   `defineDiversion<typeof mySchema, State, '2d'>` still resolves the right context.
   Do **not** put `schema` here — it belongs with the code, and hoisting it into the
   eager half costs +142 kB gzipped in the entry chunk.

6. **Write `index.ts`** — the `Diversion<Config>` default export, spreading `...meta`:

   ```ts
   import type { Diversion, RenderContext, Size } from '../../framework/types'
   import { mySchema, type MyConfig } from './schema'
   import { meta } from './meta'

   const myDiversion: Diversion<MyConfig> = {
     ...meta,                 // never restate id/title/description/kind here
     schema: mySchema,
     setup(ctx, config, size) { /* build state, return it */ },
     frame(state, ctx, t, dt) { /* draw ONE frame — framework owns the loop */ },
     resize(state, size) { /* optional */ },
     teardown(state) { /* optional — free GPU/listeners; matters for a screensaver */ },
   }
   export default myDiversion
   ```

   - `frame` must NOT call `requestAnimationFrame` itself.
   - This is a **screensaver**: it runs unattended for a long time. Don't leak (allocate per-frame sparingly, free resources in `teardown`), and make sure `pause`/tab-hidden truly stops all work (the framework handles the loop; just don't spin your own timers).

7. **HiDPI is handled for you.** For `kind:'2d'` the framework scales the context by DPR and hands `setup`/`resize` **CSS-pixel** sizes — draw in CSS pixels, use `lineWidth ≈ 1`. For `kind:'webgl'` you get device pixels (for `gl.viewport`).

8. **Test** (`*.test.ts`, co-located, Vitest):
   - If random: a determinism test (same seed → identical initial state; different seed → different). See `flow-field/flowField.test.ts`.
   - Any pure helper (noise, math) gets a unit test.
   - Run `npx vitest run` (all green) and `npx tsc -b --noEmit` (clean).

9. **Verify in Chrome** (chrome-devtools MCP, never a built-in preview) on the dev server (`npm run dev`, port 5180):
   - Gallery tile previews live · config screen renders every control + expanded groups + inline help · editing updates the preview AND the URL · `/d/<slug>/play?...` reconstructs the look from the URL · fullscreen + pause work · console clean. `verify-diversion` walks this.
   - **It must look good**: verify the actual aesthetics at full size, not just that it renders. **Compare it against the confirmed mock from step 0**, side by side. A drift from the approved picture goes back to the owner, not into the ship.

10. **Finish — every piece, before it is called done.** Commit each logical unit on the
    `feature/...` branch as you go. Planning lives in GitHub Issues, not a changelog
    (this repo has no `CHANGELOG.md`/`ROADMAP.md` on purpose). Then:
    - **`docs/gallery.md` entry**, in registry order, in the same shape as its neighbours:
      title linked to the live play URL, `kind`, then what the piece does and the
      mechanism behind it, its main knobs and preset names, and the issue number.
      Bump the count in the file's title **and** README's `**N diversions**` line.
      `.claude/hooks/diversion-count-guard.sh` checks entries against folders and the
      README line, but not gallery.md's title.
    - **Shipped capture**: `docs/mockups/YYYY-MM-DD-<slug>-shipped.png` (or `.jpeg`) taken
      from the **Play** screen with a pinned `?seed=N`, at defaults or with every changed
      knob named in the caption, plus a row in
      `docs/mockups/README.md` stating the seed, the size, the fps and what is on screen.
      Check the caption against the pixels: a piece that draws in stages must be
      captured **complete** (Kolam's first capture was a mid-draw frame whose caption
      named features that were not drawn yet). Put it beside the step 0 mock for the
      owner.
    - **README credits** for anything ported or reimplemented (an xscreensaver hack,
      a Tarbell piece, a shader, a paper's model, bundled assets): name the author,
      link the source and its licence, and say clean-room vs port. Skip only for a
      wholly original mechanism.
    - **Follow-ups as issues** (`future-diversion` for more-species / v2 ideas, plain
      labels for defects and tuning), then **code panel** per `build-this-out`.
    - **Hand off:** `verify-diversion` for the Chrome pass and the owner's look,
      then `ship-diversion` to merge, deploy, validate live, and close the source
      issue with its evidence.
