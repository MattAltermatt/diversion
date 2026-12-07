/* oxlint-disable react/only-export-components -- effectiveMatrix/speciesLabel/relation have
   no consumer but this file and its own test; the genuinely shared transforms already live
   in matrixTransforms.ts. Cost: editing this file full-reloads rather than hot-reloads, and
   on a seedless URL a reload re-rolls the seed (#308). */
import { useId, useMemo, useRef, useState } from 'react'
import type React from 'react'
import type { FieldMeta } from '../fieldMeta'
import { paletteColors, type PaletteName } from '../../diversions/particle-life/palette'
import { allAttract, allRepel, identity, chase, randomize, invert } from './matrixTransforms'

type Cfg = Record<string, any>

/** The flat matrix in effect: the Custom override when present AND correctly sized
 *  (length colors²), else the seed-derived table via meta.deriveFrom. */
export function effectiveMatrix(config: Cfg, meta: FieldMeta): number[] {
  const n = config.colors
  if (Array.isArray(config.matrix) && config.matrix.length === n * n) return config.matrix
  return meta.deriveFrom ? meta.deriveFrom(config) : new Array(n * n).fill(0)
}

export function speciesLabel(_config: Cfg, i: number): string {
  return `species ${i + 1}`
}

/** The relationship a value expresses — its bold verb + the CSS class that colors
 *  it (attract = blue, repel = red, ignore = neutral), matching the legend. */
export function relation(v: number): { verb: string; cls: string } {
  if (v > 0.05) return { verb: 'attracts', cls: 'mr-attract' }
  if (v < -0.05) return { verb: 'repels', cls: 'mr-repel' }
  return { verb: 'ignores', cls: 'mr-ignore' }
}

