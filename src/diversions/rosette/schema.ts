import { z } from 'zod'
import type { ShapeName } from './types'

const hex6 = z.string().regex(/^#[0-9a-fA-F]{6}$/)

/** Copy counts a layer may draw from. A select over this list rather than a 3–32 slider: half a
 *  slider's positions would snap to a neighbour and do nothing. Default 5–24 is exactly the
 *  confirmed probe's list. */
export const COPY_OPTIONS = ['3', '4', '5', '6', '7', '8', '9', '10', '12', '14', '16', '18', '24', '28', '32'] as const

export const DEFAULT_PALETTE = ['#f2a7c3', '#c45a8f', '#7c3f9e', '#f7d9a8', '#e8708a', '#4b2a6e']
export const DEFAULT_BACKGROUND = '#0a0710'

/** Which shapes a new layer may pick. The three later shapes start off, so the default picture is
 *  the one the owner confirmed. `presets.ts` names this set 'Mixed'. */
export const DEFAULT_SHAPES = {
  petal: true, teardrop: true, spike: true, diamond: true, heart: true, flame: true,
  lancet: false, scallop: false, leaf: false,
}

/** Group key → shape name (group keys are lower-case so they stay unique URL keys). */
export const SHAPE_KEYS: Readonly<Record<keyof typeof DEFAULT_SHAPES, ShapeName>> = {
  petal: 'Petal', teardrop: 'Teardrop', spike: 'Spike', diamond: 'Diamond', heart: 'Heart',
  flame: 'Flame', lancet: 'Lancet', scallop: 'Scallop', leaf: 'Leaf',
}

const shapeToggle = (key: keyof typeof DEFAULT_SHAPES, help?: string) =>
  z.boolean().default(DEFAULT_SHAPES[key])
    .meta({ ui: 'toggle', label: SHAPE_KEYS[key], ...(help ? { help } : {}) })

const bounded = (min: number, max: number, def: number) =>
  z.number().min(min).max(max).default(def)

/** Layers of centre-anchored shapes. Enum values ARE the display strings (Segmented paints the
 *  value). Not annotated with an explicit ZodObject type: that erases `.shape.seed`. */
export const rosetteSchema = z.object({
  motion: z.enum(['Bloom', 'Settle', 'Breathe']).default('Bloom')
    .meta({ ui: 'segmented', label: 'Motion', options: ['Bloom', 'Settle', 'Breathe'],
            help: 'Bloom never stops: new layers keep growing out of the middle and fade at the edge. '
                + 'Settle grows a set out one layer at a time, holds it, dissolves it and starts again. '
                + 'Breathe holds one set whose layers slowly swell and shrink.' }),
  layers: z.number().int().min(3).max(16).default(8)
    .meta({ ui: 'slider', min: 3, max: 16, step: 1, label: 'Layers',
            help: 'How many rings of shapes are stacked at once.' }),
  tempo: bounded(0.25, 3, 1)
    .meta({ ui: 'slider', min: 0.25, max: 3, step: 0.05, label: 'Tempo',
            help: 'Speeds up or slows down everything: growth, fading and spin together.' }),
  spin: bounded(0, 3, 1)
    .meta({ ui: 'slider', min: 0, max: 3, step: 0.05, label: 'Spin',
            help: 'How fast the layers turn. Neighbouring layers turn opposite ways; 0 holds them still.' }),

  // ─── Shape ────────────────────────────────────────────────────────────────
  shapes: z.object({
    petal: shapeToggle('petal'),
    teardrop: shapeToggle('teardrop'),
    spike: shapeToggle('spike'),
    diamond: shapeToggle('diamond'),
    heart: shapeToggle('heart'),
    flame: shapeToggle('flame'),
    lancet: shapeToggle('lancet', 'A long, even-sided lens.'),
    scallop: shapeToggle('scallop', 'A fan whose tip is three rounded bumps.'),
    leaf: shapeToggle('leaf', 'A petal with a midrib line down its middle.'),
  }).default(DEFAULT_SHAPES)
    .meta({ section: 'Shape', ui: 'group', label: 'Shapes',
            help: 'Each new layer picks one of the shapes switched on. With none on, layers use Petal.' }),
  minCopies: z.enum(COPY_OPTIONS).default('5')
    .meta({ section: 'Shape', ui: 'select', label: 'Fewest copies', options: [...COPY_OPTIONS],
            help: 'The smallest number of copies a layer repeats its shape around the circle. '
                + 'Fewest and Most can be set in either order.' }),
  maxCopies: z.enum(COPY_OPTIONS).default('24')
    .meta({ section: 'Shape', ui: 'select', label: 'Most copies', options: [...COPY_OPTIONS],
            help: 'The largest number of copies in a layer. More copies make finer, denser rings.' }),
  width: bounded(0.4, 1.6, 1)
    .meta({ section: 'Shape', ui: 'slider', min: 0.4, max: 1.6, step: 0.05, label: 'Width',
            help: 'Relative width of each shape. 1 is the designed overlap; higher crowds the copies '
                + 'together, lower leaves dark gaps between them.' }),
  size: bounded(0.5, 1.2, 0.95)
    .meta({ section: 'Shape', ui: 'slider', min: 0.5, max: 1.2, step: 0.01, label: 'Size',
            help: 'How far the outermost layer reaches, as a share of half the shorter screen side. '
                + 'Above 1 the flower runs off the edges.' }),
  outline: z.boolean().default(true)
    .meta({ section: 'Shape', ui: 'toggle', label: 'Outlines',
            help: 'A thin light edge on every shape, so overlapping copies read clearly.' }),

  // ─── Timing ───────────────────────────────────────────────────────────────
  life: bounded(10, 120, 40)
    .meta({ section: 'Timing', ui: 'slider', min: 10, max: 120, step: 1, label: 'Layer life (s)',
            showWhen: { field: 'motion', equals: 'Bloom' },
            help: 'Seconds a layer takes from appearing at the centre to fading past the edge.' }),
  grow: bounded(1, 20, 6)
    .meta({ section: 'Timing', ui: 'slider', min: 1, max: 20, step: 0.5, label: 'Grow (s)',
            showWhen: { field: 'motion', equals: 'Settle' },
            help: 'Seconds each layer takes to grow out to its size.' }),
  stagger: bounded(0.5, 10, 3.2)
    .meta({ section: 'Timing', ui: 'slider', min: 0.5, max: 10, step: 0.1, label: 'Stagger (s)',
            showWhen: { field: 'motion', equals: 'Settle' },
            help: 'Seconds between one layer starting to grow and the next. Applies from the next set.' }),
  hold: bounded(0, 60, 14)
    .meta({ section: 'Timing', ui: 'slider', min: 0, max: 60, step: 1, label: 'Hold (s)',
            showWhen: { field: 'motion', equals: 'Settle' },
            help: 'Seconds the finished flower is held before it dissolves.' }),
  fade: bounded(1, 20, 4)
    .meta({ section: 'Timing', ui: 'slider', min: 1, max: 20, step: 0.5, label: 'Dissolve (s)',
            showWhen: { field: 'motion', equals: 'Settle' },
            help: 'Seconds the flower takes to fade before a new one starts.' }),

  // ─── Effects ──────────────────────────────────────────────────────────────
  effects: z.enum(['Off', 'Weather', 'Fixed']).default('Weather')
    .meta({ section: 'Effects', ui: 'segmented', label: 'Effects', options: ['Off', 'Weather', 'Fixed'],
            help: 'Weather slowly fades the effects below in and out on their own, a few at a time. '
                + 'Fixed holds every effect at its strength all the time. Off is the plain flower.' }),
  tracers: bounded(0, 1, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Tracers',
            help: 'Fading ghosts of each ring trail along its spin. 0 means it never appears. '
                + 'In Weather mode this is the most it reaches; pick Fixed to see it now.' }),
  fringe: bounded(0, 1, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Color fringe',
            help: 'A thin red and blue split at the edges, wider toward the outside. 0 means it never appears. '
                + 'In Weather mode this is the most it reaches; pick Fixed to see it now.' }),
  sheen: bounded(0, 1, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Oil-slick sheen',
            help: 'A faint rainbow film drifts over the shapes, like oil on water. 0 means it never appears. '
                + 'In Weather mode this is the most it reaches; pick Fixed to see it now.' }),
  moire: bounded(0, 1, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Moiré',
            help: 'Interference bands sweep through some of the rings. 0 means it never appears. '
                + 'In Weather mode this is the most it reaches; pick Fixed to see it now.' }),
  stream: bounded(0, 1, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Light stream',
            help: 'Light peels off the flower and flows outward in curling, colour-shifting wakes. 0 means it never appears. '
                + 'In Weather mode this is the most it reaches; pick Fixed to see it now.' }),
  glow: bounded(0, 1, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0, max: 1, step: 0.05, label: 'Glow',
            help: 'A soft halo bleeds into the gaps and lifts the colours. 0 means it never appears. '
                + 'In Weather mode this is the most it reaches; pick Fixed to see it now.' }),
  weatherPace: bounded(0.25, 3, 1)
    .meta({ section: 'Effects', ui: 'slider', min: 0.25, max: 3, step: 0.05, label: 'Weather pace',
            showWhen: { field: 'effects', equals: 'Weather' },
            help: 'How quickly effects come and go. Higher changes faster; lower lets each one '
                + 'linger.' }),
  mostAtOnce: z.number().int().min(1).max(6).default(3)
    .meta({ section: 'Effects', ui: 'slider', min: 1, max: 6, step: 1, label: 'Most at once',
            showWhen: { field: 'effects', equals: 'Weather' },
            help: 'The most effects the weather shows together. Lower keeps the flower clearer.' }),

  // ─── Color ────────────────────────────────────────────────────────────────
  palette: z.array(hex6).min(2).max(12).default(DEFAULT_PALETTE)
    .meta({ section: 'Color', ui: 'colorList', min: 2, max: 12, label: 'Palette',
            help: 'Layers take these colours in turn, so neighbouring layers always differ. '
                + 'Each shape is darkest at the centre and full colour at its tip.' }),
  background: hex6.default(DEFAULT_BACKGROUND)
    .meta({ section: 'Color', ui: 'color', label: 'Background' }),

  // ─── Advanced ─────────────────────────────────────────────────────────────
  seed: z.number().int().default(1)
    .meta({ section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true,
            randomizeOnFreshLoad: true,
            help: 'Fixes the run. Left alone, every visit grows a different flower.' }),
})

export type RosetteConfig = z.infer<typeof rosetteSchema>

/** The shapes switched on, in library order. */
export function enabledShapes(cfg: RosetteConfig): ShapeName[] {
  return (Object.keys(SHAPE_KEYS) as (keyof typeof SHAPE_KEYS)[])
    .filter((k) => cfg.shapes[k])
    .map((k) => SHAPE_KEYS[k])
}
