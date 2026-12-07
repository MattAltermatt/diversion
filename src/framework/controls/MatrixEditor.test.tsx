import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MatrixEditor, effectiveMatrix, MATRIX_KEYS_HINT } from './MatrixEditor'
import { useState } from 'react'
import { particleLifeGpuSchema } from '../../diversions/particle-life-gpu/schema'
import { fields } from '../fieldMeta'

const meta = fields(particleLifeGpuSchema).find(([k]) => k === 'matrix')![2]
const cfg = (over: Record<string, unknown> = {}) => ({ ...particleLifeGpuSchema.parse({ colors: 4 }), ...over })

describe('MatrixEditor (read-only view)', () => {
  it('renders an n×n grid of cells for the species count', () => {
    render(<MatrixEditor config={cfg()} onConfigChange={() => {}} meta={meta} />)
    expect(screen.getAllByTestId(/^mcell-/)).toHaveLength(4 * 4)
  })

  it('reflows when species changes', () => {
    const { rerender } = render(<MatrixEditor config={cfg()} onConfigChange={() => {}} meta={meta} />)
    rerender(<MatrixEditor config={cfg({ colors: 6 })} onConfigChange={() => {}} meta={meta} />)
    expect(screen.getAllByTestId(/^mcell-/)).toHaveLength(6 * 6)
  })

  it('shows a plain-language relationship on hover, with the sign verb', () => {
    render(<MatrixEditor config={cfg()} onConfigChange={() => {}} meta={meta} />)
    fireEvent.pointerEnter(screen.getByTestId('mcell-1-2'))
    const ro = screen.getByTestId('matrix-readout').textContent || ''
    expect(ro).toMatch(/(attracts|repels|ignores)/)
  })
})

describe('MatrixEditor (editing)', () => {
  it('drag writes a full-length matrix and marks Custom', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }) }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    const cell = screen.getByTestId('mcell-1-2')
    fireEvent.pointerDown(cell, { clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(cell, { clientY: 40, pointerId: 1 })
    fireEvent.pointerUp(cell, { pointerId: 1 })
    expect(latest.matrix).toHaveLength(9)
    expect(latest.matrix[1 * 3 + 2]).toBeGreaterThan(effectiveMatrix(config, meta)[1 * 3 + 2])
  })

  it('a cancelled drag stops mutating — no leaked pointermove after pointercancel (#267)', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }) }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    const cell = screen.getByTestId('mcell-1-2')
    fireEvent.pointerDown(cell, { clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(cell, { clientY: 40, pointerId: 1 })
    expect(latest).not.toBeNull() // drag is live and writing
    fireEvent.pointerCancel(cell, { pointerId: 1 }) // an interrupting gesture cancels the drag
    latest = null
    fireEvent.pointerMove(cell, { clientY: 10, pointerId: 1 }) // hovering the cell afterwards
    expect(latest).toBeNull() // the move listener was removed → matrix is NOT silently mutated
  })

  it('Zero all writes an all-zero full-length matrix (Custom)', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }) }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    fireEvent.click(screen.getByTestId('matrix-zero'))
    expect(latest.matrix).toEqual(new Array(9).fill(0))
  })

  it('Reset omits the matrix key entirely', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }), matrix: new Array(9).fill(0.5) }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    fireEvent.click(screen.getByTestId('matrix-reset'))
    expect('matrix' in latest).toBe(false)
  })

  it('preset buttons write a full-length Custom matrix (#220)', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }) }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    fireEvent.click(screen.getByTestId('matrix-preset-allplus'))
    expect(latest.matrix).toEqual(new Array(9).fill(1)) // All + → every pair attracts
    fireEvent.click(screen.getByTestId('matrix-preset-identity'))
    expect(latest.matrix[0]).toBe(1) // self
    expect(latest.matrix[1]).toBe(-1) // cross
  })

  it('Invert negates the effective matrix (#220)', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }), matrix: new Array(9).fill(0.4) }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    fireEvent.click(screen.getByTestId('matrix-preset-invert'))
    expect(latest.matrix).toEqual(new Array(9).fill(-0.4))
  })

  it('Symmetric mode mirrors the partner cell on drag', () => {
    let latest: any = null
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }), symmetry: 'Symmetric' as const }
    render(<MatrixEditor config={config} onConfigChange={(n) => (latest = n)} meta={meta} />)
    const cell = screen.getByTestId('mcell-0-2')
    fireEvent.pointerDown(cell, { clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(cell, { clientY: 60, pointerId: 1 })
    fireEvent.pointerUp(cell, { pointerId: 1 })
    // `row * stride + col` keeps the cell legible against the grid; row 0 is a
    // coordinate, not a mistake.
    // oxlint-disable-next-line oxc/erasing-op
    expect(latest.matrix[0 * 3 + 2]).toBeCloseTo(latest.matrix[2 * 3 + 0], 5)
  })
})

