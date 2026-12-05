import { describe, expect, it } from 'vitest'
import { History } from './history'

const CELLS = 4

/** Row j carries j's low four bits, so every pushed row is distinguishable. */
function rowFor(j: number): Uint8Array {
  const r = new Uint8Array(CELLS)
  for (let i = 0; i < CELLS; i++) r[i] = (j >> i) & 1
  return r
}

function readRow(h: History, off: number): (0 | 1 | undefined)[] {
  const out: (0 | 1 | undefined)[] = []
  for (let i = 0; i < CELLS; i++) out.push(h.get(off, i))
  return out
}

describe('History', () => {
  it('returns the row pushed j ago on both sides of the wrap', () => {
    const cap = 5
    const h = new History(cap, CELLS)
    const total = 13 // wraps twice and lands mid-ring
    for (let j = 0; j < total; j++) expect(h.push(rowFor(j))).toBe(j % cap)
    expect(h.newest).toBe((total - 1) % cap)
    expect(h.filled).toBe(cap)
    for (let j = 0; j < cap; j++) {
      expect(readRow(h, -j)).toEqual([...rowFor(total - 1 - j)])
    }
    // off = −1, −2, −3 straddle slot 0 → slot cap − 1: that is the wrap.
    expect(h.slotOf(-3)).toBe(cap - 1)
    expect(readRow(h, -cap)).toEqual([undefined, undefined, undefined, undefined])
    expect(readRow(h, 1)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('treats slots beyond filled as never written before the ring wraps', () => {
    const h = new History(8, CELLS)
    expect(h.filled).toBe(0)
    expect(h.get(0, 0)).toBeUndefined()
    for (let j = 0; j < 3; j++) h.push(rowFor(j + 5))
    expect(h.filled).toBe(3)
    expect(readRow(h, -2)).toEqual([...rowFor(5)])
    expect(readRow(h, -3)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('push copies the row', () => {
    const h = new History(4, CELLS)
    const src = rowFor(0b1010)
    h.push(src)
    src.fill(0)
    expect(readRow(h, 0)).toEqual([0, 1, 0, 1])
  })

  it('rejects a row of the wrong length', () => {
    expect(() => new History(4, CELLS).push(new Uint8Array(CELLS + 1))).toThrow(RangeError)
  })
})
