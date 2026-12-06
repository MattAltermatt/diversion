/** Shared contracts for Rosette. Pure types, no runtime. */

export type ShapeName =
  | 'Petal' | 'Teardrop' | 'Spike' | 'Diamond' | 'Heart' | 'Flame'
  | 'Lancet' | 'Scallop' | 'Leaf'

export type Mode = 'Bloom' | 'Settle' | 'Breathe'

/** 0–255 channels. */
export type Rgb = [number, number, number]

/** One ring of N centre-anchored copies of a shape. Every time-like quantity is integrated state,
 *  advanced by the piece's step, so a live slider edit never teleports a layer. */
export interface Layer {
  serial: number   // birth order; picks the ink (serial mod inks) and the spin sign
  shape: ShapeName
  n: number        // copies
  rot0: number     // rad, base rotation
  spin: number     // rad/s at Spin 1, signed
  wj: number       // width jitter, multiplied by the Width knob at draw time
  phase: number    // rad, Breathe phase
  R: number        // target radius, CSS px (Bloom: RMAX)
  ang: number      // rad, integrated rotation
  p: number        // integrated progress 0..1
  delay: number    // s, Settle countdown before growing
  r: number        // current radius, CSS px
  alpha: number    // 0..1
}

export interface LayerOpts {
  shapes: ShapeName[]
  minCopies: number
  maxCopies: number
}

export interface Timing {
  life: number     // Bloom: s a layer lives
  grow: number     // Settle: s a layer takes to grow out
  stagger: number  // Settle: s between layer starts
  hold: number     // Settle: s the finished set holds
  fade: number     // Settle: s the set takes to dissolve
}

/** What the lifecycle derives from the config for the motion models. */
export interface MotionCfg {
  count: number
  timing: Timing
  spinKnob: number
  opts: LayerOpts
}

export interface Look {
  inks: Rgb[]
  bg: Rgb
  outline: boolean
  width: number
}
