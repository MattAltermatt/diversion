import { describe, expect, it } from 'vitest'
import { advance, CLEAR_SECONDS, thawFront, type Cycle, type CycleParams } from './cycle'

const Q: CycleParams = { hold: 10, thaw: 20, frozen: false }
const fresh = (): Cycle => ({ phase: 'grow', t: 0, p: 0, night: 0 })

describe('cycle', () => {
  it('runs the full sequence and starts a new night', () => {
    const c = fresh()
    const q = { ...Q }
    expect(advance(c, 1, false, q)).toBeNull()
    expect(c.phase).toBe('grow')
    advance(c, 1, true, q)
    expect(c.phase).toBe('hold')
    advance(c, 9, true, q)
    expect(c.phase).toBe('hold')
    advance(c, 1, true, q)
    expect(c.phase).toBe('thaw')
    advance(c, 19, true, q)
    expect(c.phase).toBe('thaw')
    advance(c, 1, true, q)
    expect(c.phase).toBe('clear')
    expect(advance(c, CLEAR_SECONDS - 1, true, q)).toBeNull()
    expect(advance(c, 1, true, q)).toBe('newNight')
    expect(c).toEqual({ phase: 'grow', t: 0, p: 0, night: 1 })
  })

  it('does not carry leftover time across a boundary', () => {
    const c: Cycle = { phase: 'hold', t: 0, p: 0, night: 0 }
    advance(c, 500, true, Q)
    expect(c).toMatchObject({ phase: 'thaw', t: 0, p: 0 })
  })

  it('hold 0 reaches thaw on the next advance', () => {
    const c: Cycle = { phase: 'hold', t: 0, p: 0, night: 0 }
    advance(c, 0.01, true, { ...Q, hold: 0 })
    expect(c.phase).toBe('thaw')
  })

  it('dragging thaw mid-thaw never raises the front', () => {
    const c: Cycle = { phase: 'thaw', t: 0, p: 0, night: 0 }
    const q = { ...Q, thaw: 100 }
    let prev = Infinity
    for (let i = 0; i < 200; i++) {
      if (i === 100) q.thaw = 400
      advance(c, 0.1, true, q)
      const f = thawFront(800, 600, c.p)
      expect(f).toBeLessThanOrEqual(prev)
      prev = f
    }
    expect(c.phase).toBe('thaw')
    expect(prev).toBeLessThan(thawFront(800, 600, 0))
  })

  it('thawFront endpoints', () => {
    expect(thawFront(800, 600, 0)).toBe(330)
    expect(thawFront(800, 600, 1)).toBe(0)
    expect(thawFront(300, 900, 0)).toBe(180)
    expect(thawFront(800, 600, 0.5)).toBeCloseTo(165, 9)
  })

  it('frozen stays in hold', () => {
    const c: Cycle = { phase: 'hold', t: 0, p: 0, night: 0 }
    const q = { ...Q, frozen: true }
    for (let i = 0; i < 36000; i++) advance(c, 1, true, q)
    expect(c.phase).toBe('hold')
    expect(c.night).toBe(0)
  })
})
