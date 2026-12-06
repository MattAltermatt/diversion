import type { DiversionMeta } from '../../framework/types'

/** Gallery card + routing identity. Split from index.ts so the registry can
 *  eager-glob every diversion's identity while lazy-importing its code (#288). */
export const meta = {
  id: 'rosette',
  title: 'Rosette',
  description:
    'Layers of petals, hearts and flames grow out of the centre, each ring repeating one shape around the circle, the big ones behind the small.',
  kind: 'webgl',
} as const satisfies DiversionMeta