describe('MatrixEditor (keyboard, #306 SC 2.1.1)', () => {
  const setup = (over: Record<string, unknown> = {}) => {
    const calls: any[] = []
    const config = { ...particleLifeGpuSchema.parse({ colors: 3 }), ...over }
    render(<MatrixEditor config={config} onConfigChange={(c) => calls.push(c)} meta={meta} />)
    return { calls, config }
  }
  /** Fire a key and report whether the component claimed it (preventDefault). */
  const key = (el: Element, init: KeyboardEventInit) => {
    const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    act(() => { el.dispatchEvent(ev) })
    return ev.defaultPrevented
  }

  it('is an ARIA grid with ONE tab stop', () => {
    setup()
    expect(screen.getByRole('grid', { name: 'Interaction matrix' })).toBeInTheDocument()
    const cells = screen.getAllByRole('gridcell')
    expect(cells).toHaveLength(9)
    expect(cells.filter((c) => c.tabIndex === 0)).toHaveLength(1)
    expect(cells.filter((c) => c.tabIndex === -1)).toHaveLength(8)
    expect(screen.getAllByRole('row')).toHaveLength(4) // header row + 3
    expect(screen.queryAllByRole('slider')).toHaveLength(0) // arrows move, so never a slider
  })

  it('arrows and Home/End move focus and the roving stop, claim the key, and never write', () => {
    const { calls } = setup()
    const start = screen.getByTestId('mcell-0-1')
    start.focus()
    expect(key(start, { key: 'ArrowDown' })).toBe(true) // claimed, so the panel does not scroll
    expect(document.activeElement).toBe(screen.getByTestId('mcell-1-1'))
    key(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByTestId('mcell-1-2'))
    key(document.activeElement!, { key: 'ArrowRight' }) // clamps at the edge
    expect(document.activeElement).toBe(screen.getByTestId('mcell-1-2'))
    expect(key(document.activeElement!, { key: 'Home' })).toBe(true)
    expect(document.activeElement).toBe(screen.getByTestId('mcell-1-0'))
    key(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByTestId('mcell-1-2'))
    key(document.activeElement!, { key: 'ArrowUp' })
    key(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(screen.getByTestId('mcell-0-1'))
    expect(screen.getByTestId('mcell-0-1').tabIndex).toBe(0)
    expect(screen.getByTestId('mcell-1-2').tabIndex).toBe(-1)
    expect(calls).toHaveLength(0)
  })

  it('+ / − / PgUp / PgDn / 0 write through onConfigChange at the focused cell, and claim the key', () => {
    const { calls, config } = setup()
    const base = effectiveMatrix(config, meta)[1 * 3 + 2]
    const cell = screen.getByTestId('mcell-1-2')
    const clamp = (x: number) => Math.max(-1, Math.min(1, x))
    const at = () => calls.at(-1).matrix[1 * 3 + 2]
    expect(key(cell, { key: '+' })).toBe(true); expect(at()).toBeCloseTo(clamp(base + 0.05))
    expect(key(cell, { key: '-' })).toBe(true); expect(at()).toBeCloseTo(clamp(base - 0.05))
    expect(key(cell, { key: 'PageUp' })).toBe(true); expect(at()).toBeCloseTo(clamp(base + 0.25))
    expect(key(cell, { key: 'PageDown' })).toBe(true); expect(at()).toBeCloseTo(clamp(base - 0.25))
    expect(key(cell, { key: '0' })).toBe(true); expect(at()).toBe(0)
    for (const c of calls) expect(c.matrix).toHaveLength(9) // full-length Custom, like a drag
  })

  it('a key adjust honours Symmetric exactly as a drag does', () => {
    const { calls } = setup({ symmetry: 'Symmetric' })
    key(screen.getByTestId('mcell-0-2'), { key: '0' })
    expect(calls[0].matrix[2]).toBe(0) // (0, 2)
    expect(calls[0].matrix[6]).toBe(0) // (2, 0) mirrored
  })

  it('leaves modified keys to the browser: Cmd/Ctrl + = / − / 0 zoom, never write', () => {
    const { calls } = setup()
    const cell = screen.getByTestId('mcell-1-2')
    for (const k of ['0', '=', '+', '-', 'ArrowLeft', 'Home']) {
      for (const mod of ['metaKey', 'ctrlKey', 'altKey']) {
        expect(key(cell, { key: k, [mod]: true }), `${mod}+${k}`).toBe(false)
      }
    }
    expect(calls).toHaveLength(0)
    expect(document.activeElement).not.toBe(screen.getByTestId('mcell-1-1'))
  })

  it('leaves unrelated keys (Tab) to the browser', () => {
    setup()
    expect(key(screen.getByTestId('mcell-0-1'), { key: 'Tab' })).toBe(false)
  })

  it('the readout follows keyboard focus, and a key beats a parked mouse', () => {
    setup()
    const ro = () => screen.getByTestId('matrix-readout').textContent || ''
    fireEvent.focus(screen.getByTestId('mcell-2-0'))
    expect(ro()).toMatch(/species 3.*species 1/)
    fireEvent.pointerEnter(screen.getByTestId('mcell-0-0')) // mouse parked elsewhere
    key(screen.getByTestId('mcell-2-0'), { key: 'ArrowRight' })
    expect(ro()).toMatch(/species 3.*species 2/)
  })

  it('announces only KEY value changes, as a whole sentence — never hover, drag or moves', () => {
    setup()
    const said = () => screen.getByTestId('matrix-announce')
    expect(said()).toHaveAttribute('aria-live', 'polite')
    expect(said()).toHaveAttribute('aria-atomic', 'true')
    const cell = screen.getByTestId('mcell-1-2')
    key(cell, { key: '0' })
    expect(said().textContent).toBe('species 2 ignores species 3, +0.00')
    fireEvent.pointerEnter(screen.getByTestId('mcell-0-0'))
    key(cell, { key: 'ArrowLeft' })
    fireEvent.pointerDown(cell, { clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(cell, { clientY: 40, pointerId: 1 })
    fireEvent.pointerUp(cell, { pointerId: 1 })
    expect(said().textContent).toBe('species 2 ignores species 3, +0.00') // unchanged
    expect(screen.getByTestId('matrix-readout')).not.toHaveAttribute('aria-live')
  })

  it("each cell's name speaks the CURRENT relationship and value", () => {
    // A stateful parent, so a write re-renders and the name must follow it.
    function Host() {
      const [c, setC] = useState<any>(particleLifeGpuSchema.parse({ colors: 3 }))
      return <MatrixEditor config={c} onConfigChange={setC} meta={meta} />
    }
    render(<Host />)
    const cell = () => screen.getByTestId('mcell-1-2')
    key(cell(), { key: '0' })
    expect(cell()).toHaveAccessibleName('species 2 ignores species 3, +0.00')
    for (let k = 0; k < 4; k++) key(cell(), { key: '+' })
    expect(cell()).toHaveAccessibleName('species 2 attracts species 3, +0.20')
    key(cell(), { key: 'PageDown' })
    key(cell(), { key: 'PageDown' })
    expect(cell()).toHaveAccessibleName('species 2 repels species 3, -0.30')
  })

  it('the grid (once, not every cell) is described by the visible key hint', () => {
    setup()
    const hint = screen.getByText(MATRIX_KEYS_HINT)
    expect(hint.id).not.toBe('')
    expect(screen.getByRole('grid')).toHaveAttribute('aria-describedby', hint.id)
    expect(screen.getByRole('grid')).toHaveAccessibleDescription(MATRIX_KEYS_HINT)
    // Per cell it would be re-read after every arrow press.
    for (const c of screen.getAllByRole('gridcell')) expect(c).not.toHaveAttribute('aria-describedby')
  })
})
