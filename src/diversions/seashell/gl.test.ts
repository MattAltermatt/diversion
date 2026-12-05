import { describe, expect, it, vi } from 'vitest'
import { mulberry32 } from '../../framework/rng'
import { makeGLContext } from '../../test-setup'
import { CELL_OPTIONS, WHORL_MAX, WHORL_MIN } from './constants'
import { FADE_INNER, capacityFor, lipAt, rowOffset, rowsPerTurn, tileLayout } from './geometry'
import { FS, disposeGL, initGL, render, textureLimit, writeRows, type RenderUniforms, type ShellGL } from './gl'
import { History } from './history'

const TAU = 2 * Math.PI
const f = Math.fround
const TAU_F = f(TAU)

// ---------------------------------------------------------------------------------------
// Shader mirror. `mirrorRelative` is FS's `spiral()` up to `off`, op for op, with every
// operation rounded to float32 — the shader's arithmetic, not JavaScript's. It receives only
// what the shader receives: the lip angle WRAPPED to [0, 2π) and fracRow.
// ---------------------------------------------------------------------------------------

interface Scene { k: number; whorl: number; rpt: number; fracRow: number; rimPx: number; newest: number }

function mirrorRelative(px: number, py: number, s: Scene, lipAngle: number) {
  const K = f(s.k), Q = f(1 / s.whorl), RPT = f(s.rpt), FR = f(s.fracRow), LA = f(lipAngle)
  const RIM = f(s.rimPx)
  const r = f(Math.hypot(f(px), f(py)))
  const L = f(f(Math.log(f(r / RIM))) / K)
  const phi = f(f(Math.atan2(f(py), f(px))) - LA)
  const m = Math.ceil(f(f(L - phi) / TAU_F))
  const th = f(phi + f(TAU_F * m))
  const e = f(Math.exp(f(K * f(L - th))))
  const u = f(f(e - Q) / f(f(1) - Q))
  const off = m * RPT + Math.floor(f(f(f(phi * RPT) / TAU_F) + FR))
  return { u, off }
}

/** The design the plan rejected: θ_now = (newest + fracRow)·dθ uploaded as a float and the
 *  pixel mapped in absolute θ, newest subtracted afterwards (the probe's own formulation). */
function mirrorAbsolute(px: number, py: number, s: Scene, thetaNow: number) {
  const K = f(s.k), Q = f(1 / s.whorl), RPT = f(s.rpt), TH = f(thetaNow), RIM = f(s.rimPx)
  const r = f(Math.hypot(f(px), f(py)))
  const L = f(f(f(Math.log(f(r / RIM))) / K) + TH)
  const ang = f(Math.atan2(f(py), f(px)))
  const m = Math.ceil(f(f(L - ang) / TAU_F))
  const th = f(ang + f(TAU_F * m))
  const e = f(Math.exp(f(K * f(L - th))))
  const u = f(f(e - Q) / f(f(1) - Q))
  const dRowAbs = f(f(th * RPT) / TAU_F)
  return { u, off: Math.floor(dRowAbs) - s.newest }
}

interface Sample { px: number; py: number; u: number; off: number; nearRow: boolean }

/** Float64 ground truth from geometry.ts, at `newest` rows of runtime. */
function samples(s: Scene, n: number, seed: number): { lipAngle: number; thetaNow: number; list: Sample[] } {
  const dTheta = TAU / s.rpt
  const thetaNow = (s.newest + s.fracRow) * dTheta
  const lipAngle = ((thetaNow % TAU) + TAU) % TAU // what the caller uploads (Lip-sweeps)
  const rnd = mulberry32(seed)
  const list: Sample[] = []
  while (list.length < n) {
    const rho = FADE_INNER * Math.exp(rnd() * Math.log(1 / FADE_INNER))
    const a = rnd() * TAU - Math.PI
    // Quarter-pixel positions: exactly the 2×2 supersample offsets, exact in float32.
    const px = Math.round(s.rimPx * rho * Math.cos(a) * 4) / 4
    const py = Math.round(s.rimPx * rho * Math.sin(a) * 4) / 4
    const r = Math.hypot(px, py)
    if (r > s.rimPx || r < 1) continue
    const L = Math.log(r / s.rimPx) / s.k
    const phi = Math.atan2(py, px) - lipAngle
    // A pixel on the turn boundary (u = 0 against u = 1) is legitimately either; skip it.
    const v = (L - phi) / TAU
    if (Math.abs(v - Math.round(v)) < 1e-4) continue
    const { dRow, u } = lipAt(L, phi, s.k, s.whorl, s.rpt)
    const x = dRow + s.fracRow
    list.push({ px, py, u, off: rowOffset(dRow, s.fracRow), nearRow: Math.abs(x - Math.round(x)) < 1e-3 })
  }
  return { lipAngle, thetaNow, list }
}

