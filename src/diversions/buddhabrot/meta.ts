import type { DiversionMeta } from '../../framework/types'

/** Gallery card + routing identity. Split from index.ts so the registry can
 *  eager-glob every diversion's identity while lazy-importing its code (#288). */
export const meta = {
  id: 'buddhabrot',
  title: 'Buddhabrot',
  description:
    'The Mandelbrot set from the inside out: millions of escaping orbits develop, like a photograph, into a glowing seated figure.',
  kind: '2d',
} as const satisfies DiversionMeta
