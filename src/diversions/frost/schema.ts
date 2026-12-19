import { z } from 'zod'

/** Needles reach full density here; growth.ts clamps to it (owner call 2026-12-18). */
export const NEEDLE_BRANCH_MAX = 1.3

const hex6 = z.string().regex(/^#[0-9a-fA-F]{6}$/)

export const DEFAULT_PALETTE = ['#ffb060', '#ffdea0', '#78aaff']

/** Frost growing on a cold window pane (#344). Enum values ARE the display strings. */
export const frostSchema = z.object({
  shape: z.enum(['Plumes', 'Needles']).default('Plumes')
    .meta({ ui: 'segmented', label: 'Shape', options: ['Plumes', 'Needles'],
            help: 'Plumes: soft curving ferns. Needles: straight crystal spines branching at 60°. '
                + 'Changing it starts a new night.' }),
  scene: z.enum(['Night window', 'Plain']).default('Night window')
    .meta({ ui: 'segmented', label: 'Scene', options: ['Night window', 'Plain'],
            help: 'Night window: blurred streetlights beyond the glass. Plain: a dark ground.' }),
  speed: z.number().min(0.25).max(4).default(1)
    .meta({ ui: 'slider', min: 0.25, max: 4, step: 0.05, label: 'Growth speed' }),
  branch: z.number().min(0.3).max(2).default(1)
    .meta({ ui: 'slider', min: 0.3, max: 2, step: 0.05, label: 'Branchiness',
            help: `How densely side-branches feather each stem. Needles reach full density at ${NEEDLE_BRANCH_MAX}.` }),
  cap: z.number().min(0.3).max(0.95).default(0.8)
    .meta({ ui: 'slider', min: 0.3, max: 0.95, step: 0.01, label: 'Frost depth',
            help: 'How far the frost reaches in from the frame: low leaves a thin rim (the dust-speck stars '
                + 'stay), high sends long plumes toward the middle. It also caps how much of the pane may '
                + 'be covered.' }),
  aniso: z.number().min(0).max(1).default(0.5)
    .meta({ ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Crystal pull',
            showWhen: { field: 'shape', equals: 'Plumes' },
            help: 'How strongly plumes are pulled to the six directions of an ice crystal. '
                + '0 wanders freely, 1 grows ruler-straight.' }),
  specks: z.number().int().min(0).max(12).default(5)
    .meta({ ui: 'slider', min: 0, max: 12, step: 1, label: 'Dust specks',
            help: 'Specks of dust on the glass that seed six-armed stars. Applies from the next night.' }),

  // ─── Cycle ────────────────────────────────────────────────────────────────
  hold: z.number().min(0).max(120).default(25)
    .meta({ section: 'Cycle', ui: 'slider', min: 0, max: 120, step: 1, label: 'Hold (s)',
            help: 'How long the finished frost stays before the room warms.' }),
  thaw: z.number().min(15).max(180).default(45)
    .meta({ section: 'Cycle', ui: 'slider', min: 15, max: 180, step: 1, label: 'Thaw (s)',
            help: 'How long the frost takes to retreat to the frame.' }),

  // ─── Color ────────────────────────────────────────────────────────────────
  colors: z.object({
    frost: hex6.default('#e8f4ff').meta({ ui: 'color', label: 'Colour' }),
  }).default({ frost: '#e8f4ff' })
    .meta({ section: 'Color', ui: 'group', label: 'Ice' }),
  fog: z.number().min(0).max(2).default(1)
    .meta({ section: 'Color', ui: 'slider', min: 0, max: 2, step: 0.05, label: 'Fog',
            help: 'The frosted haze the ice leaves on the glass, softening what lies beyond.' }),
  lights: z.number().min(0).max(2).default(1)
    .meta({ section: 'Color', ui: 'slider', min: 0, max: 2, step: 0.05, label: 'Lights',
            showWhen: { field: 'scene', equals: 'Night window' },
            help: 'How many out-of-focus lights glow beyond the window.' }),
  palette: z.array(hex6).min(1).max(8).default(DEFAULT_PALETTE)
    .meta({ section: 'Color', ui: 'colorList', min: 1, max: 8, label: 'Palette',
            help: 'Colours of the lights beyond the glass. The first is the most common.' }),
  background: hex6.default('#0b1634')
    .meta({ section: 'Color', ui: 'color', label: 'Background',
            help: 'The night sky at the top of the window. The plain ground is a darker shade of it.' }),

  // ─── Advanced ─────────────────────────────────────────────────────────────
  seed: z.number().int().default(1)
    .meta({ section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true,
            randomizeOnFreshLoad: true,
            help: 'Fixes the run. Left alone, every visit is a new night.' }),
})

export type FrostConfig = z.infer<typeof frostSchema>