function scene(whorl: number): Scene {
  return {
    whorl, k: Math.log(whorl) / TAU, rpt: rowsPerTurn(240, whorl),
    fracRow: 0.37, rimPx: 900, newest: 1e7,
  }
}

const WHORLS = [WHORL_MIN, 4, WHORL_MAX]

describe('seashell gl — shader mirror', () => {
  it.each(WHORLS)('relative mapping in float32 matches float64 at 1e7 rows (whorl %d)', (whorl) => {
    const s = scene(whorl)
    const { lipAngle, list } = samples(s, 4000, 1234 + whorl)
    let maxDu = 0, offChecked = 0, offMismatch = 0
    for (const p of list) {
      const m = mirrorRelative(p.px, p.py, s, lipAngle)
      maxDu = Math.max(maxDu, Math.abs(m.u - p.u))
      if (!p.nearRow) {
        offChecked++
        if (m.off !== p.off) offMismatch++
      }
    }
    expect(offChecked).toBeGreaterThan(3500)
    expect(offMismatch).toBe(0)
    expect(maxDu).toBeLessThan(1e-4)
  })

  it.each(WHORLS)('the absolute-θ design breaks the same bound (whorl %d)', (whorl) => {
    // Non-vacuity: the bound above must be one an absolute row/θ cannot meet at 1e7 rows.
    const s = scene(whorl)
    const { thetaNow, list } = samples(s, 4000, 1234 + whorl)
    let maxDu = 0, offMismatch = 0
    for (const p of list) {
      const m = mirrorAbsolute(p.px, p.py, s, thetaNow)
      maxDu = Math.max(maxDu, Math.abs(m.u - p.u))
      if (!p.nearRow && m.off !== p.off) offMismatch++
    }
    expect(maxDu).toBeGreaterThan(1e-4)
    expect(offMismatch).toBeGreaterThan(0)
  })

  it('FS carries the mirrored lines verbatim', () => {
    // A tether, not proof: if these lines change, mirrorRelative must change with them.
    for (const line of [
      'float L = log(max(r, 1e-3) / uRimPx) / uK;',
      'float phi = atan(p.y, p.x) - uLipAngle;',
      'float m = ceil((L - phi) / TAU);',
      'float th = phi + TAU * m;',
      'float s = exp(uK * (L - th));',
      'float u = (s - uInvWhorl) / (1.0 - uInvWhorl);',
      'int off = int(m) * int(uRowsPerTurn) + int(floor(phi * uRowsPerTurn / TAU + uFracRow));',
    ]) expect(FS).toContain(line)
  })
})

