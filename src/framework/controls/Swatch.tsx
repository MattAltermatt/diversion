import type { FieldMeta } from '../fieldMeta'
import { splitColor, joinColor } from './hexAlpha'

/** Single color field (ui:'color').
 *
 *  `<input type="color">` is a SIX-hex device: its value sanitizer rewrites anything
 *  that is not `#` plus exactly six hex digits to `#000000`, and it only ever emits
 *  6-hex. So a field whose Zod node is `#rrggbbaa` (intermomentary's two inks)
 *  rendered black and un-editable, and every pick wrote a value the field's own
 *  regex rejects — which the codec then reverted on the next load (#304).
 *
 *  Whether the field takes alpha is STATED by `meta.alpha`, never inferred (#312).
 *  It used to key off the incoming value's length (8-hex = alpha), which was
 *  ambiguous for a node accepting both lengths: ablation's background grew an
 *  opacity row when opened from `?background=%23201c1780` and not on a plain load —
 *  one field, two control shapes depending on how you arrived. `diversionMeta.test.ts`
 *  requires `alpha: true` exactly when the field's Zod node accepts 8-hex, so the
 *  flag and the node cannot disagree. The picker always gets only the rgb half, so
 *  a stray 8-hex value on a non-alpha field still renders its colour, not black. */
export function Swatch({
  value,
  onChange,
  meta,
}: {
  value: string
  onChange: (v: string) => void
  meta: FieldMeta
}) {
  const { rgb, alpha } = splitColor(value)
  const hasAlpha = meta.alpha === true

  return (
    <div className="ctl">
      <div className="ctl-top">
        <span className="ctl-name">{meta.label}</span>
        <span className="ctl-val">{value}</span>
      </div>
      <input
        type="color"
        // .ctl-name is a sibling <span>, not a <label for> — without an explicit name
        // the accessible name is EMPTY (WCAG 4.1.2, Level A), the same failure Toggle
        // had in #290. Distinct from the alpha slider's name below.
        aria-label={`${meta.label} color`}
        value={rgb}
        onChange={(e) => onChange(hasAlpha ? joinColor(e.target.value, alpha) : e.target.value)}
      />
      {hasAlpha && (
        <div className="arow">
          <span className="alab">α</span>
          <input
            type="range"
            min={0}
            max={100}
            aria-label={`${meta.label} opacity`}
            value={alpha}
            onChange={(e) => onChange(joinColor(rgb, Number(e.target.value)))}
          />
          <span className="aval">{alpha}%</span>
        </div>
      )}
      {meta.help && <div className="ctl-help">{meta.help}</div>}
    </div>
  )
}
