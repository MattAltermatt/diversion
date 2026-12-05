import type { PresetOption } from '../../framework/types'
import { DEFAULT_COLORS, type SeashellConfig } from './schema'

/** One axis, so one group, labelled 'Palette' (canon #256). Every option patches the
 *  whole `colors` group — `matchPresets` spreads at the top level, so a partial nested
 *  patch would wipe the other two colours. The first option IS the schema default, so the
 *  group opens on a name (#311). */
export const palettePresets: PresetOption<SeashellConfig>[] = [
  { name: 'Porphyry', patch: { colors: { ...DEFAULT_COLORS } } },
  { name: 'Ivory', patch: { colors: { shell: '#f6f0e1', pigment: '#8c7b63', background: '#12151a' } } },
  { name: 'Jet', patch: { colors: { shell: '#1e1b21', pigment: '#c9a85c', background: '#ece5d8' } } },
  { name: 'Ember', patch: { colors: { shell: '#e9a35e', pigment: '#5c1508', background: '#140906' } } },
]
