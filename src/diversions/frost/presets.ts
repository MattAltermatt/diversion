import type { PresetGroup } from '../../framework/types'
import type { FrostConfig } from './schema'

export const presets: PresetGroup<FrostConfig>[] = [
  {
    label: 'Palette',
    options: [
      { name: 'Streetlights', patch: { palette: ['#ffb060', '#ffdea0', '#78aaff'], background: '#0b1634', colors: { frost: '#e8f4ff' } } },
      { name: 'Moonlight', patch: { palette: ['#dfe8ff', '#a9c4ff', '#6f8fd8'], background: '#081226', colors: { frost: '#f2f7ff' } } },
      { name: 'Dawn', patch: { palette: ['#ffb3a0', '#ffd9a8', '#c9a0ff'], background: '#241632', colors: { frost: '#fff1ec' } } },
      { name: 'Firelight', patch: { palette: ['#ff9440', '#ffc070', '#ff6a30'], background: '#1a0e0a', colors: { frost: '#ffe9d6' } } },
    ],
  },
  {
    label: 'Frost',
    options: [
      { name: 'Fern window', patch: { shape: 'Plumes', branch: 1, aniso: 0.5, specks: 5 } },
      { name: 'Needle frost', patch: { shape: 'Needles', branch: 1, aniso: 0.5, specks: 3 } },
      { name: 'Starry glass', patch: { shape: 'Plumes', branch: 0.8, aniso: 0.5, specks: 12 } },
    ],
  },
]
