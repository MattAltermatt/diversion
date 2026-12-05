// The renderer: the history ring as a tiled R8 texture, and one fullscreen fragment pass that
// inverse-maps every pixel to (row, cell) on the log spiral (or the flat strip).
//
// ⚠️ HOURS OF RUNTIME. The shader only ever sees quantities RELATIVE to the newest row: the
// lip's angle (wrapped to [0, 2π) by the caller), the sub-row fraction, and the newest row's
// ring SLOT (bounded by capacity). An absolute θ or row index grows without bound, and in
// float32 its ulp passes 1e-3 rad within hours — the picture would start to shimmer. The
// `shader mirror` test in gl.test.ts pins this with a Math.fround re-evaluation at 1e7 rows.
//
// ⚠️ Allocate with `texImage2D`, never `texStorage2D`: `makeGLContext()` in src/test-setup.ts
// has no `texStorage2D`, and diversionSmoke sweeps every diversion through that mock.
import type { History } from './history'
import type { LinearRGB } from './colors'
import { FADE_WIDTH, MAX_TEX, tileLayout } from './geometry'

export interface ShellGL {
  prog: WebGLProgram
  vao: WebGLVertexArrayObject
  tex: WebGLTexture
  cells: number
  capacity: number
  cols: number
  texW: number
  texH: number
  /** One texture line of bytes, reused by every upload — writeRows allocates nothing. */
  staging: Uint8Array
  loc: Record<string, WebGLUniformLocation | null>
}

export interface RenderUniforms {
  /** Ring slot of the newest row (History.newest); ignored while filled = 0. */
  newestSlot: number
  /** Rows written (History.filled). 0 draws background + centre tone only (warm-up). */
  filled: number
  /** How far the lip has grown into the next row, [0, 1). */
  fracRow: number
  /** Where the lip points on screen, [0, 2π) — screen angle, y down (atan2(dy, dx) in
   *  canvas coordinates). The caller computes it per motion mode, already wrapped. */
  lipAngle: number
  /** ln(whorl) / 2π. */
  k: number
  whorl: number
  rowsPerTurn: number
  capacity: number
  cols: number
  cells: number
  /** Rim radius in device px. */
  rimPx: number
  /** Spiral centre in device px, origin top-left, y down. */
  center: [number, number]
  /** fadeInner(filled, rowsPerTurn, whorl) — computed in JS so the shader never needs an
   *  absolute row. Fraction of rimPx. */
  fadeIn: number
  /** 0 spiral, 1 flat strip. */
  view: 0 | 1
  shell: LinearRGB
  pigment: LinearRGB
  background: LinearRGB
  sutureTone: LinearRGB
  centreTone: LinearRGB
  suture: 0 | 1
}

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

/** Exported so the test can grep the uniform declarations. Every line of `spiral()` up to
 *  `off` is mirrored op-for-op by `mirrorRelative` in gl.test.ts — change both together. */
export const FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uHist;      // R8, tiled ring: slot s at x = (s % cols)·cells, y = s / cols
uniform vec2  uRes;           // drawing buffer, device px
uniform vec2  uCenter;        // device px, origin top-left, y down
uniform float uRimPx;
uniform float uK;
uniform float uInvWhorl;
uniform float uRowsPerTurn;
uniform float uFracRow;       // [0, 1)
uniform float uLipAngle;      // [0, 2π), wrapped by the caller
uniform float uFadeIn;        // fraction of uRimPx
uniform float uFadeWidth;
uniform int   uNewestSlot;
uniform int   uFilled;
uniform int   uCapacity;
uniform int   uCols;
uniform int   uCells;
uniform int   uView;
uniform int   uSuture;
uniform vec3  uShell;
uniform vec3  uPigment;
uniform vec3  uBackground;
uniform vec3  uSutureTone;
uniform vec3  uCentreTone;
out vec4 fragColor;

const float TAU = 6.283185307179586;

vec3 encodeSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// off in (-filled, 0], so newestSlot + off + capacity is never negative: GLSL's % is
// undefined for negative operands.
bool pigmentAt(int off, int cell) {
  int slot = (uNewestSlot + off + uCapacity) % uCapacity;
  ivec2 t = ivec2((slot % uCols) * uCells + cell, slot / uCols);
  return texelFetch(uHist, t, 0).r > 0.5;
}

