// Ring buffer of pigment rows (0/1 per cell). Pure.
//
// Rows are addressed by the integer offset `off` from geometry.ts's `rowOffset`:
// 0 = newest, −n = pushed n rows ago. `get` and `slotOf` take that `off` directly — never a
// fractional dRow — so the CPU and the shader resolve a pixel to the same slot.

export class History {
  readonly capacity: number
  readonly cells: number
  /** Slot-major storage: slot s holds cells [s·cells, (s + 1)·cells). Task 4 uploads from here. */
  readonly data: Uint8Array
  /** Slot of the newest row; −1 before the first push. */
  newest = -1
  /** Rows written so far, capped at capacity. */
  filled = 0

  constructor(capacity: number, cells: number) {
    this.capacity = capacity
    this.cells = cells
    this.data = new Uint8Array(capacity * cells)
  }

  /** Copy `row` (length `cells`) into the next slot; returns that slot. */
  push(row: Uint8Array): number {
    if (row.length !== this.cells) {
      throw new RangeError(`row length ${row.length} ≠ cells ${this.cells}`)
    }
    this.newest = (this.newest + 1) % this.capacity
    this.data.set(row, this.newest * this.cells)
    if (this.filled < this.capacity) this.filled++
    return this.newest
  }

  /** Ring slot of integer offset `off` (0 = newest, −n = n older). Wraps; no range check. */
  slotOf(off: number): number {
    return (((this.newest + off) % this.capacity) + this.capacity) % this.capacity
  }

  /**
   * Pigment of `cell` in the row at integer offset `off`. `undefined` when the row is not
   * grown (`off ≥ 1`) or never written (`off ≤ −filled`) — the same rule the shader uses.
   */
  get(off: number, cell: number): 0 | 1 | undefined {
    if (off > 0 || off <= -this.filled) return undefined
    return this.data[this.slotOf(off) * this.cells + cell] ? 1 : 0
  }
}
