import type { DiversionMeta } from '../../framework/types'

/** Gallery card + routing identity. Split from index.ts so the registry can
 *  eager-glob every diversion's identity while lazy-importing its code (#288). */
export const meta = {
  id: 'seashell',
  title: 'Seashell',
  description:
    'A shell grows forever: Meinhardt’s pigment model prints its pattern at the lip, and the view zooms out as fast as it grows.',
  kind: 'webgl',
} as const satisfies DiversionMeta