// p: device px from the centre, y down.
vec3 spiral(vec2 p) {
  float r = length(p);
  if (r > uRimPx) return uBackground;
  float L = log(max(r, 1e-3) / uRimPx) / uK;
  float phi = atan(p.y, p.x) - uLipAngle;
  float m = ceil((L - phi) / TAU);
  float th = phi + TAU * m;
  float s = exp(uK * (L - th));
  float u = (s - uInvWhorl) / (1.0 - uInvWhorl);
  // off = floor(dRow + fracRow) with dRow = th·rowsPerTurn/2π, split so the whole turns
  // (m·rowsPerTurn) are exact integer arithmetic: dRow reaches ~15,000 rows deep in the
  // shell, where a float32 ulp is 1e-3 of a row, and one sample in 4,000 picked the wrong
  // row. The fractional part stays within 1.5 turns of rows.
  int off = int(m) * int(uRowsPerTurn) + int(floor(phi * uRowsPerTurn / TAU + uFracRow));
  if (off >= 1) return uBackground;
  vec3 c;
  if (off <= -uFilled) {
    c = uCentreTone;
  } else {
    int cell = clamp(int(floor(u * float(uCells))), 0, uCells - 1);
    c = pigmentAt(off, cell) ? uPigment : uShell;
    if (uSuture == 1) {
      // du per device px across the whorl at this radius: r = rOuter·s, u is linear in s.
      float duPx = s / (r * (1.0 - uInvWhorl));
      c = mix(uSutureTone, c, smoothstep(0.75 * duPx, 1.75 * duPx, u));
    }
  }
  return mix(uCentreTone, c, smoothstep(uFadeIn, uFadeIn + uFadeWidth, r / uRimPx));
}

// q: device px from the top-left. Newest row at the top, square cells, scrolling down as
// the lip grows: off = floor(fracRow - y / cellPx), the same rule as the spiral.
vec3 flatView(vec2 q) {
  float cellPx = uRes.x / float(uCells);
  int off = int(floor(uFracRow - q.y / cellPx));
  if (off >= 1 || off <= -uFilled) return uBackground;
  int cell = clamp(int(floor(q.x / cellPx)), 0, uCells - 1);
  return pigmentAt(off, cell) ? uPigment : uShell;
}

