import { describe, expect, it } from 'vitest'
// @ts-expect-error tsconfig.app exposes only vite/client types (responsive.test.ts precedent).
import { readFileSync } from 'node:fs'
import { makeGLContext } from '../../test-setup'
import { disposeFx, initFx, renderFx, resizeFx, type FxGL, type Strengths } from './gl'
import { EFFECTS } from './weather'

type GL = WebGL2RenderingContext

/** A GL mock that also records the arguments of the calls these tests reason about. */
function recGL(over: Record<string, unknown> = {}) {
  const gl = makeGLContext() as unknown as Record<string, unknown> & { calls: string[] }
  Object.assign(gl, over)
  const args: { name: string; a: unknown[] }[] = []
  for (const name of ['bindFramebuffer', 'texImage2D', 'texSubImage2D', 'pixelStorei', 'drawArrays', 'clear', 'uniform1i', 'uniform4fv']) {
    const inner = gl[name] as (...a: unknown[]) => unknown
    gl[name] = (...a: unknown[]) => { args.push({ name, a }); return inner(...a) }
  }
  return { gl: gl as unknown as GL, calls: gl.calls, args }
}

const zero = (): Strengths => ({ tracers: 0, fringe: 0, sheen: 0, moire: 0, stream: 0, glow: 0 })
const only = (e: keyof Strengths, v = 1): Strengths => ({ ...zero(), [e]: v })
const U = { s: 1 / 60, phase: 0, bg: [0.04, 0.03, 0.06] as [number, number, number] }
const flower = {} as TexImageSource

/** The draws and non-default framebuffer binds one frame makes. */
function frameCost(gl: GL, fx: FxGL, st: Strengths, args: { name: string; a: unknown[] }[]) {
  args.length = 0
  renderFx(gl, fx, flower, st, U)
  const draws = args.filter((c) => c.name === 'drawArrays').length
  const binds = args.filter((c) => c.name === 'bindFramebuffer' && c.a[1] !== null).length
  return { draws, binds }
}

