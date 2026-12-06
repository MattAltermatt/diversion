import { describe, expect, it } from 'vitest'
import { rosetteSchema } from './schema'

describe('rosette effects schema', () => {
  it('defaults: Weather, every cap at 1, pace 1, three at once', () => {
    const c = rosetteSchema.parse({})
    expect(c.effects).toBe('Weather')
    for (const k of ['tracers', 'fringe', 'sheen', 'moire', 'stream', 'glow'] as const) expect(c[k], k).toBe(1)
    expect(c.weatherPace).toBe(1)
    expect(c.mostAtOnce).toBe(3)
  })

  it('the Effects section sits between Timing and Color', () => {
    const sections = Object.values(rosetteSchema.shape)
      .map((f) => (f.meta() as { section?: string } | undefined)?.section)
      .filter((s): s is string => !!s)
    const order = sections.filter((s, i) => sections.indexOf(s) === i)
    expect(order.indexOf('Effects')).toBe(order.indexOf('Timing') + 1)
    expect(order.indexOf('Color')).toBe(order.indexOf('Effects') + 1)
  })
})