const signed = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`

/** Cell fill: blue (attract, +) → dark (0) → red (repel, −); brightness ∝ |v|. */
function cellColor(v: number): string {
  const mag = Math.min(1, Math.abs(v))
  const [br, bg, bb] = v >= 0 ? [95, 208, 255] : [255, 107, 107]
  const t = 0.12 + 0.88 * mag
  const mix = (base: number) => Math.round(16 + (base - 16) * t)
  return `rgb(${mix(br)}, ${mix(bg)}, ${mix(bb)})`
}

/** Keyboard model for the grid (#306, SC 2.1.1) — the ARIA data-grid pattern, not a
 *  set of sliders: the grid is ONE tab stop (roving tabindex), arrows and Home/End MOVE
 *  between cells, and value changes ride keys that cannot be confused with movement.
 *  `role="slider"` was tried first and rejected in review: a slider promises that
 *  arrows (and an assistive tech's increment gesture) change the value, which here
 *  would move to another cell. Every change goes through the same `commit` a drag
 *  uses; Enter is the double-click's typed entry. Any modifier is left to the browser,
 *  so Cmd/Ctrl + `=` / `−` / `0` still zoom rather than writing the matrix. */
export const MATRIX_STEP = 0.05
export const MATRIX_PAGE = 0.25
export const MATRIX_KEYS_HINT =
  'Keys: arrows move · + / − ±0.05 · PgUp / PgDn ±0.25 · 0 zeroes · Enter types a value'

/** Config-aware control (ui:'matrix'): renders the n×n per-species attract/repel
 *  table. Read direction — cell = how the ROW (left/feeler) species feels about the
 *  COLUMN (top/neighbour) species. Reads sibling fields (colors/palette) and, once
 *  editing lands, writes the whole config back through onConfigChange. */
export function MatrixEditor({ config, onConfigChange, meta }: {
  config: Cfg; onConfigChange: (next: Cfg) => void; meta: FieldMeta
}) {
  const n: number = config.colors
  const m = effectiveMatrix(config, meta)
  const colors = useMemo(() => paletteColors(config.palette as PaletteName, n), [config.palette, n])
  const [hover, setHover] = useState<[number, number] | null>(null)
  // Roving-tabindex position: the one cell Tab lands on, and what the readout shows
  // when no pointer is hovering. Starts where the readout always started (0, 1).
  const [cursor, setCursor] = useState<[number, number]>([0, 1])
  const gridRef = useRef<HTMLDivElement>(null)
  const keysId = useId()
  // What a screen reader hears when a KEY changes the value of the cell it is already
  // on — a name change on the focused element is not reliably re-announced. Written only
  // from the keyboard value path: hover, drag and arrow moves stay silent (focus already
  // speaks the cell's name on a move), and the sentence is whole, never a fragment.
  const [said, setSaid] = useState('')
  const ci = Math.min(cursor[0], n - 1)
  const cj = Math.min(cursor[1], n - 1)
  const custom = Array.isArray(config.matrix) && config.matrix.length === n * n

  const clamp = (x: number) => (x < -1 ? -1 : x > 1 ? 1 : x)
  const commit = (i: number, j: number, x: number) => {
    const next = (Array.isArray(config.matrix) && config.matrix.length === n * n
      ? config.matrix.slice()
      : effectiveMatrix(config, meta).slice())
    next[i * n + j] = clamp(x)
    if (config.symmetry === 'Symmetric' && i !== j) next[j * n + i] = clamp(x)
    onConfigChange({ ...config, matrix: next })
  }
  const reset = () => {
    const { matrix: _omit, ...rest } = config // OMIT the key (not undefined) so the codec emits nothing
    onConfigChange(rest)
  }
  const zeroAll = () => onConfigChange({ ...config, matrix: new Array(n * n).fill(0) }) // blank slate — every relationship neutral (Custom)
  const applyMatrix = (next: number[]) => onConfigChange({ ...config, matrix: next }) // whole-grid preset → Custom override (rides the share-link)
  // One-click matrix presets (#220): each is a pure transform that writes the whole
  // grid through the same Custom path as a hand-drag, so it pins into the URL snapshot.
  const presets: Array<[slug: string, label: string, title: string, run: () => number[]]> = [
    ['allplus', 'All +', 'Every pair attracts', () => allAttract(n)],
    ['allminus', 'All −', 'Every pair repels', () => allRepel(n)],
    ['identity', 'Identity', 'Self-attract, cross-repel (tight same-species clumps)', () => identity(n)],
    ['chase', 'Chase', 'Species i attracts i+1 (rock-paper-scissors trains)', () => chase(n)],
    ['random', 'Random', 'Fresh random matrix, independent of the seed', () => randomize(n)],
    ['invert', 'Invert', 'Negate the current matrix', () => invert(effectiveMatrix(config, meta))],
  ]
  const startDrag = (i: number, j: number, e: React.PointerEvent) => {
    const startY = e.clientY
    const startV = m[i * n + j] ?? 0
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture?.(e.pointerId)
    const move = (ev: PointerEvent) => commit(i, j, startV + (startY - ev.clientY) * 0.008)
    // End the drag on pointerup OR pointercancel (an interrupting gesture). Missing the
    // cancel path leaked the move listener, so hovering the cell kept silently mutating
    // the matrix after a cancelled drag (#267). Release the capture on either exit too.
    const end = () => {
      target.removeEventListener('pointermove', move as EventListener)
      target.removeEventListener('pointerup', end as EventListener)
      target.removeEventListener('pointercancel', end as EventListener)
      target.releasePointerCapture?.(e.pointerId)
    }
    target.addEventListener('pointermove', move as EventListener)
    target.addEventListener('pointerup', end as EventListener)
    target.addEventListener('pointercancel', end as EventListener)
  }
  const typeValue = (i: number, j: number) => {
    const s = prompt(`${speciesLabel(config, i)} → ${speciesLabel(config, j)} (−1…1)`, String((m[i * n + j] ?? 0).toFixed(2)))
    if (s != null && !Number.isNaN(Number(s))) setTo(i, j, Number(s))
  }
  const describe = (i: number, j: number, v: number) =>
    `${speciesLabel(config, i)} ${relation(v).verb} ${speciesLabel(config, j)}, ${signed(v)}`
  /** A keyboard (or typed) write: the same commit a drag uses, plus the announcement. */
  const setTo = (i: number, j: number, x: number) => {
    commit(i, j, x)
    setSaid(describe(i, j, clamp(x)))
  }

  const moveTo = (i: number, j: number) => {
    setCursor([i, j])
    gridRef.current?.querySelector<HTMLElement>(`[data-cell="${i}-${j}"]`)?.focus()
  }
  const onKey = (i: number, j: number, e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return // browser zoom & shortcuts, never a write
    const v = m[i * n + j] ?? 0
    const last = n - 1
    switch (e.key) {
      case 'ArrowLeft': moveTo(i, Math.max(0, j - 1)); break
      case 'ArrowRight': moveTo(i, Math.min(last, j + 1)); break
      case 'ArrowUp': moveTo(Math.max(0, i - 1), j); break
      case 'ArrowDown': moveTo(Math.min(last, i + 1), j); break
      case '+': case '=': setTo(i, j, v + MATRIX_STEP); break
      case '-': case '_': case '\u2212': setTo(i, j, v - MATRIX_STEP); break
      case 'PageUp': setTo(i, j, v + MATRIX_PAGE); break
      case 'PageDown': setTo(i, j, v - MATRIX_PAGE); break
      case 'Home': moveTo(i, 0); break
      case 'End': moveTo(i, last); break
      case '0': setTo(i, j, 0); break
      case 'Enter': setHover(null); typeValue(i, j); break
      default: return // leave every other key (Tab, shortcuts) to the browser
    }
    if (e.key !== 'Enter') setHover(null) // the readout follows the key, not a parked mouse
    e.preventDefault() // arrows/PgUp/PgDn/Home/End would otherwise scroll the panel
  }

  const cols = `18px repeat(${n}, 1fr)`
  const active = hover ?? [ci, cj]
  const av = m[active[0] * n + active[1]] ?? 0

  return (
    <div className="matrix-editor">
      <div className="matrix-legend">
        <span><i style={{ background: 'var(--accent-2)' }} />attract +</span>
        <span><i style={{ background: '#ff6b6b' }} />repel −</span>
      </div>
      <div
        ref={gridRef}
        className="matrix-grid"
        style={{ gridTemplateColumns: cols }}
        role="grid"
        aria-label={meta.label ?? 'Interaction matrix'}
        aria-describedby={keysId}
      >
        <div role="row" style={{ display: 'contents' }}>
          <div className="mcorner" role="columnheader" aria-label="left species feels about top species" />
          {Array.from({ length: n }, (_, j) => (
            <div key={`h${j}`} className="mhead" role="columnheader" aria-label={speciesLabel(config, j)}>
              <span className="mswatch" style={{ background: colors[j] }} />
            </div>
          ))}
        </div>
        {Array.from({ length: n }, (_, i) => (
          <div key={`r${i}`} role="row" style={{ display: 'contents' }}>
            <div className="mhead" role="rowheader" aria-label={speciesLabel(config, i)}>
              <span className="mswatch" style={{ background: colors[i] }} />
            </div>
            {Array.from({ length: n }, (_, j) => {
              const v = m[i * n + j] ?? 0
              const on = !!hover && hover[0] === i && hover[1] === j
              return (
                <div
                  key={`c${i}-${j}`}
                  data-testid={`mcell-${i}-${j}`}
                  data-cell={`${i}-${j}`}
                  className={`mcell${i === j ? ' diag' : ''}${on ? ' active' : ''}`}
                  style={{ background: cellColor(v) }}
                  role="gridcell"
                  tabIndex={i === ci && j === cj ? 0 : -1}
                  aria-label={describe(i, j, v)}
                  onFocus={() => setCursor([i, j])}
                  onKeyDown={(e) => onKey(i, j, e)}
                  onPointerEnter={() => setHover([i, j])}
                  onPointerLeave={() => setHover((h) => (h && h[0] === i && h[1] === j ? null : h))}
                  onPointerDown={(e) => startDrag(i, j, e)}
                  onDoubleClick={() => typeValue(i, j)}
                >
                  {n <= 5 ? <span className="mval" aria-hidden="true">{v.toFixed(1)}</span> : null}
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className="matrix-axis">cell = how the <b>left</b> species feels about the <b>top</b> species</div>
      {/* Persistent, not focus-only (invariant 3): a hint that appears on focus reflows
          everything below it, and a mouse click moving focus off the grid would then hide
          it mid-click and slide the Reset button out from under the pointer. */}
      <div className="matrix-keys" id={keysId}>{MATRIX_KEYS_HINT}</div>
      <div className="visually-hidden" data-testid="matrix-announce" aria-live="polite" aria-atomic="true">{said}</div>
      <div className="matrix-readout" data-testid="matrix-readout">
        <div className="mr-row"><span className="mswatch" style={{ background: colors[active[0]] }} />{speciesLabel(config, active[0])}</div>
        <div className={`mr-verb ${relation(av).cls}`}>{relation(av).verb}</div>
        <div className="mr-row"><span className="mswatch" style={{ background: colors[active[1]] }} />{speciesLabel(config, active[1])}</div>
        <div className="mr-val">{signed(av)}</div>
      </div>
      <div className="matrix-presets">
        {presets.map(([slug, label, title, run]) => (
          <button
            key={slug}
            type="button"
            className="matrix-preset"
            data-testid={`matrix-preset-${slug}`}
            title={title}
            onClick={() => applyMatrix(run())}
          >{label}</button>
        ))}
      </div>
      <div className="matrix-actions">
        <button type="button" className="matrix-reset" data-testid="matrix-reset" onClick={reset}>↺ Reset to seed</button>
        <button type="button" className="matrix-reset" data-testid="matrix-zero" onClick={zeroAll}>○ Zero all</button>
        {custom ? <span className="matrix-custom">Custom</span> : null}
      </div>
    </div>
  )
}