describe('rosette gl', () => {
  it('at zero strength: uploads the flower premultiplied once and draws once to the screen', () => {
    const { gl, args } = recGL()
    const fx = initFx(gl, 64, 48)
    args.length = 0
    renderFx(gl, fx, flower, zero(), U)
    const uploads = args.filter((c) => c.a.at(-1) === flower)
    expect(uploads).toHaveLength(1)
    const pre = args.findIndex((c) => c.name === 'pixelStorei' && c.a[0] === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL && c.a[1] === true)
    expect(pre).toBeGreaterThanOrEqual(0)
    expect(pre).toBeLessThan(args.indexOf(uploads[0]))
    expect(args.filter((c) => c.name === 'drawArrays')).toHaveLength(1)
    expect(args.filter((c) => c.name === 'bindFramebuffer').at(-1)?.a[1]).toBe(null)
  })

  it('allocates the flower texture once, then updates it in place until a resize', () => {
    const { gl, args } = recGL()
    const fx = initFx(gl, 64, 48)
    for (let i = 0; i < 3; i++) renderFx(gl, fx, flower, zero(), U)
    const up = () => args.filter((c) => c.a.at(-1) === flower).map((c) => c.name)
    expect(up()).toEqual(['texImage2D', 'texSubImage2D', 'texSubImage2D'])
    resizeFx(gl, fx, 32, 24)
    renderFx(gl, fx, flower, zero(), U)
    expect(up().at(-1)).toBe('texImage2D')
  })

  it('each single effect adds exactly its own passes (steady state, after first allocation)', () => {
    const want: Record<keyof Strengths, { draws: number; binds: number }> = {
      tracers: { draws: 0, binds: 1 }, stream: { draws: 0, binds: 1 }, glow: { draws: 0, binds: 2 },
      fringe: { draws: 0, binds: 1 }, sheen: { draws: 0, binds: 1 }, moire: { draws: 0, binds: 0 },
    }
    // extra draws equal extra binds: every pass draws once into its own target, and the post
    // pass's extra draw goes to the screen while the composite moves into the post target.
    for (const e of EFFECTS) {
      const { gl, args } = recGL()
      const fx = initFx(gl, 64, 48)
      const base = frameCost(gl, fx, zero(), args)
      frameCost(gl, fx, only(e), args) // first use allocates
      const cost = frameCost(gl, fx, only(e), args)
      expect(cost.binds - base.binds, e).toBe(want[e].binds)
      expect(cost.draws - base.draws, e).toBe(want[e].binds)
    }
  })

  it('without float buffers, tracers and stream bind no framebuffer at all', () => {
    for (const over of [{ getExtension: () => null }, { checkFramebufferStatus: () => 0 }]) {
      const { gl, args } = recGL(over)
      const fx = initFx(gl, 64, 48)
      expect(fx.float).toBe(false)
      for (const e of ['tracers', 'stream'] as const) {
        const cost = frameCost(gl, fx, only(e), args)
        expect(cost.binds, e).toBe(0)
      }
      expect(fx.tracers).toBe(null)
      expect(fx.stream).toBe(null)
    }
  })

  it('an effect at 0 frees its buffers; its next arrival reallocates them cleared', () => {
    const slot = { tracers: 'tracers', stream: 'stream', glow: 'glow', fringe: 'post', sheen: 'post' } as const
    for (const e of ['tracers', 'stream', 'glow', 'fringe', 'sheen'] as const) {
      const { gl, args, calls } = recGL()
      const fx = initFx(gl, 64, 48)
      const clears: number[] = []
      const held: boolean[] = []
      for (const v of [1, 0, 1, 1]) {
        args.length = 0
        const del = calls.filter((c) => c === 'deleteTexture').length
        renderFx(gl, fx, flower, only(e, v), U)
        clears.push(args.filter((c) => c.name === 'clear').length)
        held.push(fx[slot[e]] !== null)
        if (v === 0) expect(calls.filter((c) => c === 'deleteTexture').length - del, e).toBe(e === 'fringe' || e === 'sheen' ? 1 : 2)
      }
      // every (re)allocation clears its targets; steady frames clear nothing
      const n = e === 'fringe' || e === 'sheen' ? 1 : 2
      expect(clears, e).toEqual([n, 0, n, 0])
      expect(held, e).toEqual([true, false, true, true])
    }
  })

  it('resizeFx drops the buffers; the next use reallocates them cleared at the new size', () => {
    const { gl, args } = recGL()
    const fx = initFx(gl, 64, 48)
    const all: Strengths = { tracers: 1, fringe: 1, sheen: 1, moire: 1, stream: 1, glow: 1 }
    renderFx(gl, fx, flower, all, U)
    resizeFx(gl, fx, 32, 24)
    expect([fx.tracers, fx.stream, fx.glow, fx.post]).toEqual([null, null, null, null])
    args.length = 0
    renderFx(gl, fx, flower, all, U)
    const allocs = args.filter((c) => c.name === 'texImage2D' && c.a.length === 9)
    expect(allocs.map((c) => [c.a[3], c.a[4]])).toEqual(expect.arrayContaining([[32, 24], [16, 12], [8, 6]]))
    expect(args.filter((c) => c.name === 'clear').length).toBeGreaterThanOrEqual(7)
  })

  it('disposeFx deletes every texture, framebuffer, program and vertex array it created', () => {
    const { gl, calls } = recGL()
    const fx = initFx(gl, 64, 48)
    renderFx(gl, fx, flower, { tracers: 1, fringe: 1, sheen: 1, moire: 1, stream: 1, glow: 1 }, U)
    disposeFx(gl, fx)
    const n = (c: string) => calls.filter((x) => x === c).length
    expect(n('createTexture')).toBe(n('deleteTexture'))
    expect(n('createFramebuffer')).toBe(n('deleteFramebuffer'))
    expect(n('createProgram')).toBe(n('deleteProgram'))
    expect(n('createVertexArray')).toBe(n('deleteVertexArray'))
    expect(n('createTexture')).toBeGreaterThan(8)
  })

  it('moiré uploads its mask straight (not premultiplied), once allocated, and only when given', () => {
    const { gl, args } = recGL()
    const fx = initFx(gl, 64, 48)
    const mask = {} as TexImageSource
    const slots = new Float32Array(64)
    const mo = { mask, slots, count: 2, cx: 32, cy: 24, dpr: 1 }
    renderFx(gl, fx, flower, only('moire'), U)
    expect(args.filter((c) => c.a.at(-1) === mask)).toHaveLength(0)
    for (let i = 0; i < 2; i++) {
      args.length = 0
      renderFx(gl, fx, flower, only('moire'), U, mo)
      const up = args.findIndex((c) => c.a.at(-1) === mask)
      expect(args[up].name).toBe(i === 0 ? 'texImage2D' : 'texSubImage2D')
      const pre = args.slice(0, up).filter((c) => c.name === 'pixelStorei' && c.a[0] === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL).pop()
      expect(pre?.a[1]).toBe(false)
      expect(args.some((c) => c.name === 'uniform4fv' && c.a[1] === slots)).toBe(true)
      expect(args.filter((c) => c.name === 'drawArrays')).toHaveLength(1) // no extra pass
    }
    // a count of 0 is the same as no moiré, and shrinks the mask texture to one texel
    args.length = 0
    renderFx(gl, fx, flower, only('moire'), U, { ...mo, count: 0 })
    expect(args.filter((c) => c.a.at(-1) === mask)).toHaveLength(0)
    expect(args.some((c) => c.name === 'texImage2D' && c.a[3] === 1 && c.a[4] === 1 && c.a[8] === null)).toBe(true)
    expect(fx.maskAlloc).toBe(false)
    resizeFx(gl, fx, 32, 24)
    args.length = 0
    renderFx(gl, fx, flower, only('moire'), U, mo)
    expect(args.find((c) => c.a.at(-1) === mask)?.name).toBe('texImage2D')
    // a resize while moiré is on shrinks the old-size mask at once, so moiré going off next frame
    // does not strand it
    args.length = 0
    resizeFx(gl, fx, 16, 12)
    expect(args.some((c) => c.name === 'texImage2D' && c.a[3] === 1 && c.a[4] === 1 && c.a[8] === null)).toBe(true)
  })

  it('a paused repaint still runs the tracer pass (a paused edit brings a new flower)', () => {
    const { gl, args } = recGL()
    const fx = initFx(gl, 64, 48)
    renderFx(gl, fx, flower, only('tracers'), U)
    args.length = 0
    renderFx(gl, fx, flower, only('tracers'), { ...U, s: 0 })
    expect(args.filter((c) => c.name === 'bindFramebuffer' && c.a[1] !== null)).toHaveLength(1)
    expect(args.filter((c) => c.name === 'drawArrays')).toHaveLength(2)
  })

  it('the shader picks the below-centre base (slot .x) for p.y >= 0, matching maskBase(L, 0)', () => {
    const src = (readFileSync as (p: string, e: string) => string)('src/diversions/rosette/gl.ts', 'utf8')
    expect(src).toMatch(/\(p\.y >= 0\.0 \? S\.x : S\.y\)/)
  })

  it('stream fade is below 1 while running and its pass is skipped on a paused repaint', () => {
    for (const e of ['stream'] as const) {
      const { gl, args } = recGL({ getUniformLocation: (_p: unknown, name: string) => ({ name }) })
      const g = gl as unknown as Record<string, (...a: unknown[]) => unknown>
      const fades: number[] = []
      const inner = g.uniform1f
      g.uniform1f = (loc: unknown, v: unknown) => { if (loc && (loc as { name?: string }).name === 'u_fade') fades.push(v as number); return inner(loc, v) }
      const fx = initFx(gl, 64, 48)
      renderFx(gl, fx, flower, only(e), U)
      expect(fades.length, e).toBe(1)
      expect(fades[0], e).toBeLessThan(1)
      expect(fades[0], e).toBeGreaterThan(0.9)
      args.length = 0
      renderFx(gl, fx, flower, only(e), { ...U, s: 0 })
      expect(fades.length, e).toBe(1) // no pass ran
      expect(args.filter((c) => c.name === 'bindFramebuffer' && c.a[1] !== null), e).toHaveLength(0)
      expect(args.filter((c) => c.name === 'drawArrays'), e).toHaveLength(1)
    }
  })

  it('no shader calls pow() (a negative base is undefined in GLSL ES; the glow loop had one)', () => {
    const src = (readFileSync as (p: string, e: string) => string)('src/diversions/rosette/gl.ts', 'utf8')
    expect(src.length).toBeGreaterThan(1000)
    expect(src).not.toMatch(/\bpow\s*\(/)
  })

  it('disposeFx deletes nothing whose context was lost (the restored context would refuse)', () => {
    const { gl, calls } = recGL()
    const fx = initFx(gl, 64, 48)
    ;(gl as unknown as { isProgram: () => boolean }).isProgram = () => false
    calls.length = 0
    disposeFx(gl, fx)
    expect(calls.filter((c) => c.startsWith('delete'))).toHaveLength(0)
  })
})

