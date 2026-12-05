import { mulberry32 } from '../../framework/rng'
import { defineDiversion } from '../../framework/types'
import { deriveTones, toLinear, type LinearRGB } from './colors'
import { CELL_OPTIONS } from './constants'
import { capacityFor, fadeInner, fitsTexture, rowsPerTurn, visibleTurns } from './geometry'
import { disposeGL, initGL, render, textureLimit, writeRows, type ShellGL } from './gl'
import { History } from './history'
import { meta } from './meta'
import { createLip, stepRow, type Lip } from './model'
import { effectiveTurnSeconds, warmRowsPerFrame } from './pace'
import { palettePresets } from './presets'
import { seashellSchema, type SeashellConfig } from './schema'
import { OLIVA } from './species'

const TAU = Math.PI * 2
/** Where the lip points on screen when the shell turns instead of the lip (y down: top). */
const LIP_HOME = (3 * Math.PI) / 2
/** Rim radius as a fraction of the shorter canvas side (the approved probe's 0.47). */
const RIM_FRACTION = 0.47
/** The whorl whose row rate the flat strip borrows — the shipped default. */
const FLAT_REFERENCE_WHORL = 4

interface Palette {
  shell: LinearRGB
  pigment: LinearRGB
  background: LinearRGB
  sutureTone: LinearRGB
  centreTone: LinearRGB
}

export interface SeashellState {
  /** Stashed: `teardown()` is the one hook that gets no context. */
  gl: WebGL2RenderingContext
  res: ShellGL
  cfg: SeashellConfig
  lip: Lip
  history: History
  row: Uint8Array
  rowsPerTurn: number
  k: number
  /** Rows still to pre-compute before the shell is shown. Warm-up rows never advance the
   *  lip phase or the accumulator — indexing is relative, so nothing spins while blank. */
  warmLeft: number
  /** Angle of the newest row, integrated per row so a whorl drag never moves the lip. */
  lipPhase: number
  /** Fractional rows owed; its value is also how far the lip has grown into the next row. */
  acc: number
  palette: Palette
  /** prefers-reduced-motion: the host paints exactly one frame and freezes (#39). */
  reduceMotion: boolean
}

function paletteOf(cfg: SeashellConfig): Palette {
  const { shell, pigment, background } = cfg.colors
  const tones = deriveTones(shell, pigment, background)
  return {
    shell: toLinear(shell),
    pigment: toLinear(pigment),
    background: toLinear(background),
    sutureTone: tones.suture,
    centreTone: tones.centre,
  }
}

/** The strip has no whorl (it is hidden there), so its pace must not depend on one: a
 *  flat strip scrolls at the default ×4 shell's row rate, scaled to the current turn. */
function secondsPerTurn(cfg: SeashellConfig, cells: number): number {
  if (cfg.view === 'Spiral') return effectiveTurnSeconds(cfg.turnSeconds, cfg.whorl)
  return cfg.turnSeconds * (rowsPerTurn(cells, cfg.whorl) / rowsPerTurn(cells, FLAT_REFERENCE_WHORL))
}

function shape(cfg: SeashellConfig, cells: number): { rowsPerTurn: number; k: number } {
  return { rowsPerTurn: rowsPerTurn(cells, cfg.whorl), k: Math.log(cfg.whorl) / TAU }
}

/** Compute `n` rows, push them and upload them as one bulk write. */
function growRows(state: SeashellState, n: number): void {
  if (n <= 0) return
  let first = -1
  for (let i = 0; i < n; i++) {
    stepRow(state.lip, OLIVA.params, state.row)
    const slot = state.history.push(state.row)
    if (first < 0) first = slot
  }
  writeRows(state.gl, state.res, state.history, first, n)
}

/** The requested lip width, or the widest smaller option this GPU's textures can hold. */
function fitCells(requested: number, maxTex: number): number {
  const options = CELL_OPTIONS.map(Number).filter((c) => c <= requested).sort((a, b) => b - a)
  return options.find((c) => fitsTexture(c, maxTex)) ?? options[options.length - 1]
}

