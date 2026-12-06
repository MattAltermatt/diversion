import '@testing-library/jest-dom'
import { beforeEach } from 'vitest'

// jsdom ships no canvas 2D/WebGL context, no matchMedia, and no Resize/Intersection
// observers — so any test that mounts <AnimationHost> used to either bail early
// (ctx === null → the draw path never ran) or spam "Not implemented: getContext".
// This setup file (wired via vite.config.ts `test.setupFiles`) installs lightweight,
// call-recording mocks for ALL of them, so EVERY host-mounting test gets a working
// context and the real setup()/frame() path is exercised. Tests that must *drive*
// these (deterministic rAF, observer callbacks, reduced-motion toggle) read/write
// the exported `harness` and `flushRaf` rather than re-stubbing per file (#128).

// ---------------------------------------------------------------------------
// Mock 2D / WebGL contexts
// ---------------------------------------------------------------------------

/** A recording mock context: `calls` lists every method invoked, in order. */
export interface MockCtxRecord {
  calls: string[]
}

export type Mock2DContext = CanvasRenderingContext2D & MockCtxRecord
export type MockGLContext = WebGL2RenderingContext & MockCtxRecord

/** Build a call-recording stand-in for CanvasRenderingContext2D. Covers every
 *  2D method the gallery's diversions touch (fill/stroke/path/gradient/blit). */
export function make2DContext(): Mock2DContext {
  const calls: string[] = []
  const rec =
    (name: string) =>
    (..._args: unknown[]) => {
      calls.push(name)
    }
  const gradient = { addColorStop() {} }
  const imageData = (w: number, h: number) => ({
    data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
    width: w,
    height: h,
  })
  const ctx = {
    calls,
    canvas: { width: 300, height: 150 },
    // path + draw
    setTransform: rec('setTransform'),
    resetTransform: rec('resetTransform'),
    transform: rec('transform'),
    // getTransform returns an identity DOMMatrix-like the code can read/pass back.
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    save: rec('save'),
    restore: rec('restore'),
    translate: rec('translate'),
    scale: rec('scale'),
    rotate: rec('rotate'),
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    arc: rec('arc'),
    rect: rec('rect'),
    roundRect: rec('roundRect'),
    ellipse: rec('ellipse'),
    quadraticCurveTo: rec('quadraticCurveTo'),
    bezierCurveTo: rec('bezierCurveTo'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    fillText: rec('fillText'),
    strokeText: rec('strokeText'),
    measureText: (..._a: unknown[]) => {
      calls.push('measureText')
      return { width: 0 }
    },
    fillRect: rec('fillRect'),
    strokeRect: rec('strokeRect'),
    clearRect: rec('clearRect'),
    clip: rec('clip'),
    setLineDash: rec('setLineDash'),
    drawImage: rec('drawImage'),
    putImageData: rec('putImageData'),
    createRadialGradient: (..._a: unknown[]) => {
      calls.push('createRadialGradient')
      return gradient
    },
    createLinearGradient: (..._a: unknown[]) => {
      calls.push('createLinearGradient')
      return gradient
    },
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      calls.push('getImageData')
      return imageData(w, h)
    },
    createImageData: (w: number, h: number) => {
      calls.push('createImageData')
      return imageData(w, h)
    },
    // mutable style state — assignment is a no-op the diversions just read back
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
  }
  return ctx as unknown as Mock2DContext
}

/** Build a call-recording stand-in for WebGL2RenderingContext. Returns truthy
 *  handles + passing COMPILE/LINK status so a real shader-building setup()
 *  (plasma/metaballs) runs to completion without a GPU. */