describe('seashell gl — shader source', () => {
  it('declares no uniform named for an absolute row or θ', () => {
    const names = [...FS.matchAll(/^\s*uniform\s+\w+\s+(\w+)\s*;/gm)].map((m) => m[1])
    expect(names).toContain('uNewestSlot') // the parse found the declarations at all
    expect(names.length).toBeGreaterThan(15)
    const bad = names.filter((n) => n !== 'uNewestSlot' && /newest(Row|Index)|theta|absRow|totalRows/i.test(n))
    expect(bad).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------
// Mock-context tests
// ---------------------------------------------------------------------------------------

type Ev =
  | { kind: 'begin' }
  | { kind: 'align'; value: number }
  | { kind: 'sub'; x: number; y: number; w: number; h: number; bytes: Uint8Array }

function instrumented() {
  const gl = makeGLContext()
  const events: Ev[] = []
  vi.spyOn(gl, 'pixelStorei').mockImplementation((pname: number, value: number | boolean) => {
    if (pname === gl.UNPACK_ALIGNMENT) events.push({ kind: 'align', value: Number(value) })
  })
  vi.spyOn(gl, 'texSubImage2D').mockImplementation((...a: unknown[]) => {
    const [x, y, w, h] = a.slice(2, 6) as number[]
    const src = a[8] as Uint8Array
    const off = (a[9] as number | undefined) ?? 0
    // Copy NOW: the source is a reused staging buffer.
    events.push({ kind: 'sub', x, y, w, h, bytes: Uint8Array.from(src.subarray(off, off + w * h)) })
  })
  return { gl, events }
}

function filledHistory(cells: number, seed: number): History {
  const h = new History(capacityFor(cells), cells)
  const rnd = mulberry32(seed)
  for (let i = 0; i < h.data.length; i++) h.data[i] = rnd() < 0.4 ? 1 : 0
  return h
}

/** Replay the recorded uploads onto a virtual texture. */
function replay(res: ShellGL, subs: Extract<Ev, { kind: 'sub' }>[]): Uint8Array {
  const tex = new Uint8Array(res.texW * res.texH)
  for (const s of subs) {
    expect(s.h).toBe(1)
    expect(s.x + s.w).toBeLessThanOrEqual(res.texW)
    tex.set(s.bytes, s.y * res.texW + s.x)
  }
  return tex
}

describe('seashell gl — mock context', () => {
  it('allocates the tiled R8 texture once, texW × texH, NEAREST + CLAMP_TO_EDGE', () => {
    const gl = makeGLContext()
    const imgs: unknown[][] = []
    vi.spyOn(gl, 'texImage2D').mockImplementation((...a: unknown[]) => { imgs.push(a) })
    const params: [number, number][] = []
    vi.spyOn(gl, 'texParameteri').mockImplementation((_t: number, p: number, v: number) => { params.push([p, v]) })
    const cells = 240, capacity = capacityFor(cells)
    const { texW, texH } = tileLayout(cells, capacity)
    const res = initGL(gl, cells, capacity)
    writeRows(gl, res, filledHistory(cells, 1), 0, 50)
    render(gl, res, uniforms(res, 50))
    expect(imgs.length).toBe(1)
    expect(imgs[0].slice(2, 9)).toEqual([gl.R8, texW, texH, 0, gl.RED, gl.UNSIGNED_BYTE, null])
    expect(params).toEqual(expect.arrayContaining([
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]))
    expect(gl.calls).not.toContain('texStorage2D')
  })

  const CASES: [string, (cap: number, cols: number) => number, (cap: number, cols: number) => number][] = [
    ['near a line end', (_c, cols) => cols * 5 - 3, () => 100],
    ['near the ring end (wraps)', (cap) => cap - 5, () => 100],
    ['a single row mid-line', (_c, cols) => cols * 3 + 4, () => 1],
    ['the whole ring from a mid-line slot', (_c, cols) => cols * 7 + 2, (cap) => cap],
  ]

  for (const cells of CELL_OPTIONS.map(Number)) {
    it.each(CASES)(`writeRows at ${cells} cells: %s — bounded calls, exact bytes, alignment first`, (_n, startOf, countOf) => {
      const { gl, events } = instrumented()
      const h = filledHistory(cells, cells)
      const res = initGL(gl, cells, h.capacity)
      const start = startOf(h.capacity, res.cols)
      const count = countOf(h.capacity, res.cols)
      events.length = 0
      events.push({ kind: 'begin' })
      writeRows(gl, res, h, start, count)

      // UNPACK_ALIGNMENT = 1 set inside this call, before its first upload.
      const firstSub = events.findIndex((e) => e.kind === 'sub')
      expect(firstSub).toBeGreaterThan(0)
      const aligns = events.slice(0, firstSub).filter((e) => e.kind === 'align')
      expect(aligns.length).toBeGreaterThan(0)
      expect(aligns.at(-1)).toEqual({ kind: 'align', value: 1 })
      expect(events.slice(firstSub).some((e) => e.kind === 'align' && e.value !== 1)).toBe(false)

      const subs = events.filter((e): e is Extract<Ev, { kind: 'sub' }> => e.kind === 'sub')
      expect(subs.length).toBeLessThanOrEqual(Math.ceil(count / res.cols) + 2)

      // Every uploaded slot holds history.data ×255; nothing outside them was touched.
      const tex = replay(res, subs)
      const touched = new Set<number>()
      for (let j = 0; j < count; j++) {
        const slot = (start + j) % h.capacity
        touched.add(slot)
        const x0 = (slot % res.cols) * cells, y = Math.floor(slot / res.cols)
        for (let i = 0; i < cells; i++) {
          if (tex[y * res.texW + x0 + i] !== h.data[slot * cells + i] * 255) {
            throw new Error(`slot ${slot} cell ${i}: ${tex[y * res.texW + x0 + i]} ≠ ${h.data[slot * cells + i] * 255}`)
          }
        }
      }
      const uploadedBytes = subs.reduce((a, s) => a + s.w, 0)
      expect(uploadedBytes).toBe(touched.size * cells)
    })
  }

  it('render draws with filled = 0 and sets the viewport to the drawing buffer', () => {
    const gl = makeGLContext()
    const vp = vi.spyOn(gl, 'viewport')
    const res = initGL(gl, 120, capacityFor(120))
    const u = uniforms(res, 0)
    u.newestSlot = -1 // History before its first push
    render(gl, res, u)
    expect(vp).toHaveBeenCalledWith(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    expect(gl.calls).toContain('drawArrays')
  })

  it('passes colours through LINEAR, untouched', () => {
    const gl = makeGLContext()
    const res = initGL(gl, 120, capacityFor(120))
    const seen: number[][] = []
    vi.spyOn(gl, 'uniform3f').mockImplementation((...a: unknown[]) => { seen.push(a.slice(1) as number[]) })
    const u = uniforms(res, 10)
    render(gl, res, u)
    expect(seen).toEqual([u.shell, u.pigment, u.background, u.sutureTone, u.centreTone])
  })

  it('disposeGL deletes every object initGL created', () => {
    const gl = makeGLContext()
    const res = initGL(gl, 240, capacityFor(240))
    render(gl, res, uniforms(res, 0))
    disposeGL(gl, res)
    const count = (name: string) => gl.calls.filter((c: string) => c === name).length
    for (const [make, del] of [['createTexture', 'deleteTexture'], ['createProgram', 'deleteProgram'],
      ['createShader', 'deleteShader'], ['createVertexArray', 'deleteVertexArray'],
      ['createBuffer', 'deleteBuffer'], ['createFramebuffer', 'deleteFramebuffer']]) {
      expect(`${del} ×${count(del)}`).toBe(`${del} ×${count(make)}`)
    }
    expect(count('createTexture')).toBe(1)
    expect(count('createVertexArray')).toBe(1)
  })
})

function uniforms(res: ShellGL, filled: number): RenderUniforms {
  const whorl = 4
  return {
    newestSlot: Math.max(0, filled - 1), filled, fracRow: 0.25, lipAngle: 1,
    k: Math.log(whorl) / TAU, whorl, rowsPerTurn: rowsPerTurn(res.cells, whorl),
    capacity: res.capacity, cols: res.cols, cells: res.cells, rimPx: 140, center: [150, 75],
    fadeIn: 0.5, view: 0,
    shell: [0.8, 0.7, 0.6], pigment: [0.2, 0.05, 0.01], background: [0.003, 0.003, 0.002],
    sutureTone: [0.1, 0.06, 0.03], centreTone: [0.3, 0.25, 0.2], suture: 1,
  }
}

describe('seashell gl: texture limit', () => {
  it('throws rather than rendering a silent blank when the GPU cannot hold the texture', () => {
    const gl = makeGLContext() as unknown as WebGL2RenderingContext & {
      getParameter: (p: number) => number
      MAX_TEXTURE_SIZE: number
    }
    gl.MAX_TEXTURE_SIZE = 0x0d33
    gl.getParameter = () => 2048
    // Tiled to the real limit, 120 and 240 cells fit a 2048 GPU; 480 cannot, and says so.
    for (const cells of [120, 240]) {
      const lim = textureLimit(gl)
      expect(lim).toBe(2048)
      const { texW, texH } = tileLayout(cells, capacityFor(cells, lim), lim)
      expect(Math.max(texW, texH)).toBeLessThanOrEqual(2048)
      expect(() => initGL(gl, cells, capacityFor(cells, lim), lim)).not.toThrow()
    }
    expect(() => initGL(gl, 480, capacityFor(480, 2048), 2048)).toThrow(/2048/)
    gl.getParameter = () => 16384
    expect(textureLimit(gl)).toBe(4096)
  })
})
