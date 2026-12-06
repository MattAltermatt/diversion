/** Rosette's GL side. The flower is painted in 2D into a transparent offscreen canvas (never read
 *  back: a read-back canvas falls to software raster, measured at 89–106 ms a frame), uploaded
 *  premultiplied once per frame, and composited over the background here, with the effects:
 *
 *  - tracers: full-res float ping-pong, `next = max(prev · e^(−s/1.1), flower)`;
 *  - stream: half-res float ping-pong, zoomed, swirled, blurred, hue-turned and faded each step,
 *    with the flower injected; screened behind the flower and lightly over it;
 *  - glow: a quarter-res blurred copy, screened behind and over;
 *  - moiré: two 4 px stripe sets per copy of a moiré layer, drawn analytically in the composite
 *    from an index mask the 2D side paints (slot and copy codes), at each copy's own angle — the
 *    2D pattern fills this replaces cost ~95 dropped frames in 10 s at the densest form;
 *  - fringe and sheen: a final post pass over the composite.
 *
 *  Everything blends in the 2D canvas's own sRGB-encoded space, so at zero strength the output is
 *  the 2D flower over the background, pixel for pixel. Feedback buffers are float: an 8-bit buffer
 *  rounds a slow fade to nothing and freezes it into hard ghosts. Each effect's buffers exist only
 *  while it is on (allocated cleared on arrival, freed when it reaches 0), so a piece with the
 *  effects off holds only the flower texture. */

import type { Strengths } from './weather'
import { COPY_STEP, MOIRE_SLOTS, SLOT_STEP } from './draw'
export type { Strengths } from './weather'

/** This frame's moiré: the index mask (same size as the flower) and two vec4s per moiré layer,
 *  `[first-copy angle below the centre line, above it, 2π/n, swing]` then `[strength, 0, 0, 0]`,
 *  strength already folding in the stripe ink's alpha. */
export interface MoireIn {
  mask: TexImageSource
  slots: Float32Array
  count: number
  /** The flower's centre in CSS px, and device px per CSS px. */
  cx: number
  cy: number
  dpr: number
}

export interface FxUniforms {
  /** This frame's step in seconds of piece time (dt/1000 · tempo). */
  s: number
  /** The effect clock, wrapped (plasma precedent). */
  phase: number
  /** Background, 0..1 sRGB-encoded, the same space the 2D canvas blends in. */
  bg: [number, number, number]
}

interface Prog {
  program: WebGLProgram
  locs: Record<string, WebGLUniformLocation | null>
}

interface Target {
  tex: WebGLTexture
  fbo: WebGLFramebuffer
  w: number
  h: number
}

type Feedback = 'tracers' | 'stream'

export interface FxGL {
  /** Float colour buffers are renderable; without them tracers and stream never run. */
  float: boolean
  w: number
  h: number
  vao: WebGLVertexArrayObject
  flowerTex: WebGLTexture
  /** The flower texture has storage at the current size (texSubImage2D from then on). */
  flowerAlloc: boolean
  maskTex: WebGLTexture
  maskAlloc: boolean
  progs: Record<'composite' | 'tracers' | 'stream' | 'glowH' | 'glowV' | 'post', Prog>
  tracers: [Target, Target] | null
  stream: [Target, Target] | null
  glow: [Target, Target] | null
  post: Target | null
}

const TRACER_TAU = 1.1
const STREAM = { grow: 0.1, swirl: 0.03, tau: 4, inject: 0.5, hue: 20, over: 0.2 }
const GLOW_OVER = 0.3
const FRINGE = 0.014
const SHEEN = 0.33
/** The stripe ink, sRGB-encoded (the old pattern's rgba(8,4,14,·)). */
const MOIRE_INK = [8 / 255, 4 / 255, 14 / 255] as const

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

// The flower canvas is top-down and GL is bottom-up: the flip lives wherever `u_flower` is
// sampled, and only there (FBO textures stay in GL orientation).
const FLOWER_UV = `
vec2 flowerUv(vec2 uv) { return vec2(uv.x, 1.0 - uv.y); }`

