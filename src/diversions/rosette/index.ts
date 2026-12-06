import { defineDiversion, type Size } from '../../framework/types'
import { rosetteSchema, enabledShapes, type RosetteConfig } from './schema'
import { formPresets, palettePresets } from './presets'
import { initWorld, paintOrder, setRMax, staticLayout, stepWorld, type World } from './layers'
import { drawLayer, hexToRgb } from './draw'
import type { Look, MotionCfg } from './types'
import { meta } from './meta'

export interface RosetteState {
  cfg: RosetteConfig
  size: Size
  world: World
  look: Look
  /** `motionCfg(cfg)`, rebuilt only when the config changes (update swaps it). */
  m: MotionCfg
  /** Showing the reduced-motion static flower. Cleared by the first dt > 0 frame (▶). */
  reduce: boolean
}

function lookOf(cfg: RosetteConfig): Look {
  return { inks: cfg.palette.map(hexToRgb), bg: hexToRgb(cfg.background), outline: cfg.outline, width: cfg.width }
}

/** Read live every step, so timing, spin and Bloom's layer count apply mid-run without a jump
 *  (every time-like quantity in the world is integrated state). */
export function motionCfg(cfg: RosetteConfig): MotionCfg {
  return {
    count: cfg.layers,
    timing: { life: cfg.life, grow: cfg.grow, stagger: cfg.stagger, hold: cfg.hold, fade: cfg.fade },
    spinKnob: cfg.spin,
    opts: { shapes: enabledShapes(cfg), minCopies: Number(cfg.minCopies), maxCopies: Number(cfg.maxCopies) },
  }
}

const rmaxOf = (cfg: RosetteConfig, size: Size) => (cfg.size * Math.min(size.width, size.height)) / 2

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
}

function buildWorld(cfg: RosetteConfig, size: Size, reduce: boolean): World {
  const RMAX = rmaxOf(cfg, size)
  // Reduced motion: the Settle set, fully grown and still — a whole flower in the one frame the
  // host paints, rather than Bloom's half-faded edge or an empty Settle start.
  return reduce
    ? staticLayout(initWorld('Settle', motionCfg(cfg), RMAX, cfg.seed))
    : initWorld(cfg.motion, motionCfg(cfg), RMAX, cfg.seed)
}

/** The keys a live edit cannot apply to layers already alive. */
const STRUCTURAL = ['motion', 'seed', 'shapes', 'minCopies', 'maxCopies'] as const

const rosette = defineDiversion<typeof rosetteSchema, RosetteState, '2d'>({
  ...meta,
  schema: rosetteSchema,
  presets: [
    { label: 'Palette', options: palettePresets },
    { label: 'Form', options: formPresets },
  ],

  setup(_ctx, cfg, size) {
    const reduce = prefersReducedMotion()
    return { cfg, size, world: buildWorld(cfg, size, reduce), look: lookOf(cfg), m: motionCfg(cfg), reduce }
  },

  frame(state, ctx, _t, dt) {
    const { cfg, size } = state
    if (dt > 0) {
      if (state.reduce) {
        // ▶ under reduced motion: the viewer opted in, so start the chosen motion.
        state.reduce = false
        state.world = buildWorld(cfg, size, false)
      } else {
        stepWorld(state.world, (dt / 1000) * cfg.tempo, state.m)
      }
    }

    ctx.globalAlpha = 1
    ctx.fillStyle = cfg.background
    ctx.fillRect(0, 0, size.width, size.height)

    // Centre on a device-pixel boundary, measured from the context's real transform: the two
    // half-plane clips then meet without an antialiased seam row. canvas.width / size.width
    // drifts off the true scale through the host's two floors.
    const k = typeof ctx.getTransform === 'function' ? ctx.getTransform().a || 1 : 1
    const cx = Math.round((size.width / 2) * k) / k
    const cy = Math.round((size.height / 2) * k) / k
    for (const L of paintOrder(state.world)) drawLayer(ctx, L, cx, cy, state.look, size.width, size.height)
    ctx.globalAlpha = 1
  },

  update(state, cfg, size) {
    const prev = state.cfg
    const structural = STRUCTURAL.some((key) => JSON.stringify(prev[key]) !== JSON.stringify(cfg[key]))
    // Bloom re-reads its layer count every step; a fixed set (or the static flower) cannot.
    const rebuild = structural || (prev.layers !== cfg.layers && (cfg.motion !== 'Bloom' || state.reduce))
    const settleEdit = rebuild && !state.reduce && prev.motion === 'Settle' && cfg.motion === 'Settle'
    if (rebuild && !settleEdit) return false
    state.cfg = cfg
    state.size = size
    state.look = lookOf(cfg)
    state.m = motionCfg(cfg)
    if (settleEdit) {
      // A rebuilt Settle set starts bare and takes ~30 s to regrow, so every toggle or Layers tick
      // would strip the Config preview under the cursor. Show the edited set whole instead and carry
      // on from Hold. (Bloom rebuilds pre-aged and Breathe rebuilds whole, so neither needs this.)
      const world = staticLayout(initWorld('Settle', state.m, rmaxOf(cfg, size), cfg.seed))
      world.stage = 'hold'
      world.stageT = 0
      state.world = world
      return true
    }
    setRMax(state.world, rmaxOf(cfg, size))
    return true
  },

  resize(state, size) {
    state.size = size
    setRMax(state.world, rmaxOf(state.cfg, size))
  },
})

export default rosette