void main() {
  vec2 q0 = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 q = q0 + (vec2(float(i & 1), float(i >> 1)) - 0.5) * 0.5;
    acc += uView == 1 ? flatView(q) : spiral(q - uCenter);
  }
  fragColor = vec4(encodeSrgb(acc * 0.25), 1.0);
}`

const UNIFORMS = ['uHist', 'uRes', 'uCenter', 'uRimPx', 'uK', 'uInvWhorl', 'uRowsPerTurn',
  'uFracRow', 'uLipAngle', 'uFadeIn', 'uFadeWidth', 'uNewestSlot', 'uFilled', 'uCapacity',
  'uCols', 'uCells', 'uView', 'uSuture', 'uShell', 'uPigment', 'uBackground', 'uSutureTone',
  'uCentreTone']

function link(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER)!
  gl.shaderSource(vs, VS)
  gl.compileShader(vs)
  const fs = gl.createShader(gl.FRAGMENT_SHADER)!
  gl.shaderSource(fs, FS)
  gl.compileShader(fs)
  const p = gl.createProgram()!
  gl.attachShader(p, vs)
  gl.attachShader(p, fs)
  gl.linkProgram(p)
  // Throw, so AnimationHost routes a dead program to the error boundary instead of a black
  // canvas with per-frame validation spam (soap-film/gl.ts carries the same note).
  const error = !gl.getShaderParameter(vs, gl.COMPILE_STATUS)
    ? `seashell vertex shader: ${gl.getShaderInfoLog(vs)}`
    : !gl.getShaderParameter(fs, gl.COMPILE_STATUS)
      ? `seashell fragment shader: ${gl.getShaderInfoLog(fs)}`
      : !gl.getProgramParameter(p, gl.LINK_STATUS)
        ? `seashell link: ${gl.getProgramInfoLog(p)}`
        : null
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (error) {
    gl.deleteProgram(p)
    throw new Error(error)
  }
  return p
}

/** The texture size the layout may use on this GPU: its own limit, capped at MAX_TEX.
 *  WebGL2 guarantees only 2048, and tiling to the real limit keeps 120 and 240 cells
 *  working there (only 480 cells cannot fit). */
export function textureLimit(gl: WebGL2RenderingContext): number {
  const real = gl.getParameter?.(gl.MAX_TEXTURE_SIZE) as number | undefined
  return typeof real === 'number' && real > 0 ? Math.min(MAX_TEX, real) : MAX_TEX
}

export function initGL(
  gl: WebGL2RenderingContext,
  cells: number,
  capacity: number,
  maxTex = MAX_TEX,
): ShellGL {
  const { cols, texW, texH } = tileLayout(cells, capacity, maxTex)
  // WebGL2 only guarantees 2048. A too-large texImage2D is INVALID_VALUE and leaves the
  // texture incomplete, which renders a pigment-free shell with no error at all — a
  // silent blank is worse than a throw, which the route's error boundary surfaces.
  if (Math.max(texW, texH) > maxTex) {
    throw new Error(`Seashell needs a ${texW}×${texH} texture; this GPU allows ${maxTex}.`)
  }
  const prog = link(gl)
  const vao = gl.createVertexArray()!
  const tex = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, tex)
  // texelFetch ignores filtering, but NEAREST keeps the R8 texture complete without mips.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  // null data: WebGL2 zero-initialises, so never-written slots read as "no pigment".
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, texW, texH, 0, gl.RED, gl.UNSIGNED_BYTE, null)
  return {
    prog, vao, tex, cells, capacity, cols, texW, texH,
    staging: new Uint8Array(texW),
    loc: Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(prog, n)])),
  }
}

/**
 * Upload `count` consecutive ring slots starting at `fromSlot`, wrapping at the ring's end.
 * One `texSubImage2D` per run of slots on one texture line, so N rows cost at most
 * ceil(N/cols) + 1 calls (capacity is a whole number of lines, so the ring wrap always falls
 * on a line end and adds none). Pigment 0/1 is stored as 0/255.
 */
export function writeRows(
  gl: WebGL2RenderingContext,
  res: ShellGL,
  history: History,
  fromSlot: number,
  count: number,
): void {
  const { cells, cols, capacity, staging } = res
  let left = Math.min(count, capacity)
  if (left <= 0) return
  let slot = ((fromSlot % capacity) + capacity) % capacity
  const src = history.data
  gl.bindTexture(gl.TEXTURE_2D, res.tex)
  // cells need not be a multiple of 4; the default alignment of 4 would skew every line.
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  while (left > 0) {
    const col = slot % cols
    const run = Math.min(left, cols - col)
    const n = run * cells
    const base = slot * cells
    for (let i = 0; i < n; i++) staging[i] = src[base + i] ? 255 : 0
    gl.texSubImage2D(gl.TEXTURE_2D, 0, col * cells, Math.floor(slot / cols), n, 1,
      gl.RED, gl.UNSIGNED_BYTE, staging, 0)
    slot = (slot + run) % capacity
    left -= run
  }
}

export function render(gl: WebGL2RenderingContext, res: ShellGL, u: RenderUniforms): void {
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
  const l = res.loc
  gl.viewport(0, 0, w, h)
  gl.useProgram(res.prog)
  gl.bindVertexArray(res.vao)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, res.tex)
  gl.uniform1i(l.uHist, 0)
  gl.uniform2f(l.uRes, w, h)
  gl.uniform2f(l.uCenter, u.center[0], u.center[1])
  gl.uniform1f(l.uRimPx, u.rimPx)
  gl.uniform1f(l.uK, u.k)
  gl.uniform1f(l.uInvWhorl, 1 / u.whorl)
  gl.uniform1f(l.uRowsPerTurn, u.rowsPerTurn)
  gl.uniform1f(l.uFracRow, u.fracRow)
  gl.uniform1f(l.uLipAngle, u.lipAngle)
  gl.uniform1f(l.uFadeIn, u.fadeIn)
  gl.uniform1f(l.uFadeWidth, FADE_WIDTH)
  gl.uniform1i(l.uNewestSlot, Math.max(0, u.newestSlot))
  gl.uniform1i(l.uFilled, u.filled)
  gl.uniform1i(l.uCapacity, u.capacity)
  gl.uniform1i(l.uCols, u.cols)
  gl.uniform1i(l.uCells, u.cells)
  gl.uniform1i(l.uView, u.view)
  gl.uniform1i(l.uSuture, u.suture)
  // Colours arrive LINEAR (colors.ts toLinear); the shader averages in linear and encodes.
  gl.uniform3f(l.uShell, ...u.shell)
  gl.uniform3f(l.uPigment, ...u.pigment)
  gl.uniform3f(l.uBackground, ...u.background)
  gl.uniform3f(l.uSutureTone, ...u.sutureTone)
  gl.uniform3f(l.uCentreTone, ...u.centreTone)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

export function disposeGL(gl: WebGL2RenderingContext, res: ShellGL): void {
  gl.deleteProgram(res.prog)
  gl.deleteVertexArray(res.vao)
  gl.deleteTexture(res.tex)
}