const COMPOSITE = `#version 300 es
precision highp float;
uniform sampler2D u_flower, u_tracers, u_stream, u_glow, u_mask;
uniform vec2 u_res;
uniform vec3 u_bg;
uniform float u_kTr, u_kStream, u_kGlow, u_streamOver, u_glowOver;
uniform vec4 u_slots[${2 * MOIRE_SLOTS}];
uniform int u_count;
uniform vec2 u_centre;
uniform float u_dpr;
uniform vec3 u_ink;
out vec4 o;
${FLOWER_UV}
vec3 screen(vec3 a, vec3 p) { return a + p - a * p; }
// Dark rows [0, 1.4) of every 4 CSS px: the running integral, so a pixel-wide box filter is exact.
float stripeInt(float y) { float k = floor(y / 4.0); return k * 1.4 + clamp(y - k * 4.0, 0.0, 1.4); }
float stripe(float y, float w) { return (stripeInt(y + 0.5 * w) - stripeInt(y - 0.5 * w)) / w; }
void main() {
  ivec2 sz = textureSize(u_flower, 0);
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec2 uv = gl_FragCoord.xy / u_res;
  vec4 f = texelFetch(u_flower, ivec2(px.x, sz.y - 1 - px.y), 0);
  vec3 col = u_bg;
  vec3 st = u_kStream > 0.0 ? min(texture(u_stream, uv).rgb, 1.0) : vec3(0.0);
  vec3 gw = u_kGlow > 0.0 ? texture(u_glow, uv).rgb : vec3(0.0);
  col = screen(col, st * u_kStream);
  col = screen(col, gw * u_kGlow);
  if (u_kTr > 0.0) f = mix(f, min(texture(u_tracers, uv), 1.0), u_kTr);
  if (u_count > 0) {
    // Unpremultiplied codes (see draw.ts maskStyle): red = slot, green = the copy's place in its
    // half's paint order; each rounded to the nearest code.
    vec4 m = texelFetch(u_mask, ivec2(px.x, sz.y - 1 - px.y), 0);
    int slot = int(floor(m.r * 255.0 / ${SLOT_STEP.toFixed(1)} + 0.5));
    if (m.a > 0.004 && slot < u_count) {
      // [2s] = (first-copy angle below the centre line, above it, 2π/n, swing); [2s+1].x = strength
      vec4 S = u_slots[2 * slot];
      float strength = u_slots[2 * slot + 1].x;
      // CSS px, y down, from the flower's centre: the space the stripes were laid out in.
      vec2 p = vec2(gl_FragCoord.x, float(sz.y) - gl_FragCoord.y) / u_dpr - u_centre;
      float th = (p.y >= 0.0 ? S.x : S.y) + floor(m.g * 255.0 / ${COPY_STEP.toFixed(1)} + 0.5) * S.z;
      float w = 1.0 / u_dpr;
      for (int i = 0; i < 2; i++) {
        float a = th + float(i) * S.w;
        float k = strength * m.a * stripe(dot(p, vec2(-sin(a), cos(a))), w);
        f = vec4(f.rgb * (1.0 - k) + u_ink * k, f.a * (1.0 - k) + k);
      }
    }
  }
  col = col * (1.0 - f.a) + f.rgb;
  col = screen(col, st * u_kStream * u_streamOver);
  col = screen(col, gw * u_kGlow * u_glowOver);
  o = vec4(col, 1.0);
}`

const TRACERS = `#version 300 es
precision highp float;
uniform sampler2D u_prev, u_flower;
uniform vec2 u_res;
uniform float u_fade;
out vec4 o;
${FLOWER_UV}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  o = max(texture(u_prev, uv) * u_fade, texture(u_flower, flowerUv(uv)));
}`

