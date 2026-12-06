import { useState } from 'react'
import type { FieldMeta } from '../fieldMeta'
import { splitColor, joinColor } from './hexAlpha'

const HEX6 = /^#[0-9a-fA-F]{6}$/

// Row keys only need to be unique within one list, so a module counter is enough.
// A render React discards may burn a few numbers; that costs nothing. The counter is
// carried across a hot reload, or Fast Refresh keeps the old rows' ids while the
// counter restarts at 0 and the next added row collides with one (dev only).
let rowIdCounter: number = import.meta.hot?.data?.rowIdCounter ?? 0
import.meta.hot?.dispose((data) => {
  data.rowIdCounter = rowIdCounter
})
const newRowId = () => rowIdCounter++

function ColorRow({
  hex,
  label,
  index,
  canRemove,
  onChange,
  onRemove,
}: {
  hex: string
  /** Field label, e.g. "Palette" — every input below borrows it for its accessible
   *  name. .ctl-name is a sibling <span>, not a <label for>, so without these the
   *  accessible name is EMPTY (WCAG 4.1.2, Level A — the failure Toggle fixed in
   *  #290). The 1-based row number keeps sibling rows distinguishable. */
  label: string
  index: number
  canRemove: boolean
  onChange: (next: string) => void
  onRemove: () => void
}) {
  const { rgb, alpha, hasAlpha } = splitColor(hex)
  // Local text state so typing a partial hex isn't clobbered by the controlled value.
  // An external change to `rgb` (a preset, the colour picker, a URL decode) resets it
  // DURING render rather than in an effect, so the stale text is never painted (#330).
  const [text, setText] = useState(rgb)
  const [shownRgb, setShownRgb] = useState(rgb)
  if (shownRgb !== rgb) {
    setShownRgb(rgb)
    setText(rgb)
  }

  // RGBA fields round-trip through the alpha byte; alpha-less (6-hex) fields emit
  // the bare "#rrggbb" so the value still satisfies the field's HEX6 regex.
  const emit = (nextRgb: string) => onChange(hasAlpha ? joinColor(nextRgb, alpha) : nextRgb)

  const commitText = (t: string) => {
    setText(t)
    if (HEX6.test(t)) emit(t)
  }

  return (
    <div className="crow">
      <input
        type="color"
        aria-label={`${label} color ${index}`}
        value={rgb}
        onChange={(e) => emit(e.target.value)}
      />
      <input
        className="hex"
        aria-label={`${label} hex ${index}`}
        value={text}
        onChange={(e) => commitText(e.target.value)}
      />
      <button
        className="rm"
        aria-label={`Remove color ${index}`}
        title={`Remove color ${index}`}
        disabled={!canRemove}
        onClick={onRemove}
      >
        ✕
      </button>
      {hasAlpha && (
        <div className="arow">
          <span className="alab">α</span>
          <input
            type="range"
            min={0}
            max={100}
            aria-label={`${label} opacity ${index}`}
            value={alpha}
            onChange={(e) => onChange(joinColor(rgb, Number(e.target.value)))}
          />
          <span className="aval">{alpha}%</span>
        </div>
      )}
    </div>
  )
}

export function ColorList({
  value,
  onChange,
  meta,
}: {
  value: string[]
  onChange: (v: string[]) => void
  meta: FieldMeta
}) {
  const min = meta.min ?? 1
  const max = meta.max ?? 8

  // Stable per-row ids so a ColorRow keeps its instance (and its in-progress,
  // not-yet-committed hex text) across sibling deletions — an index key would
  // unmount the holding row and silently drop the edit. Add/remove splice the
  // ids in lockstep below; a length mismatch (external change, e.g. URL decode,
  // where no local edit needs preserving) reconciles by index. State, not a ref:
  // a ref written during render survives a render React discards (#330).
  const [ids, setIds] = useState<number[]>(() => value.map(() => newRowId()))
  let rowIds = ids
  if (ids.length !== value.length) {
    rowIds = value.map((_, i) => ids[i] ?? newRowId())
    setIds(rowIds)
  }

  const addColor = () => {
    setIds([...rowIds, newRowId()])
    // Match the field's hex format: an alpha-less (6-hex) palette gets an opaque
    // "#rrggbb"; everything else (the common 8-hex RGBA case) gets "#rrggbbaa".
    const rgbOnly = value.length > 0 && value[0].length < 9
    onChange([...value, rgbOnly ? '#7df5cf' : '#7df5cf1a'])
  }
  const removeAt = (i: number) => {
    setIds(rowIds.filter((_, j) => j !== i))
    onChange(value.filter((_, j) => j !== i))
  }

  return (
    <div className="ctl">
      <div className="ctl-top">
        <span className="ctl-name">{meta.label}</span>
        <span className="ctl-val">
          {value.length} {value.length === 1 ? 'color' : 'colors'}
        </span>
      </div>
      {meta.help && <div className="ctl-help">{meta.help}</div>}
      <div className="clist">
        {value.map((hex, i) => (
          <ColorRow
            key={rowIds[i]}
            hex={hex}
            label={meta.label}
            index={i + 1}
            canRemove={value.length > min}
            onChange={(next) => onChange(value.map((c, j) => (j === i ? next : c)))}
            onRemove={() => removeAt(i)}
          />
        ))}
      </div>
      {value.length < max && (
        <button className="addc" onClick={addColor}>
          + Add color
        </button>
      )}
    </div>
  )
}
