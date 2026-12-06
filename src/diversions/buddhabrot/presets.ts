import type { PresetGroup, PresetOption } from '../../framework/types'
import {
  DEFAULT_BACKGROUND, DEFAULT_BAND_COLORS, EMBER_STOPS, type BuddhabrotConfig,
} from './schema'

/** One axis, so one group, labelled 'Palette' (canon #256). Every option patches the
 *  same four keys — `matchPresets` assumes equal key-sets, and spreads at the top level,
 *  so `bandColors` is always supplied whole. The first option IS the schema default, so
 *  the group opens on a name (#311). Ramp options start their palette on their own
 *  background: Ramp mixes `bg + (ramp(v) − bg)·v`, so the faint end fades into the ground.
 *  Ramps from the probe's ember / ice / mono, Moonlight cooled slightly. */
export const palettePresets: PresetOption<BuddhabrotConfig>[] = [
  { name: 'Nebula', patch: {
    colorMode: 'Nebula', bandColors: { ...DEFAULT_BAND_COLORS },
    palette: [...EMBER_STOPS], background: DEFAULT_BACKGROUND,
  } },
  { name: 'Ember', patch: {
    colorMode: 'Ramp', bandColors: { ...DEFAULT_BAND_COLORS },
    palette: [...EMBER_STOPS], background: DEFAULT_BACKGROUND,
  } },
  { name: 'Ice', patch: {
    colorMode: 'Ramp', bandColors: { ...DEFAULT_BAND_COLORS },
    palette: ['#04060a', '#0a1e46', '#286eaa', '#96d2f0', '#f5faff'], background: '#04060a',
  } },
  { name: 'Moonlight', patch: {
    colorMode: 'Ramp', bandColors: { ...DEFAULT_BAND_COLORS },
    palette: ['#06070a', '#343a4a', '#8a93a8', '#d6dbe6', '#f8f9fc'], background: '#06070a',
  } },
]

export const buddhabrotPresets: PresetGroup<BuddhabrotConfig>[] = [
  { label: 'Palette', options: palettePresets },
]
