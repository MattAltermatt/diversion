import { z } from 'zod'
import { CELL_OPTIONS, TURN_SECONDS_MAX, TURN_SECONDS_MIN, WHORL_MAX, WHORL_MIN } from './constants'

const hex6 = z.string().regex(/^#[0-9a-fA-F]{6}$/)

/** The default colourway. `presets.ts` names it ('Porphyry') so the Palette group opens on
 *  a name rather than "Custom" (#311) — keep the two byte-identical. */
export const DEFAULT_COLORS = { shell: '#eee2ce', pigment: '#783214', background: '#0b0a09' }

/** Meinhardt's Oliva porphyria lip model, drawn onto a growing log spiral.
 *
 *  Enum values ARE the display strings, and `showWhen.equals` names them exactly
 *  (ablation precedent). `cells` is a string enum, not a number, because a slider over a
 *  structural key restarts the shell on every drag tick; call sites convert with `Number()`.
 *
 *  Deliberately NOT annotated with an explicit `: z.ZodObject<…>`: a literal annotation
 *  erases `.shape.seed`'s type and degrades `z.infer`. */
export const seashellSchema = z.object({
  view: z.enum(['Spiral', 'Flat strip']).default('Spiral')
    .meta({ ui: 'segmented', label: 'View', options: ['Spiral', 'Flat strip'],
            help: 'Spiral wraps the lip\'s history onto a growing shell. Flat strip unrolls the same '
                + 'history into a straight band, newest row at the edge, the way the pattern is printed '
                + 'in Meinhardt\'s figures.' }),
  motion: z.enum(['Lip sweeps', 'Shell turns']).default('Lip sweeps')
    .meta({ ui: 'segmented', label: 'Motion', options: ['Lip sweeps', 'Shell turns'],
            showWhen: { field: 'view', equals: 'Spiral' },
            help: 'What stays still. Lip sweeps holds the shell and lets the growing edge travel '
                + 'around it; Shell turns holds the growing edge in place and turns the shell under it.' }),
  turnSeconds: z.number().min(TURN_SECONDS_MIN).max(TURN_SECONDS_MAX).default(100)
    .meta({ ui: 'slider', min: TURN_SECONDS_MIN, max: TURN_SECONDS_MAX, step: 1,
            label: 'Seconds per turn',
            help: 'How long the lip takes to lay down one full turn of shell (in Flat strip: how fast '
                + 'the strip scrolls). The pattern itself is '
                + 'the same at any pace; this only sets how fast you watch it being made. At a wide '
                + 'whorl the view is held to a calm zoom, so the fastest turns there are a little '
                + 'slower than the number says.' }),

  // ─── Shape ────────────────────────────────────────────────────────────────
  whorl: z.number().min(WHORL_MIN).max(WHORL_MAX).default(4)
    .meta({ section: 'Shape', ui: 'slider', min: WHORL_MIN, max: WHORL_MAX, step: 0.1,
            label: 'Whorl growth', showWhen: { field: 'view', equals: 'Spiral' },
            help: 'How many times wider the shell gets in one turn. Low values coil tightly with many '
                + 'turns in view; high values flare open like a cone shell, showing fewer, wider turns.' }),
  suture: z.boolean().default(true)
    .meta({ section: 'Shape', ui: 'toggle', label: 'Suture line',
            showWhen: { field: 'view', equals: 'Spiral' },
            help: 'Draws the seam where each turn of the shell meets the turn before it. Off, the '
                + 'turns run into each other and the pattern reads as one continuous surface.' }),

  // ─── Color ────────────────────────────────────────────────────────────────
  colors: z.object({
    shell: hex6.default(DEFAULT_COLORS.shell)
      .meta({ ui: 'color', label: 'Shell',
              help: 'The unpigmented shell. The suture and the shadowed centre are derived from it — '
                  + 'darker for a light shell, lighter for a dark one.' }),
    pigment: hex6.default(DEFAULT_COLORS.pigment)
      .meta({ ui: 'color', label: 'Pigment',
              help: 'The colour the lip deposits where the activator fires — the triangles and lines.' }),
    background: hex6.default(DEFAULT_COLORS.background)
      .meta({ ui: 'color', label: 'Background' }),
  }).default(DEFAULT_COLORS)
    .meta({ section: 'Color', ui: 'group', label: 'Shell & pigment' }),

  // ─── Advanced ─────────────────────────────────────────────────────────────
  cells: z.enum(CELL_OPTIONS).default('240')
    .meta({ section: 'Advanced', ui: 'segmented', label: 'Lip cells', options: [...CELL_OPTIONS],
            help: 'How many pattern features fit across the lip — not sharpness. Restarts the shell.' }),
  seed: z.number().int().default(1)
    .meta({ section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true,
            randomizeOnFreshLoad: true,
            help: 'Fixes the run. Left alone, every visit grows a new shell.' }),
})

export type SeashellConfig = z.infer<typeof seashellSchema>