export function makeGLContext(): MockGLContext {
  const calls: string[] = []
  const rec =
    (name: string) =>
    (..._args: unknown[]) => {
      calls.push(name)
    }
  const handle = (tag: string) => ({ __mock: tag })
  const gl = {
    calls,
    drawingBufferWidth: 300,
    drawingBufferHeight: 150,
    // enum constants — any distinct numbers work
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    TRIANGLES: 0x0004,
    POINTS: 0x0000,
    // texture / framebuffer / blend enums — any distinct numbers work (the mock
    // never inspects them; texImage2D etc. are no-op recorders). Present so a
    // float-FBO ping-pong setup() (physarum) runs end-to-end without a GPU.
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    CLAMP_TO_EDGE: 0x812f,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    RED: 0x1903,
    RGBA8: 0x8058,
    RGBA32F: 0x8814,
    R16F: 0x822d,
    R8: 0x8229,
    FLOAT: 0x1406,
    HALF_FLOAT: 0x140b,
    UNSIGNED_BYTE: 0x1401,
    UNPACK_ALIGNMENT: 0x0cf5,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    COLOR_BUFFER_BIT: 0x4000,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE2: 0x84c2,
    TEXTURE3: 0x84c3,
    TEXTURE4: 0x84c4,
    BLEND: 0x0be2,
    ONE: 1,
    RGBA16F: 0x881a,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    checkFramebufferStatus: (..._a: unknown[]) => 0x8cd5,
    getExtension: (..._a: unknown[]) => ({ __mock: 'ext' }),
    createTexture: (..._a: unknown[]) => {
      calls.push('createTexture')
      return handle('texture')
    },
    bindTexture: rec('bindTexture'),
    texImage2D: rec('texImage2D'),
    texSubImage2D: rec('texSubImage2D'),
    texParameteri: rec('texParameteri'),
    generateMipmap: rec('generateMipmap'),
    pixelStorei: rec('pixelStorei'),
    readPixels: rec('readPixels'),
    deleteTexture: rec('deleteTexture'),
    activeTexture: rec('activeTexture'),
    createFramebuffer: (..._a: unknown[]) => {
      calls.push('createFramebuffer')
      return handle('fbo')
    },
    bindFramebuffer: rec('bindFramebuffer'),
    framebufferTexture2D: rec('framebufferTexture2D'),
    deleteFramebuffer: rec('deleteFramebuffer'),
    clearColor: rec('clearColor'),
    clear: rec('clear'),
    enable: rec('enable'),
    disable: rec('disable'),
    blendFunc: rec('blendFunc'),
    // shader / program lifecycle
    createShader: (..._a: unknown[]) => {
      calls.push('createShader')
      return handle('shader')
    },
    shaderSource: rec('shaderSource'),
    compileShader: rec('compileShader'),
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: rec('deleteShader'),
    createProgram: (..._a: unknown[]) => {
      calls.push('createProgram')
      return handle('program')
    },
    attachShader: rec('attachShader'),
    linkProgram: rec('linkProgram'),
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: rec('deleteProgram'),
    isProgram: (..._a: unknown[]) => true,
    useProgram: rec('useProgram'),
    createVertexArray: (..._a: unknown[]) => {
      calls.push('createVertexArray')
      return handle('vao')
    },
    bindVertexArray: rec('bindVertexArray'),
    deleteVertexArray: rec('deleteVertexArray'),
    getUniformLocation: (..._a: unknown[]) => handle('loc'),
    uniform1f: rec('uniform1f'),
    uniform1fv: rec('uniform1fv'),
    uniform1i: rec('uniform1i'),
    uniform1iv: rec('uniform1iv'),
    uniform3iv: rec('uniform3iv'),
    uniform4iv: rec('uniform4iv'),
    uniform2f: rec('uniform2f'),
    uniform2fv: rec('uniform2fv'),
    uniform3f: rec('uniform3f'),
    uniform3fv: rec('uniform3fv'),
    uniform4f: rec('uniform4f'),
    uniform4fv: rec('uniform4fv'),
    uniform2i: rec('uniform2i'),
    uniform2iv: rec('uniform2iv'),
    uniform3i: rec('uniform3i'),
    uniform4i: rec('uniform4i'),
    uniformMatrix2fv: rec('uniformMatrix2fv'),
    uniformMatrix3fv: rec('uniformMatrix3fv'),
    uniformMatrix4fv: rec('uniformMatrix4fv'),
    drawArrays: rec('drawArrays'),
    viewport: rec('viewport'),
  }
  return gl as unknown as MockGLContext
}

