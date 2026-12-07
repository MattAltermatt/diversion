/* Real-browser checks for two framework paths no unit test can stage (#313).
 *
 * Run: `npm run build && npm run check:browser`
 *      `node scripts/check-browser.mjs --url http://localhost:5184/diversion/ [--only 298|303]`
 *      (against an already-running server — how the failing-case proofs were run)
 *
 * Drives its OWN headless Chrome (system install, or $CHROME_PATH) on a throwaway
 * --user-data-dir over the DevTools Protocol, against `vite preview` of the built
 * dist on port 5184. No dependency: Node 24 ships WebSocket, and the small client in
 * scripts/browser/cdp.mjs is all either check needs — playwright/puppeteer would add
 * a package and a browser download to keep current for two checks.
 *
 *  1. #298 — MOUNT WHILE HIDDEN. A headless `Target.createTarget({background:true})`
 *     is genuinely hidden: `document.visibilityState === 'hidden'` and rAF delivers
 *     ZERO callbacks (both asserted below, in the page). The chrome-devtools MCP could
 *     not stage this — its pages report `visible` whatever you do. The piece loads in
 *     that tab, the tab is activated, and every rAF callback the app runs is counted
 *     per frame timestamp. One loop = 1 callback per frame; the forked pre-#298 loop
 *     ran 2 (and its fps pill read 2x the display rate). This models production: it
 *     is what a ⌘-click from the gallery does.
 *  2. #303 — THE URL-WRITE BACKSTOP, UNDER A FORCED ORDERING. ConfigScreen queues its
 *     URL write for the next frame. If the route moves and that frame lands BEFORE
 *     React commits the new tree (router updates render in a startTransition), the
 *     write would put this piece's query on the destination; only the
 *     `window.location.pathname` line in writeSearch prevents it. The check FORCES
 *     that ordering (a rAF queued ahead of the write moves the route) and fails when
 *     the line is removed. ⚠️ It does not show production reaches the window: a real
 *     same-document Forward and a real link click from a plain task were clean 30/30
 *     with the line removed — most likely because React 19 renders a transition started
 *     inside a popstate event eagerly (read in react-dom, not traced), and the link's
 *     render ran before the next frame. Reaching it would need a transition render
 *     that yields across a frame — a slow device, not reproduced.
 *     A real-Forward attempt runs too, as a recorded negative: it must be clean, and
 *     it reports whether it hit the window.
 *
 * NOT in `npm test`: it needs a build, a Chrome, ~20 s, and real frame timing. It is
 * deterministic in outcome — the per-frame count is 1 or 2, and the #303 ordering is
 * forced rather than raced — so ci.yml runs it on pull requests and deploy.yml on
 * every push to main.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { launch, openPage, reapAll, sleep } from './browser/cdp.mjs'

const PORT = 5184
const args = process.argv.slice(2)
const flag = (name) => {
  const i = args.indexOf(name)
  if (i < 0) return null
  const v = args[i + 1]
  if (!v || v.startsWith('--')) {
    console.error(`${name} needs a value`)
    process.exit(2)
  }
  return v
}
const urlArg = flag('--url')
const only = flag('--only')
if (only && only !== '298' && only !== '303') {
  console.error(`--only takes 298 or 303, not ${only}`)
  process.exit(2)
}
const headed = args.includes('--headed')
const BASE = (urlArg ?? `http://localhost:${PORT}/diversion/`).replace(/\/?$/, '/')

const LOOP_SLUG = 'flow-field'
const CONFIG_SLUG = 'flow-field'
// #303 destinations: a different piece, so the route is a real slug change.
const DEST_SLUGS = ['plasma', 'boids']

const failures = []
const fail = (msg) => {
  failures.push(msg)
  console.log(`  ✗ ${msg}`)
}
const ok = (msg) => console.log(`  ✓ ${msg}`)

// Counts every rAF callback the APP runs, keyed by frame timestamp. Installed before
// any page script, so the loop's own requestAnimationFrame is the wrapped one.
const RAF_COUNTER = `(() => {
  const orig = window.requestAnimationFrame.bind(window)
  const s = (window.__raf = { on: false, calls: 0, stamps: new Map() })
  window.requestAnimationFrame = (cb) =>
    orig((ts) => {
      if (s.on) { s.calls++; s.stamps.set(ts, (s.stamps.get(ts) || 0) + 1) }
      return cb(ts)
    })
  window.__rafUnwrapped = orig
})()`

// Run in the page: how many rAF callbacks THIS probe gets in `ms` (from the unwrapped
// rAF, so it never counts itself), plus the visibility the page itself reports.
const visibilityProbe = (ms) => `(async () => {
  let n = 0
  const t0 = performance.now()
  const f = () => { n++; if (performance.now() - t0 < ${ms}) window.__rafUnwrapped(f) }
  window.__rafUnwrapped(f)
  await new Promise((r) => setTimeout(r, ${ms + 100}))
  return { visibility: document.visibilityState, hidden: document.hidden, probeFrames: n }
})()`

// Run in the page: sample the app's rAF callbacks and the fps pill over `ms`.
const loopSample = (ms) => `(async () => {
  const s = window.__raf
  s.calls = 0; s.stamps = new Map(); s.on = true
  await new Promise((r) => setTimeout(r, ${ms}))
  s.on = false
  const perFrame = [...s.stamps.values()].sort((a, b) => a - b)
  return {
    calls: s.calls,
    frames: s.stamps.size,
    medianPerFrame: perFrame.length ? perFrame[perFrame.length >> 1] : 0,
    pill: document.querySelector('.fps')?.textContent ?? null,
  }
})()`

async function waitFor(page, expr, what, timeout = 15000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await page.eval(expr).catch(() => false)) return
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function pageWithCounter(conn, url, opts) {
  const page = await openPage(conn, 'about:blank', opts)
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: RAF_COUNTER })
  await page.send('Page.navigate', { url })
  return page
}

const fpsOf = (pill) => Number(String(pill).match(/\d+/)?.[0] ?? NaN)

async function measureLoop(page, label) {
  // Settle past the first frames (and the 500 ms pill window) before sampling.
  await sleep(1500)
  const r = await page.eval(loopSample(2000))
  const display = r.frames / 2
  const pill = fpsOf(r.pill)
  console.log(
    `  ${label}: ${r.calls} loop callbacks over ${r.frames} frames (median ${r.medianPerFrame}/frame), ` +
      `display ~${display.toFixed(0)} fps, pill "${r.pill}"`,
  )
  return { ...r, display, pill }
}

async function checkHiddenMount(conn) {
  console.log('\n#298 — mount while the tab is hidden')
  const playUrl = `${BASE}d/${LOOP_SLUG}/play`

  // Control: the same piece mounted in a visible tab.
  const visible = await pageWithCounter(conn, playUrl)
  await waitFor(visible, `!!document.querySelector('canvas') && !!document.querySelector('.fps')`, 'visible mount')
  const control = await measureLoop(visible, 'visible mount (control)')
  // The baseline the hidden case is read against: if a VISIBLE mount is not 1/frame,
  // a 1/frame reading below would mean nothing.
  if (control.medianPerFrame !== 1) fail(`control: a visible mount ran ${control.medianPerFrame} callbacks per frame`)
  await conn.send('Target.closeTarget', { targetId: visible.targetId })

  // A foreground tab to sit in front, then the piece loads BEHIND it.
  const front = await openPage(conn, 'about:blank')
  const hidden = await pageWithCounter(conn, playUrl, { background: true })
  await waitFor(hidden, `document.readyState === 'complete' && !!document.querySelector('canvas')`, 'hidden mount')
  // Give the host's mount effect time to run syncPaused() + loop.start() while hidden.
  await sleep(1000)
  const parked = await hidden.eval(visibilityProbe(1000))
  console.log(`  while hidden: visibilityState=${parked.visibility}, rAF callbacks in 1 s = ${parked.probeFrames}`)
  if (parked.visibility !== 'hidden' || !parked.hidden) fail('the background tab is not hidden — the precondition was not staged')
  else ok('document.hidden === true inside the page')
  if (parked.probeFrames !== 0) fail(`rAF was not parked while hidden (${parked.probeFrames} callbacks)`)
  else ok('rAF parked while hidden (0 callbacks)')

  await conn.send('Target.activateTarget', { targetId: hidden.targetId })
  await waitFor(hidden, `document.visibilityState === 'visible'`, 'unhide')
  const shown = await hidden.eval(visibilityProbe(300))
  if (shown.probeFrames === 0) fail('rAF did not resume after unhiding')
  const after = await measureLoop(hidden, 'hidden mount, then shown')

  if (after.frames < 20) fail(`too few frames sampled (${after.frames}) — the measurement is not trustworthy`)
  if (after.medianPerFrame !== 1) fail(`loop ran ${after.medianPerFrame} callbacks per frame after a hidden mount (one loop = 1)`)
  else ok('one loop callback per frame after a hidden mount')
  const ratio = after.pill / after.display
  if (!(ratio > 0.7 && ratio < 1.3)) fail(`fps pill reads ${after.pill} against a ~${after.display.toFixed(0)} fps display (${ratio.toFixed(2)}x)`)
  else ok(`fps pill ${after.pill} ≈ display ${after.display.toFixed(0)} (${ratio.toFixed(2)}x; control read ${control.pill})`)

  await conn.send('Target.closeTarget', { targetId: hidden.targetId })
  await conn.send('Target.closeTarget', { targetId: front.targetId })
}

// One #303 attempt, run in the page. `move` is how the route leaves A:
//  'popstate' — FORCED: from a rAF queued ahead of A's write, push piece B's URL and
//               fire popstate, which the router handles as a POP to B.
//  'link'     — FORCED: from that same rAF, a real click on the screen's "← gallery" <Link>.
//  'forward'  — UNFORCED: a real same-document history.forward() to B from a plain
//               task, right after the edit. The recorded negative: it must stay clean,
//               and in Chromium it does not reach the window (it is reported either way).
// rAF callbacks run in the order queued, so in the forced moves the router commits the
// URL in the microtask checkpoint after the mover, and A's write runs in the same frame
// with the location moved and A still mounted (React has only SCHEDULED the transition
// render) — outside a popstate EVENT, so React 19 does not render it eagerly. A probe
// queued behind A's write records whether the window was hit.
const raceAttempt = (move, destPath) => `(async () => {
  const move = ${JSON.stringify(move)}, destPath = ${JSON.stringify(destPath)}
  const frame = () => new Promise((r) => window.__rafUnwrapped(r))
  const range = document.querySelector('.config-panel input[type="range"]')
  if (!range) return { error: 'no slider on the Config screen' }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  const nudge = () => {
    const min = Number(range.min), max = Number(range.max), v = Number(range.value)
    setter.call(range, String(v + (max - v > v - min ? 1 : -1) * (Number(range.step) || (max - min) / 100)))
    range.dispatchEvent(new Event('input', { bubbles: true }))
  }
  // A warm-up edit, so A's own search is on record (the throttled write lands next frame).
  nudge()
  await frame(); await frame()
  const aSearch = location.search
  if (!aSearch) return { error: 'the warm-up edit never reached the URL' }

  if (move === 'forward') {
    // A same-document entry for B, then step back onto A, so Forward has somewhere to go.
    const st = { usr: null, key: 'check303', idx: ((history.state || {}).idx ?? 0) + 1 }
    history.pushState(st, '', destPath)
    await new Promise((r) => { addEventListener('popstate', r, { once: true }); history.back() })
    await frame(); await frame()
    if (!document.querySelector('.config-panel') || location.pathname === destPath) return { error: 'did not settle back on A' }
  }

  // Every history write from here on, with the path it landed on.
  const writes = []
  for (const k of ['replaceState', 'pushState']) {
    const orig = history[k].bind(history)
    history[k] = (st, t, url) => { orig(st, t, url); writes.push({ k, path: location.pathname, search: location.search }) }
  }

  if (move !== 'forward') {
    window.__rafUnwrapped(() => {
      if (move === 'link') {
        document.querySelector('a.back').click()
      } else {
        const st = { usr: null, key: 'check303', idx: ((history.state || {}).idx ?? 0) + 1 }
        history.pushState(st, '', destPath)
        dispatchEvent(new PopStateEvent('popstate', { state: st }))
      }
    })
  }
  nudge() // queues A's URL write for the next frame (behind the mover, when forced)
  let seen = null
  window.__rafUnwrapped(() => {
    seen = { path: location.pathname, stillA: !!document.querySelector('.config-panel') }
  })
  if (move === 'forward') history.forward()
  // Let the destination load and render.
  const t0 = performance.now()
  while (performance.now() - t0 < 8000) {
    await frame()
    if (seen && location.pathname === destPath && !document.querySelector('.route-loading') &&
        (move === 'link' || document.querySelector('.config-panel'))) break
  }
  await new Promise((r) => setTimeout(r, 500))
  const aKeys = [...new URLSearchParams(aSearch).keys()]
  const dest = new URLSearchParams(location.search)
  return {
    hitWindow: !!seen && seen.path === destPath && seen.stillA,
    seen,
    landedOn: location.pathname,
    destSearch: location.search,
    foreignWrites: writes.filter((w) => w.path === destPath && w.search).length,
    contaminated: aKeys.length > 0 && aKeys.every((k) => dest.has(k)),
  }
})()`

async function checkUrlGuard(conn) {
  console.log('\n#303 — the URL-write backstop when the route moves under a pending write')
  const basePath = new URL(BASE).pathname
  const attempts = [
    { move: 'popstate', forced: true, dest: `${basePath}d/${DEST_SLUGS[0]}`, label: `forced: popstate → ${DEST_SLUGS[0]}` },
    { move: 'link', forced: true, dest: basePath.replace(/\/$/, ''), label: 'forced: click ← gallery' },
    { move: 'forward', forced: false, dest: `${basePath}d/${DEST_SLUGS[1]}`, label: `unforced: history.forward() → ${DEST_SLUGS[1]}` },
  ]
  for (const a of attempts) {
    const page = await pageWithCounter(conn, `${BASE}d/${CONFIG_SLUG}`)
    try {
      await waitFor(page, `!!document.querySelector('.config-panel input[type="range"]')`, 'Config screen')
      const r = await page.eval(raceAttempt(a.move, a.dest))
      if (r.error) {
        fail(`${a.label}: ${r.error}`)
        continue
      }
      console.log(
        `  ${a.label}: window ${r.hitWindow ? 'HIT' : 'not hit'} (next frame saw ${r.seen?.path}, A mounted=${r.seen?.stillA}); ` +
          `landed ${r.landedOn} ${r.destSearch ? `with a ${r.destSearch.length}-char search` : 'with no search'}, ` +
          `${r.foreignWrites} write(s) carrying a search onto it`,
      )
      if (r.landedOn !== a.dest) fail(`${a.label}: never reached ${a.dest}`)
      else if (a.forced && !r.hitWindow) fail(`${a.label}: the forced window was not hit — the backstop was not exercised`)
      else if (r.contaminated || r.foreignWrites > 0) fail(`${a.label}: ${CONFIG_SLUG}'s pending write landed on the destination's URL`)
      else ok(`${a.label}: destination URL clean`)
    } finally {
      await conn.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {})
    }
  }
}

async function startPreview() {
  if (!existsSync('dist/index.html')) throw new Error('no dist/ — run `npm run build` first')
  // vite's own bin under this node, not `npx`: killing npx leaves the server running.
  // Published at once, so a signal during startup still reaches it.
  preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], {
    stdio: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
    await sleep(100)
    try {
      if ((await fetch(BASE)).ok) return
    } catch {
      /* not up yet */
    }
  }
  throw new Error(`vite preview did not come up on :${PORT}`) // cleanup() kills it
}

let preview = null
let browser = null
let interrupted = false
const cleanup = async () => {
  try {
    await browser?.close()
    await reapAll() // a launch still in flight, which `browser` does not yet hold
  } finally {
    preview?.kill()
  }
}
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(sig, () => {
    interrupted = true
    cleanup().finally(() => process.exit(code))
  })
}
try {
  if (!urlArg) await startPreview()
  browser = await launch({ headless: !headed })
  console.log(`check:browser against ${BASE}`)
  if (!only || only === '298') await checkHiddenMount(browser.conn)
  if (!only || only === '303') await checkUrlGuard(browser.conn)
} catch (e) {
  // After a signal, the closed connection rejecting an eval is not a finding.
  if (!interrupted) fail(e.message)
} finally {
  await cleanup()
}
// The signal handler owns the exit; let it finish removing the profile.
if (interrupted) await new Promise(() => {})
if (failures.length) {
  console.log(`\ncheck:browser FAILED (${failures.length})`)
  process.exit(1)
}
console.log('\ncheck:browser passed')
