// Minimal Chrome DevTools Protocol client: launches its own Chrome with a throwaway
// profile and speaks CDP over Node's built-in WebSocket. No dependency — see
// scripts/check-browser.mjs for why.
//
// Every failure path must end with Chrome dead and the profile gone: a leaked Chrome
// or a hung await holds a CI runner (and the next local run's port) indefinitely. So
// a closed socket rejects every pending call, every call has a timeout, and close()
// escalates to SIGKILL rather than waiting on a browser that will not answer.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean)

const CALL_TIMEOUT_MS = 30_000

export function findChrome() {
  const hit = CANDIDATES.find((p) => existsSync(p))
  if (!hit) throw new Error('No Chrome found; set CHROME_PATH')
  return hit
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// A timer that does not hold the process open: the loser of a race against exit.
const idle = (ms) => new Promise((r) => setTimeout(r, ms).unref())

// Every Chrome this module has spawned and not yet reaped, with its profile, so a
// signal handler can reap a launch that is still in flight (`launch()` has not
// returned anything the caller could close yet).
const live = new Set()
/** Set once shutdown starts: a launch that fails because reapAll() killed it must not
 *  retry, or the retry's Chrome is spawned after the snapshot below and outlives exit. */
let reaping = false
/** Kill every Chrome still alive and remove its profile. Safe to call twice. */
export async function reapAll() {
  reaping = true
  await Promise.all([...live].map((l) => l.kill()))
}

const exited = (proc) => proc.exitCode !== null || proc.signalCode !== null

/** Wait for a child to exit; SIGKILL it if it has not within `ms`. */
async function reap(proc, ms) {
  if (exited(proc)) return
  const gone = new Promise((r) => proc.once('exit', r))
  if (await Promise.race([gone.then(() => true), idle(ms).then(() => false)])) return
  proc.kill('SIGKILL')
  await gone
}

function removeProfile(dir) {
  try {
    // Chrome's helpers can still be writing for a moment after the main process exits.
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (e) {
    console.warn(`  (could not remove ${dir}: ${e.message})`)
  }
}

/** How long a cold Chrome gets to publish its DevTools port. 10 s was not enough on a
 *  shared ubuntu-latest runner: the deploy of ff1376f failed there with no other cause. */
const PORT_WAIT_MS = 30_000

/** Launch Chrome on its own --user-data-dir and connect to the browser target. One
 *  retry: a cold runner occasionally fails the first start, and a fresh profile and
 *  process cost nothing next to blocking a deploy on it. */
export async function launch(opts = {}) {
  try {
    return await launchOnce(opts)
  } catch (e) {
    if (reaping) throw e
    console.warn(`  (Chrome launch failed, retrying once: ${e.message})`)
    return launchOnce(opts)
  }
}

async function launchOnce({ headless = true } = {}) {
  if (reaping) throw new Error('shutting down; not launching Chrome')
  const dir = mkdtempSync(join(tmpdir(), 'diversion-check-'))
  const args = [
    `--user-data-dir=${dir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--window-size=1280,800',
    ...(headless ? ['--headless=new'] : []),
    // Ubuntu runners restrict the unprivileged user namespaces Chrome's sandbox needs.
    // A throwaway profile pointed at localhost; nothing here needs the sandbox.
    ...(process.env.CI ? ['--no-sandbox'] : []),
    'about:blank',
  ]
  let proc
  let conn = null
  let killing = null
  const entry = {
    // One in-flight promise, shared by every caller: a second caller must WAIT for the
    // profile to be gone, not return early while the first is still reaping.
    kill: () =>
      (killing ??= (async () => {
        if (proc) {
          if (!exited(proc)) proc.kill()
          await reap(proc, 3000)
          // A helper that inherited fd 2 can outlive Chrome and hold the pipe open,
          // which would keep a passing run's event loop alive until the step timeout.
          proc.stderr?.destroy()
        }
        removeProfile(dir)
        live.delete(entry)
      })()),
  }
  live.add(entry)
  const kill = entry.kill
  try {
    proc = spawn(findChrome(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
    proc.on('error', () => {}) // a bad CHROME_PATH surfaces as the port timeout below
    // Keep the tail of stderr so a failed start says WHY (crash vs. slow), which the
    // first runner failure could not.
    let stderr = ''
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-1500)
    })
    const portFile = join(dir, 'DevToolsActivePort')
    let wsUrl = null
    for (let i = 0; i < PORT_WAIT_MS / 50 && !wsUrl && !exited(proc); i++) {
      await sleep(50)
      if (existsSync(portFile)) {
        const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n')
        if (port && path) wsUrl = `ws://127.0.0.1:${port}${path}`
      }
    }
    if (!wsUrl) {
      const how = exited(proc)
        ? `Chrome exited (code ${proc.exitCode}, signal ${proc.signalCode})`
        : `no port after ${PORT_WAIT_MS / 1000} s`
      const tail = stderr.trim() ? `\n    stderr tail:\n${stderr.trim().replace(/^/gm, '      ')}` : ''
      throw new Error(`Chrome did not publish DevToolsActivePort: ${how}${tail}`)
    }
    conn = await connect(wsUrl)
  } catch (e) {
    await kill()
    throw e
  }
  let closing = null
  const close = () =>
    (closing ??= (async () => {
      await Promise.race([conn.send('Browser.close').catch(() => {}), idle(3000)])
      conn.ws.close()
      await kill()
    })())
  return { conn, close }
}

/** One websocket, flattened sessions: send(method, params, sessionId). */
export function connect(url) {
  const ws = new WebSocket(url)
  let id = 0
  let dead = null
  const pending = new Map()
  const rejectAll = (why) => {
    dead = why
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error(`${p.method}: ${why}`))
    }
    pending.clear()
  }
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id === undefined) return
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`))
    else p.resolve(msg.result)
  }
  ws.onclose = () => rejectAll('CDP connection closed')
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      if (dead) return reject(new Error(`${method}: ${dead}`))
      const msgId = ++id
      const timer = setTimeout(() => {
        pending.delete(msgId)
        reject(new Error(`${method}: no answer in ${CALL_TIMEOUT_MS / 1000} s`))
      }, CALL_TIMEOUT_MS)
      pending.set(msgId, { resolve, reject, method, timer })
      ws.send(JSON.stringify({ id: msgId, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  return new Promise((resolve, reject) => {
    ws.onopen = () => {
      ws.onerror = () => rejectAll('CDP websocket error')
      resolve({ ws, send })
    }
    ws.onerror = (e) => reject(new Error(`CDP websocket: ${e.message ?? e.type}`))
  })
}

/** Open a page target and attach a flattened session to it. */
export async function openPage(conn, url, { background = false } = {}) {
  const { targetId } = await conn.send('Target.createTarget', { url, background })
  const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true })
  return {
    targetId,
    sessionId,
    send: (m, p) => conn.send(m, p, sessionId),
    /** Evaluate an expression (awaiting promises) and return its value. */
    eval: async (expression) => {
      const r = await conn.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (r.exceptionDetails) {
        throw new Error(`eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
      }
      return r.result.value
    },
  }
}