// ---------------------------------------------------------------------------
// Observer mocks — capture the latest instance + its callback so tests can drive
// resize / intersection events and assert disconnect() on unmount.
// ---------------------------------------------------------------------------

export class MockResizeObserver {
  cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb
    harness.lastResizeObserver = this
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

export class MockIntersectionObserver {
  cb: IntersectionObserverCallback
  constructor(cb: IntersectionObserverCallback) {
    this.cb = cb
    harness.lastIntersectionObserver = this
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

// ---------------------------------------------------------------------------
// Deterministic rAF queue + shared harness state
// ---------------------------------------------------------------------------

let rafCallbacks: FrameRequestCallback[] = []

/** Run one round of queued rAF callbacks. The loop re-queues the next frame, so
 *  each flush advances exactly one frame; call it N times for N frames. Uses a
 *  timestamp of 0 so dt stays 0 (matches the pre-extraction `drainRaf`, and keeps
 *  the fps sampler from firing a stray setState outside act()). */
export function flushRaf() {
  const cbs = rafCallbacks
  rafCallbacks = []
  cbs.forEach((cb) => cb(0))
}

/** Mutable handles tests read/write to control the shared stubs. */
export const harness: {
  lastContextArgs: unknown[]
  lastResizeObserver: MockResizeObserver | null
  lastIntersectionObserver: MockIntersectionObserver | null
  reducedMotion: boolean
} = {
  lastContextArgs: [],
  lastResizeObserver: null,
  lastIntersectionObserver: null,
  reducedMotion: false,
}

// ---------------------------------------------------------------------------
// Install the global stubs (once per test file, since setupFiles re-run per file)
// ---------------------------------------------------------------------------

HTMLCanvasElement.prototype.getContext = function getContext(...args: unknown[]) {
  harness.lastContextArgs = args
  return args[0] === '2d' ? make2DContext() : makeGLContext()
} as unknown as typeof HTMLCanvasElement.prototype.getContext

globalThis.matchMedia = ((query: string) => ({
  matches: harness.reducedMotion && query.includes('reduced-motion'),
  media: query,
  onchange: null,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent() {
    return false
  },
})) as unknown as typeof window.matchMedia

// jsdom ships no ImageData constructor — the accreting 2D diversions (sand-stroke,
// substrate) blit a CSS-px buffer through `new ImageData(buf, w, h)`. Minimal stand-in.
if (typeof globalThis.ImageData === 'undefined') {
  class ImageDataPolyfill {
    data: Uint8ClampedArray
    width: number
    height: number
    colorSpace: PredefinedColorSpace = 'srgb'
    constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
      if (a instanceof Uint8ClampedArray) {
        this.data = a
        this.width = b
        this.height = c ?? a.length / 4 / b
      } else {
        this.width = a
        this.height = b
        this.data = new Uint8ClampedArray(a * b * 4)
      }
    }
  }
  globalThis.ImageData = ImageDataPolyfill as unknown as typeof ImageData
}

// jsdom's opaque about:blank origin ships no localStorage — the boxcar2d run-
// persistence layer (#226) reads/writes it. Minimal in-memory Storage stand-in,
// cleared per test in the beforeEach below.
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>()
  const storage: Storage = {
    get length() {
      return store.size
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  }
  globalThis.localStorage = storage
}

globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
globalThis.IntersectionObserver =
  MockIntersectionObserver as unknown as typeof IntersectionObserver

globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
  rafCallbacks.push(cb)) as typeof requestAnimationFrame
globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame

beforeEach(() => {
  harness.lastContextArgs = []
  harness.lastResizeObserver = null
  harness.lastIntersectionObserver = null
  harness.reducedMotion = false
  rafCallbacks = []
  globalThis.localStorage?.clear()
})