// One step of the wake: sample the previous buffer zoomed toward the centre (so light flows out),
// swirled, blurred by a 5-tap cross, hue-turned (the CSS hue-rotate matrix), faded, then add the
// flower. Clamped at 1 so a bright flower cannot run the buffer away.
const STREAM_FS = `#version 300 es
precision highp float;
uniform sampler2D u_prev, u_flower;
uniform vec2 u_res;
uniform float u_zoom, u_swirl, u_blur, u_hue, u_fade, u_inject;
out vec4 o;
${FLOWER_UV}
vec3 hueRot(vec3 c, float a) {
  float cs = cos(a), sn = sin(a);
  mat3 m = mat3(
    0.213 + cs * 0.787 - sn * 0.213, 0.213 - cs * 0.213 + sn * 0.143, 0.213 - cs * 0.213 - sn * 0.787,
    0.715 - cs * 0.715 - sn * 0.715, 0.715 + cs * 0.285 + sn * 0.140, 0.715 - cs * 0.715 + sn * 0.715,
    0.072 - cs * 0.072 + sn * 0.928, 0.072 - cs * 0.072 - sn * 0.283, 0.072 + cs * 0.928 + sn * 0.072);
  return max(m * c, 0.0);
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 asp = vec2(u_res.x / u_res.y, 1.0);
  vec2 c = (uv - 0.5) * asp / u_zoom;
  float cs = cos(-u_swirl), sn = sin(-u_swirl);
  c = vec2(cs * c.x - sn * c.y, sn * c.x + cs * c.y);
  vec2 q = c / asp + 0.5;
  vec2 d = u_blur / u_res;
  vec4 p = 0.4 * texture(u_prev, q)
    + 0.15 * (texture(u_prev, q + vec2(d.x, 0.0)) + texture(u_prev, q - vec2(d.x, 0.0))
    + texture(u_prev, q + vec2(0.0, d.y)) + texture(u_prev, q - vec2(0.0, d.y)));
  p.rgb = hueRot(p.rgb, u_hue);
  p *= u_fade;
  o = min(p + texture(u_flower, flowerUv(uv)) * u_inject, 1.0);
}`

// Separable 9-tap gaussian. The horizontal pass reads the full-res flower directly and folds in
// a small vertical box, so the downsample and the first blur are one draw.
const GLOW_H = `#version 300 es
precision highp float;
uniform sampler2D u_flower;
uniform vec2 u_res;
uniform float u_sigma;
uniform vec2 u_src;
out vec4 o;
${FLOWER_UV}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float stp = u_sigma * 0.75 / u_res.x;
  vec2 dy = vec2(0.0, 1.5 / u_src.y);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int i = -4; i <= 4; i++) {
    float x = float(i) * 0.75; // x * x: a power of a negative base is undefined in GLSL ES
    float w = exp(-0.5 * x * x);
    vec2 q = uv + vec2(float(i) * stp, 0.0);
    acc += w * 0.5 * (texture(u_flower, flowerUv(q + dy)) + texture(u_flower, flowerUv(q - dy)));
    wsum += w;
  }
  o = acc / wsum;
}`

