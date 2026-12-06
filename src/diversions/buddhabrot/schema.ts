import { z } from 'zod'
import type { ToneParams } from './tonemap'

const hex6 = z.string().regex(/^#[0-9a-fA-F]{6}$/)

/** Slider bounds, shared with pace.ts and the tests so the meta and the Zod bounds
 *  cannot drift apart (#304). */
export const BOUNDS = {
  gamma: { min: 0.2, max: 1.5, step: 0.05 },
  blackPoint: { min: 0, max: 0.95, step: 0.05 },
  brightness: { min: 0.5, max: 2, step: 0.05 },
  reveal: { min: 0.5, max: 20, step: 0.5 },
  cycle: { min: 2, max: 60, step: 1 },
  longOrbit: { min: 500, max: 20000, step: 100 },
  midOrbit: { min: 50, max: 5000, step: 10 },
  shortOrbit: { min: 5, max: 500, step: 5 },
} as const

/** Palette length bounds (colorList; meta min/max must equal these, #304). */
export const PALETTE_MIN = 2
export const PALETTE_MAX = 8

/** Pure RGB reproduces the probe's Nebulabrot exactly. `presets.ts` names this
 *  (with the rest of the colour keys) 'Nebula' so the group opens on a name (#311). */
export const DEFAULT_BAND_COLORS = { longColor: '#ff0000', midColor: '#00ff00', shortColor: '#0000ff' }

/** The probe's ember ramp, dark to bright. Its first stop is the background. */
export const EMBER_STOPS = ['#050507', '#3c0c14', '#aa3214', '#f09632', '#fff0c8']

export const DEFAULT_BACKGROUND = '#050507'

const MOTIONS = ['Still', 'Drift', 'Turn'] as const
const COLOR_MODES = ['Nebula', 'Ramp'] as const

const num = (b: { min: number; max: number }) => z.number().min(b.min).max(b.max)

/** The Buddhabrot / Nebulabrot as a paced exposure.
 *
 *  Enum literals are capitalised (Seashell's canon): Segmented paints the enum value
 *  itself as the button text, and its options must mirror the enum exactly
 *  (diversionMeta.test.ts). `ToneParams` and the pace helpers use the same literals.
 *
 *  Not annotated with an explicit ZodObject type: that erases `.shape` and degrades
 *  `z.infer` (seashell precedent). */
export const buddhabrotSchema = z.object({
  // ─── Color ────────────────────────────────────────────────────────────────
  colorMode: z.enum(COLOR_MODES).default('Nebula')
    .meta({ section: 'Color', ui: 'segmented', label: 'Color mode', options: [...COLOR_MODES],
            help: 'Nebula: each orbit length gets its own colour and they add up, the classic '
                + 'Nebulabrot. Ramp: one density image painted through the Palette, dark to bright.' }),
  bandColors: z.object({
    longColor: hex6.default(DEFAULT_BAND_COLORS.longColor)
      .meta({ ui: 'color', label: 'Long orbits',
              help: 'Points that take the longest to escape — the fine filaments inside the figure.' }),
    midColor: hex6.default(DEFAULT_BAND_COLORS.midColor)
      .meta({ ui: 'color', label: 'Middle orbits' }),
    shortColor: hex6.default(DEFAULT_BAND_COLORS.shortColor)
      .meta({ ui: 'color', label: 'Short orbits',
              help: 'Points that escape quickly — the soft outer haze.' }),
  }).default(DEFAULT_BAND_COLORS)
    .meta({ section: 'Color', ui: 'group', label: 'Band colors',
            showWhen: { field: 'colorMode', equals: 'Nebula' } }),
  palette: z.array(hex6).min(PALETTE_MIN).max(PALETTE_MAX).default([...EMBER_STOPS])
    .meta({ section: 'Color', ui: 'colorList', label: 'Palette', min: PALETTE_MIN, max: PALETTE_MAX,
            showWhen: { field: 'colorMode', equals: 'Ramp' },
            help: 'Dark to bright: the first colour paints the faintest density, the last the densest.' }),
  background: hex6.default(DEFAULT_BACKGROUND)
    .meta({ section: 'Color', ui: 'color', label: 'Background' }),

  // ─── Tone ─────────────────────────────────────────────────────────────────
  gamma: num(BOUNDS.gamma).default(0.5)
    .meta({ section: 'Tone', ui: 'slider', ...BOUNDS.gamma, label: 'Gamma',
            help: 'Lower lifts the faint haze; higher keeps only the dense core bright.' }),
  blackPoint: num(BOUNDS.blackPoint).default(0.6)
    .meta({ section: 'Tone', ui: 'slider', ...BOUNDS.blackPoint, label: 'Black point',
            help: 'The density quantile shown as black — lifts the figure off the haze.' }),
  brightness: num(BOUNDS.brightness).default(1)
    .meta({ section: 'Tone', ui: 'slider', ...BOUNDS.brightness, label: 'Brightness' }),
  develop: z.boolean().default(true)
    .meta({ section: 'Tone', ui: 'toggle', label: 'Develop',
            help: 'On: the picture brightens as it fills, like a photograph developing. Off: it is '
                + 'auto-exposed from the start, so grain sharpens out of static.' }),

  // ─── Exposure ─────────────────────────────────────────────────────────────
  reveal: num(BOUNDS.reveal).default(3)
    .meta({ section: 'Exposure', ui: 'slider', ...BOUNDS.reveal, label: 'Reveal (minutes)',
            help: 'How long the figure takes to come up crisp. A target pace: a slow device or very '
                + 'long orbits stretch it.' }),
  cycle: num(BOUNDS.cycle).default(10)
    .meta({ section: 'Exposure', ui: 'slider', ...BOUNDS.cycle, maxLabel: '∞', label: 'Cycle (minutes)',
            help: 'Minutes before the picture dissolves into a fresh exposure. At ∞ it refines '
                + 'forever. Never shorter than Reveal + 1 minute, so every exposure gets to finish.' }),

  // ─── Motion ───────────────────────────────────────────────────────────────
  motion: z.enum(MOTIONS).default('Drift')
    .meta({ section: 'Motion', ui: 'segmented', label: 'Motion', options: [...MOTIONS],
            help: 'Still holds the figure. Drift sways and breathes it gently. Turn rotates it once '
                + 'every 20 minutes. Switching eases over, never snaps.' }),

  // ─── Orbits ───────────────────────────────────────────────────────────────
  longOrbit: num(BOUNDS.longOrbit).default(5000)
    .meta({ section: 'Orbits', ui: 'slider', ...BOUNDS.longOrbit, label: 'Long orbit length',
            help: 'The longest escape counted in the long band. Longer finds finer filaments but '
                + 'fills more slowly. Starts a new exposure.' }),
  midOrbit: num(BOUNDS.midOrbit).default(500)
    .meta({ section: 'Orbits', ui: 'slider', ...BOUNDS.midOrbit, label: 'Middle orbit length',
            help: 'The longest escape counted in the middle band. Starts a new exposure.' }),
  shortOrbit: num(BOUNDS.shortOrbit).default(50)
    .meta({ section: 'Orbits', ui: 'slider', ...BOUNDS.shortOrbit, label: 'Short orbit length',
            help: 'The longest escape counted in the short band — the haze. The three are sorted, '
                + 'so crossing them never empties a band. Starts a new exposure.' }),

  // ─── Advanced ─────────────────────────────────────────────────────────────
  seed: z.number().int().default(1)
    .meta({ section: 'Advanced', ui: 'number', label: 'Seed', collapsed: true,
            randomizeOnFreshLoad: true,
            help: 'Fixes every exposure in the run. Left alone, every visit samples afresh.' }),
})

export type BuddhabrotConfig = z.infer<typeof buddhabrotSchema>
export type Motion = BuddhabrotConfig['motion']

/** The tone map's slice of the config, with `bandColors` flattened. */
export function toneParams(cfg: BuddhabrotConfig): ToneParams {
  return {
    colorMode: cfg.colorMode,
    longColor: cfg.bandColors.longColor,
    midColor: cfg.bandColors.midColor,
    shortColor: cfg.bandColors.shortColor,
    palette: cfg.palette,
    background: cfg.background,
    gamma: cfg.gamma,
    blackPoint: cfg.blackPoint,
    brightness: cfg.brightness,
    develop: cfg.develop,
  }
}
