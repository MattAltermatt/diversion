import type { PresetOption } from '../../framework/types'
import { DEFAULT_BACKGROUND, DEFAULT_PALETTE, DEFAULT_SHAPES, type RosetteConfig } from './schema'

/** Colour axis, labelled 'Palette' (canon #256). The first option IS the schema default so the
 *  group opens on a name (#311). Inks and grounds are the confirmed probe's. */
export const palettePresets: PresetOption<RosetteConfig>[] = [
  { name: 'Lotus', patch: { palette: [...DEFAULT_PALETTE], background: DEFAULT_BACKGROUND } },
  { name: 'Ember', patch: { palette: ['#ffcf6e', '#f08a3c', '#c2402a', '#7a1f2b', '#ffe8b0', '#e05a2c'], background: '#0c0606' } },
  { name: 'Ocean', patch: { palette: ['#7fe0d8', '#2f9fb8', '#1d5c8f', '#c8f2e6', '#3fc1a8', '#16365e'], background: '#04080e' } },
  { name: 'Jewel', patch: { palette: ['#3fa7ff', '#ffcf3f', '#e23f6a', '#3fe0a0', '#a65bff', '#ff8a3f'], background: '#06060c' } },
  { name: 'Moonlight', patch: { palette: ['#e8ecf4', '#9aa6bc', '#5c6880', '#c8d2e4', '#7a86a0', '#3a4458'], background: '#06070a' } },
]

const none = {
  petal: false, teardrop: false, spike: false, diamond: false, heart: false, flame: false,
  lancet: false, scallop: false, leaf: false,
}

/** Form axis: which shapes, how many copies, how wide. Every option patches the WHOLE `shapes`
 *  group (`matchPresets` spreads at the top level, so a partial nested patch would wipe the rest)
 *  and the same four keys. 'Mixed' is the defaults. */
export const formPresets: PresetOption<RosetteConfig>[] = [
  { name: 'Mixed', patch: { shapes: { ...DEFAULT_SHAPES }, minCopies: '5', maxCopies: '24', width: 1 } },
  { name: 'Dahlia', patch: { shapes: { ...none, teardrop: true, petal: true }, minCopies: '12', maxCopies: '24', width: 1 } },
  { name: 'Star', patch: { shapes: { ...none, spike: true, diamond: true }, minCopies: '6', maxCopies: '16', width: 1 } },
  { name: 'Waterlily', patch: { shapes: { ...none, petal: true, flame: true }, minCopies: '5', maxCopies: '10', width: 1.2 } },
  { name: 'Heart', patch: { shapes: { ...none, heart: true, teardrop: true }, minCopies: '6', maxCopies: '14', width: 1 } },
]