const GLOW_V = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_res;
uniform float u_sigma;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float stp = u_sigma * 0.75 / u_res.y;
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int i = -4; i <= 4; i++) {
    float x = float(i) * 0.75; // x * x: a power of a negative base is undefined in GLSL ES
    float w = exp(-0.5 * x * x);
    acc += w * texture(u_src, uv + vec2(0.0, float(i) * stp));
    wsum += w;
  }
  o = acc / wsum;
}`

// Fringe splits red and blue along the radius; sheen screens a slowly drifting thin-film
// palette over the shapes only (masked by the flower's alpha).
const POST = `#version 300 es
precision highp float;
uniform sampler2D u_img, u_flower;
uniform vec2 u_res;
uniform float u_fringe, u_sheen, u_t;
out vec4 o;
${FLOWER_UV}
void main() {
  vec2 q = gl_FragCoord.xy / u_res;
  float asp = u_res.x / u_res.y;
  vec3 col;
  if (u_fringe > 0.0) {
    vec2 d = (q - 0.5) * u_fringe;
    col = vec3(texture(u_img, q - d).r, texture(u_img, q).g, texture(u_img, q + d).b);
  } else col = texture(u_img, q).rgb;
  if (u_sheen > 0.0) {
    vec2 c = (vec2(q.x, 1.0 - q.y) - 0.5) * vec2(asp, 1.0);
    float th = 0.5 + 0.5 * sin(c.x * 3.1 + u_t * 0.11) * sin(c.y * 2.7 - u_t * 0.09)
             + 0.35 * sin(length(c) * 9.0 - u_t * 0.17);
    vec3 film = 0.5 + 0.5 * cos(6.2832 * (th * 1.6 + vec3(0.0, 0.33, 0.67)));
    float m = texture(u_flower, flowerUv(q)).a;
    col = mix(col, 1.0 - (1.0 - col) * (1.0 - film * 0.55), u_sheen * m);
  }
  o = vec4(col, 1.0);
}`

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh)
    gl.deleteShader(sh)
    throw new Error(`Rosette shader compile failed: ${log}`)
  }
  return sh
}

function program(gl: WebGL2RenderingContext, frag: string, uniforms: string[]): Prog {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT)
  let fs: WebGLShader
  try {
    fs = compile(gl, gl.FRAGMENT_SHADER, frag)
  } catch (e) {
    gl.deleteShader(vs)
    throw e
  }
  const p = gl.createProgram()!
  gl.attachShader(p, vs)
  gl.attachShader(p, fs)
  gl.linkProgram(p)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p)
    gl.deleteProgram(p)
    throw new Error(`Rosette program link failed: ${log}`)
  }
  const locs: Prog['locs'] = {}
  for (const u of uniforms) locs[u] = gl.getUniformLocation(p, u)
  return { program: p, locs }
}

function texture(gl: WebGL2RenderingContext, filter: number): WebGLTexture {
  const t = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return t
}

function clearBound(gl: WebGL2RenderingContext): void {
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
}

function target(gl: WebGL2RenderingContext, w: number, h: number, float: boolean): Target {
  const tex = texture(gl, gl.LINEAR)
  if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  const fbo = gl.createFramebuffer()!
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
  clearBound(gl)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  return { tex, fbo, w, h }
}

function freeTarget(gl: WebGL2RenderingContext, t: Target | null): void {
  if (!t) return
  gl.deleteFramebuffer(t.fbo)
  gl.deleteTexture(t.tex)
}

/** Float targets need the extension AND a framebuffer that actually completes with one. */
function probeFloat(gl: WebGL2RenderingContext): boolean {
  if (!gl.getExtension('EXT_color_buffer_float')) return false
  const tex = texture(gl, gl.NEAREST)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null)
  const fbo = gl.createFramebuffer()!
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.deleteFramebuffer(fbo)
  gl.deleteTexture(tex)
  return ok
}

const half = (n: number) => Math.max(1, Math.ceil(n / 2))
const quarter = (n: number) => Math.max(1, Math.ceil(n / 4))

export function initFx(gl: WebGL2RenderingContext, w: number, h: number): FxGL {
  const res = ['u_res']
  const progs = {
    composite: program(gl, COMPOSITE, [...res, 'u_flower', 'u_tracers', 'u_stream', 'u_glow', 'u_bg', 'u_kTr', 'u_kStream', 'u_kGlow', 'u_streamOver', 'u_glowOver', 'u_mask', 'u_slots', 'u_count', 'u_centre', 'u_dpr', 'u_ink']),
    tracers: program(gl, TRACERS, [...res, 'u_prev', 'u_flower', 'u_fade']),
    stream: program(gl, STREAM_FS, [...res, 'u_prev', 'u_flower', 'u_zoom', 'u_swirl', 'u_blur', 'u_hue', 'u_fade', 'u_inject']),
    glowH: program(gl, GLOW_H, [...res, 'u_flower', 'u_sigma', 'u_src']),
    glowV: program(gl, GLOW_V, [...res, 'u_src', 'u_sigma']),
    post: program(gl, POST, [...res, 'u_img', 'u_flower', 'u_fringe', 'u_sheen', 'u_t']),
  }
  const vao = gl.createVertexArray()!
  const flowerTex = texture(gl, gl.LINEAR)
  // Codes, not colours: never filtered.
  const maskTex = texture(gl, gl.NEAREST)
  return {
    float: probeFloat(gl), w, h, vao, flowerTex, flowerAlloc: false, maskTex, maskAlloc: false, progs,
    tracers: null, stream: null, glow: null, post: null,
  }
}

function freeBuffers(gl: WebGL2RenderingContext, fx: FxGL): void {
  for (const pair of [fx.tracers, fx.stream, fx.glow]) if (pair) for (const t of pair) freeTarget(gl, t)
  freeTarget(gl, fx.post)
  fx.tracers = fx.stream = fx.glow = null
  fx.post = null
}

/** A new size drops every buffer (they are reallocated, cleared, on next use) and re-allocates
 *  the flower texture. */
export function resizeFx(gl: WebGL2RenderingContext, fx: FxGL, w: number, h: number): void {
  fx.w = w
  fx.h = h
  fx.flowerAlloc = false
  if (fx.maskAlloc) {
    // Shrink now: if moiré is off on the next frame, nothing else would release the old size.
    gl.bindTexture(gl.TEXTURE_2D, fx.maskTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    fx.maskAlloc = false
  }
  freeBuffers(gl, fx)
}

/** An effect that is off holds no memory: the weather turns every effect on within minutes, and
 *  keeping them all would hold ~40 B per device pixel for the session (~165 MB at 2480×1640) —
 *  the margin a phone's GPU process does not have. Reallocating on the next arrival (every few
 *  minutes) starts the buffer cleared, which a resumed feedback pass needs anyway. */
function drop(gl: WebGL2RenderingContext, fx: FxGL, kind: Feedback): void {
  const pair = fx[kind]
  if (!pair) return
  for (const t of pair) freeTarget(gl, t)
  fx[kind] = null
}

function drawFull(gl: WebGL2RenderingContext, fx: FxGL): void {
  gl.bindVertexArray(fx.vao)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

function bindTex(gl: WebGL2RenderingContext, unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null): void {
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.uniform1i(loc, unit)
}

function into(gl: WebGL2RenderingContext, t: Target): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
  gl.viewport(0, 0, t.w, t.h)
}

/** Run one feedback pass into the back buffer and swap. Returns the buffer now holding the
 *  result. */
function feedback(
  gl: WebGL2RenderingContext, fx: FxGL, kind: Feedback, w: number, h: number,
  set: (p: Prog) => void,
): Target {
  let pair = fx[kind]
  if (!pair) {
    pair = [target(gl, w, h, true), target(gl, w, h, true)]
    fx[kind] = pair
  }
  const [prev, next] = pair
  const p = fx.progs[kind]
  into(gl, next)
  gl.useProgram(p.program)
  gl.uniform2f(p.locs.u_res, w, h)
  bindTex(gl, 0, prev.tex, p.locs.u_prev)
  bindTex(gl, 1, fx.flowerTex, p.locs.u_flower)
  set(p)
  drawFull(gl, fx)
  pair[0] = next
  pair[1] = prev
  return next
}

export function renderFx(
  gl: WebGL2RenderingContext, fx: FxGL, flower: TexImageSource, st: Strengths, u: FxUniforms,
  moire: MoireIn | null = null,
): void {
  gl.disable(gl.BLEND)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, fx.flowerTex)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  // Allocate once (and after a resize), then update in place: re-specifying 16 MB a frame is
  // avoidable driver work.
  if (fx.flowerAlloc) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, flower)
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, flower)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  fx.flowerAlloc = true
  const mo = moire && moire.count > 0 ? moire : null
  if (!mo && fx.maskAlloc) {
    // Off holds no memory: shrink the mask to one texel until moiré comes back.
    gl.bindTexture(gl.TEXTURE_2D, fx.maskTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    fx.maskAlloc = false
  }
  if (mo) {
    // Uploaded straight (not premultiplied): the shader reads exact codes back.
    gl.bindTexture(gl.TEXTURE_2D, fx.maskTex)
    if (fx.maskAlloc) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, mo.mask)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mo.mask)
    fx.maskAlloc = true
  }

  const { w, h } = fx
  const s = u.s
  const kTr = fx.float ? st.tracers : 0
  const kStream = fx.float ? st.stream : 0

  let trTex: WebGLTexture | null = null
  // Tracers always run: at s = 0 the pass is max(trail, flower), which is NOT the identity when a
  // paused config edit hands in a new flower — skipping it would show the old trail instead.
  if (kTr > 0) {
    trTex = feedback(gl, fx, 'tracers', w, h, (p) => gl.uniform1f(p.locs.u_fade, Math.exp(-s / TRACER_TAU))).tex
  } else drop(gl, fx, 'tracers')

  let streamTex: WebGLTexture | null = null
  // A paused repaint (s = 0) shows the stream as it is: zoom, swirl, fade and inject are all the
  // identity at s = 0, so the pass would only spend a half-res float read and write.
  if (kStream > 0 && s <= 0 && fx.stream) streamTex = fx.stream[0].tex
  else if (kStream > 0) {
    streamTex = feedback(gl, fx, 'stream', half(w), half(h), (p) => {
      gl.uniform1f(p.locs.u_zoom, Math.exp(STREAM.grow * s))
      gl.uniform1f(p.locs.u_swirl, STREAM.swirl * s)
      gl.uniform1f(p.locs.u_blur, 0.35 * Math.sqrt(Math.max(0, s) * 60))
      gl.uniform1f(p.locs.u_hue, (STREAM.hue * s * Math.PI) / 180)
      gl.uniform1f(p.locs.u_fade, Math.exp(-s / STREAM.tau))
      gl.uniform1f(p.locs.u_inject, Math.min(1, STREAM.inject * s))
    }).tex
  } else drop(gl, fx, 'stream')

  let glowTex: WebGLTexture | null = null
  if (st.glow > 0) {
    const qw = quarter(w), qh = quarter(h)
    if (!fx.glow) fx.glow = [target(gl, qw, qh, false), target(gl, qw, qh, false)]
    const [a, b] = fx.glow
    const sigma = Math.max(2, qw / 90)
    const ph = fx.progs.glowH
    into(gl, a)
    gl.useProgram(ph.program)
    gl.uniform2f(ph.locs.u_res, qw, qh)
    gl.uniform2f(ph.locs.u_src, w, h)
    gl.uniform1f(ph.locs.u_sigma, sigma)
    bindTex(gl, 0, fx.flowerTex, ph.locs.u_flower)
    drawFull(gl, fx)
    const pv = fx.progs.glowV
    into(gl, b)
    gl.useProgram(pv.program)
    gl.uniform2f(pv.locs.u_res, qw, qh)
    gl.uniform1f(pv.locs.u_sigma, sigma)
    bindTex(gl, 0, a.tex, pv.locs.u_src)
    drawFull(gl, fx)
    glowTex = b.tex
  } else if (fx.glow) {
    for (const t of fx.glow) freeTarget(gl, t)
    fx.glow = null
  }

  const post = st.fringe > 0 || st.sheen > 0
  if (post) {
    if (!fx.post) fx.post = target(gl, w, h, false)
    into(gl, fx.post)
  } else {
    freeTarget(gl, fx.post)
    fx.post = null
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
  }
  const c = fx.progs.composite
  gl.useProgram(c.program)
  gl.uniform2f(c.locs.u_res, w, h)
  bindTex(gl, 0, fx.flowerTex, c.locs.u_flower)
  bindTex(gl, 1, trTex ?? fx.flowerTex, c.locs.u_tracers)
  bindTex(gl, 2, streamTex ?? fx.flowerTex, c.locs.u_stream)
  bindTex(gl, 3, glowTex ?? fx.flowerTex, c.locs.u_glow)
  gl.uniform3f(c.locs.u_bg, u.bg[0], u.bg[1], u.bg[2])
  gl.uniform1f(c.locs.u_kTr, trTex ? kTr : 0)
  gl.uniform1f(c.locs.u_kStream, streamTex ? kStream : 0)
  gl.uniform1f(c.locs.u_kGlow, glowTex ? st.glow : 0)
  gl.uniform1f(c.locs.u_streamOver, STREAM.over)
  gl.uniform1f(c.locs.u_glowOver, GLOW_OVER)
  bindTex(gl, 4, mo ? fx.maskTex : fx.flowerTex, c.locs.u_mask)
  gl.uniform1i(c.locs.u_count, mo ? Math.min(mo.count, MOIRE_SLOTS) : 0)
  if (mo) {
    gl.uniform4fv(c.locs.u_slots, mo.slots)
    gl.uniform2f(c.locs.u_centre, mo.cx, mo.cy)
    gl.uniform1f(c.locs.u_dpr, mo.dpr)
    gl.uniform3f(c.locs.u_ink, MOIRE_INK[0], MOIRE_INK[1], MOIRE_INK[2])
  }
  drawFull(gl, fx)

  if (post) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    const p = fx.progs.post
    gl.useProgram(p.program)
    gl.uniform2f(p.locs.u_res, w, h)
    bindTex(gl, 0, fx.post!.tex, p.locs.u_img)
    bindTex(gl, 1, fx.flowerTex, p.locs.u_flower)
    gl.uniform1f(p.locs.u_fringe, FRINGE * st.fringe)
    gl.uniform1f(p.locs.u_sheen, SHEEN * st.sheen)
    gl.uniform1f(p.locs.u_t, u.phase)
    drawFull(gl, fx)
  }
}

export function disposeFx(gl: WebGL2RenderingContext, fx: FxGL): void {
  // After a context loss these objects belong to the dead context: the restored one refuses to
  // delete them (INVALID_OPERATION, once per object), and they are already gone with it.
  if (!gl.isProgram(fx.progs.composite.program)) return
  freeBuffers(gl, fx)
  for (const p of Object.values(fx.progs)) gl.deleteProgram(p.program)
  gl.deleteVertexArray(fx.vao)
  gl.deleteTexture(fx.flowerTex)
  gl.deleteTexture(fx.maskTex)
}