const seashell = defineDiversion<typeof seashellSchema, SeashellState, 'webgl'>({
  ...meta,
  schema: seashellSchema,
  presets: [{ label: 'Palette', options: palettePresets }],

  setup(gl, cfg) {
    const maxTex = textureLimit(gl)
    // A GPU at WebGL2's 2048 floor cannot hold 480 cells. Fall back to the largest count
    // that fits rather than throw: the error screen offers a reload, and the same link
    // would fail again on reload — a dead end.
    const cells = fitCells(Number(cfg.cells), maxTex)
    const capacity = capacityFor(cells, maxTex)
    const { rowsPerTurn: rpt, k } = shape(cfg, cells)
    return {
      gl,
      res: initGL(gl, cells, capacity, maxTex),
      cfg,
      lip: createLip(cells, mulberry32(cfg.seed), OLIVA.params),
      history: new History(capacity, cells),
      row: new Uint8Array(cells),
      rowsPerTurn: rpt,
      k,
      warmLeft: Math.min(capacity, Math.ceil(visibleTurns(cfg.whorl) * rpt + 100)),
      lipPhase: 0,
      acc: 0,
      palette: paletteOf(cfg),
      reduceMotion: !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches,
    }
  },

  frame(state, gl, _t, dt) {
    const { cfg, history } = state
    const cells = history.cells
    const warming = state.warmLeft > 0
    if (warming) {
      // Work-unit slice (never wall clock); the accumulator stays at 0 meanwhile, so the
      // first live frame cannot burst. Every slice RENDERS what is filled so far —
      // `fadeInner` hides the unwritten core — so a frame the host freezes on (a paused
      // repaint) shows the outer band grown so far — thin at 480 cells × whorl 2, where one
      // slice is ~4% of the radius. Telling a frozen repaint from the loop's first tick needs a
      // host signal (both are dt 0), so a manually paused preview after a seed/cells edit
      // stays mostly centre tone until it is unpaused. ⚠️ Do not key a
      // "finish now" on dt === 0: the loop's very first tick after start()/unpause is
      // always dt 0 (useAnimationLoop), so that ran the whole warm-up — 316 ms at the
      // worst corner — on every mount. Reduced motion alone finishes in one call: the
      // host paints exactly one frame there and freezes (#39).
      const n = state.reduceMotion ? state.warmLeft : Math.min(state.warmLeft, warmRowsPerFrame(cells))
      growRows(state, n)
      state.warmLeft -= n
    } else {
      // ⚠️ dt is MILLISECONDS.
      state.acc += ((dt / 1000) * state.rowsPerTurn) / secondsPerTurn(cfg, cells)
      const n = Math.floor(state.acc)
      state.acc -= n
      growRows(state, n)
      state.lipPhase = (state.lipPhase + (n * TAU) / state.rowsPerTurn) % TAU
    }

    const w = gl.drawingBufferWidth
    const h = gl.drawingBufferHeight
    const fracRow = state.acc
    const sweep = state.lipPhase + (fracRow * TAU) / state.rowsPerTurn
    const lipAngle = cfg.motion === 'Lip sweeps' ? (LIP_HOME + sweep) % TAU : LIP_HOME
    render(gl, state.res, {
      newestSlot: history.newest,
      filled: history.filled,
      fracRow,
      lipAngle,
      k: state.k,
      whorl: cfg.whorl,
      rowsPerTurn: state.rowsPerTurn,
      capacity: history.capacity,
      cols: state.res.cols,
      cells,
      rimPx: RIM_FRACTION * Math.min(w, h),
      center: [w / 2, h / 2],
      fadeIn: fadeInner(history.filled, state.rowsPerTurn, cfg.whorl),
      view: cfg.view === 'Spiral' ? 0 : 1,
      ...state.palette,
      suture: cfg.suture ? 1 : 0,
    })
  },

  update(state, cfg) {
    const prev = state.cfg
    // seed and cells are consumed only by setup(); falsy makes the framework rebuild.
    if (cfg.seed !== prev.seed || cfg.cells !== prev.cells) return false
    state.cfg = cfg
    // ⚠️ No debounce between a slider and update(): every intermediate drag value lands
    // here, so nothing below may touch the lip or the history.
    if (cfg.whorl !== prev.whorl) Object.assign(state, shape(cfg, state.history.cells))
    if (cfg.colors !== prev.colors) state.palette = paletteOf(cfg)
    return true
  },

  teardown(state) {
    disposeGL(state.gl, state.res)
  },
})

export default seashell
