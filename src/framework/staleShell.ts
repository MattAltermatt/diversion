/** Self-heal for a document that is older than the deploy it is talking to.
 *
 *  Measured on the live site 2026-12-06: the gallery opened with ~13 tiles blank, each
 *  404ing on a diversion chunk name (`ablation-B_RGsjXD.js`) that existed only in a
 *  build six deploys and ~18 h old. The service worker answers navigations from its
 *  PRECACHED `index.html` (#289), so the first visit after a deploy runs the previous
 *  shell; the new worker installs behind it, `clientsClaim`s the page, and evicts the
 *  old shared chunks — and every changed piece the visitor had never opened asks the
 *  network for a filename that is gone. A reload fixed it, every time. A tab left open
 *  across a deploy ends in the same place with no navigation at all.
 *
 *  So: when a chunk fails, and a NEWER service worker has taken control of this page,
 *  reload once. Both halves are required —
 *
 *   - **"A newer worker took control"** is the proof the document is stale. A chunk can
 *     also fail for reasons a reload cannot fix (offline, a genuinely missing file);
 *     reloading there is a loop. With no proof, nothing happens and the caller keeps
 *     its own fallback (a dark tile, `RouteLoadError`).
 *   - **"Newer"**: the very first install also fires `controllerchange` (`clientsClaim`
 *     takes an uncontrolled page). That first claim is the page's own worker, so for a
 *     page that booted uncontrolled it becomes the baseline, and only a LATER takeover
 *     counts.
 *
 *  A failure is remembered, not just timed: if the swap lands after the wait expires,
 *  the swap itself performs the heal.
 *
 *  **The event is not the only proof, because it can go unheard.** A failure on a
 *  controlled page also asks the controlling worker which shell IT would serve
 *  (`nextShell`: a fetch of `index.html`, answered from its precache, which is exactly
 *  what a reload gets) and compares that shell's entry script with this document's. A
 *  different entry is proof by itself. And while a failure is pending (up to
 *  `PENDING_MS`), the page polls every `POLL_MS` for that answer and for a controller
 *  object other than its baseline, so a takeover whose event never arrives still heals
 *  whenever it lands. The deploy sim shows one run where a loading document's controller
 *  changed with no event delivered. Without the poll, a missed event means a dark gallery
 *  until the viewer reloads by hand, and each poll costs one precache read.
 *
 *  Never an unconditional reload on `controllerchange`: that would restart a running
 *  Play display on every deploy, which `vite.config.ts` deliberately avoids. A piece
 *  that is running never fails an import, and a heal reloads only while the viewer is
 *  still on the screen that failed — leave the gallery for a cached piece and the
 *  pending heal is dropped, so it cannot restart that piece under them.
 *
 *  Loop guard: sessionStorage records the document that healed (its entry script URL,
 *  which is content-hashed), so a reload that is somehow served the same shell cannot
 *  reload again. A build id from Vite `define` would also work, but it would change the
 *  entry chunk's hash on every build and cascade through every content hash. */

const HEALED_KEY = 'diversion:stale-shell-healed'
export const SWAP_WAIT_MS = 10_000
/** While a failure is pending: how often to look for proof, and for how long. */
export const POLL_MS = 2_000
export const PENDING_MS = 120_000

export interface HealerEnv {
  sw: Pick<ServiceWorkerContainer, 'controller' | 'getRegistration' | 'addEventListener'> | undefined
  online: () => boolean
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
  reload: () => void
  /** The current route. A heal reloads only the screen that failed: if the viewer has
   *  moved on (gallery -> a cached piece now running), reloading would restart it. */
  path: () => string
  /** Identity of THIS document; equal across a reload only if the same shell is served. */
  documentId: string
  /** The entry script URL of the shell a reload would get right now (the controlling
   *  worker answers it), or null when that cannot be learned. Comparable with
   *  `documentId`. Absent: only the swap event can prove staleness. */
  nextShell?: () => Promise<string | null>
}

export interface Healer {
  /** A chunk failed. Resolves true if it reloaded (or is about to). */
  onChunkLoadFailure(): Promise<boolean>
  /** Resolves true once a newer worker controls this page, false after `ms`. Asks the
   *  registration for an update first, since an open tab otherwise never checks. */
  waitForFreshShell(ms: number): Promise<boolean>
}

export function createHealer(
  env: HealerEnv,
  waitMs = SWAP_WAIT_MS,
  pollMs = POLL_MS,
  pendingMs = PENDING_MS,
): Healer {
  const { sw } = env
  // A page that booted under a worker has a baseline already. One that booted without
  // (a first visit, a hard reload) gets its baseline from the FIRST takeover — that is
  // the worker for the document it already runs — and every later takeover is a newer
  // deploy. Refusing such a page forever would strand a tab left open across a deploy.
  let hasBaseline = !!sw?.controller
  // The worker object this document belongs to. A worker version is one object per
  // container, so a DIFFERENT object controlling us is a takeover, event or not.
  let baseline: ServiceWorker | null = sw?.controller ?? null
  let swapped = false
  let shellMoved = false // the controlling worker serves a different shell than this one
  let failurePending = false
  let failurePath: string | null = null
  let healed = false
  const waiters = new Set<() => void>()

  /** The guards, then the one reload. Reached from a failure that sees a swap, or from
   *  a swap that finds an unanswered failure. */
  const heal = (): boolean => {
    if (healed) return true
    if (!(swapped || shellMoved) || !env.online()) return false // offline: a reload cannot fix it
    if (env.path() !== failurePath) return false // the viewer left the failed screen
    const { storage } = env
    if (!storage) return false // nowhere to keep the loop guard, so never reload
    try {
      if (storage.getItem(HEALED_KEY) === env.documentId) return false
      storage.setItem(HEALED_KEY, env.documentId)
    } catch {
      return false // storage that throws cannot hold the loop guard, so never reload
    }
    healed = true
    env.reload()
    return true
  }

  // A stub or exotic container without events gets no healer, never a throw at boot.
  if (typeof sw?.addEventListener === 'function') sw.addEventListener('controllerchange', () => {
    if (!hasBaseline) {
      hasBaseline = true
      baseline = sw.controller ?? null
      return
    }
    markSwapped()
    // The new worker can take the page well after the failures (it downloads the whole
    // precache, competing with the tiles). Nothing else re-asks — a failed import is
    // memoized and a tile that stays on screen never retries — so the swap answers.
    if (failurePending) heal()
  })

  // A HARD reload boots uncontrolled while a worker is already active, and nothing
  // claims the page until the next deploy's worker — so that first takeover is NOT the
  // page's own. An active registration at boot means the baseline already exists.
  if (!hasBaseline && sw && typeof sw.getRegistration === 'function') {
    sw.getRegistration()
      .then((reg) => {
        // ACTIVATED, not merely present: `reg.active` is already set while a worker is
        // still activating, and its own `clients.claim()` (inside activate) would then
        // read as a takeover — a fast reload during the very first install.
        if (reg?.active?.state === 'activated') hasBaseline = true
      })
      .catch(() => {})
  }

  const proven = () => swapped || shellMoved
  /** Proof arrived (event, poll or fetch): wake anything waiting for it. */
  const wake = () => {
    for (const w of waiters) w()
    waiters.clear()
  }
  function markSwapped() {
    swapped = true
    wake()
  }
  /** A controller other than the baseline, seen without its event. */
  const controllerMoved = () => hasBaseline && !!sw?.controller && sw.controller !== baseline

  const waitForFreshShell = async (ms: number): Promise<boolean> => {
    if (proven()) return true
    if (!sw || !hasBaseline) return false
    try {
      // Not awaited: update() can hang on a captive portal, and the timeout below is
      // what bounds the wait. Its rejection is irrelevant — no swap means no reload.
      void (await sw.getRegistration())?.update().catch(() => {})
    } catch {
      // No registration reachable — fall through to the wait; it times out.
    }
    if (proven()) return true
    return new Promise<boolean>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        resolve(true)
      }
      const timer = setTimeout(() => {
        waiters.delete(done)
        resolve(false)
      }, ms)
      waiters.add(done)
    })
  }

  /** Event-free proof: would a reload get a different shell? Only on a CONTROLLED page,
   *  where the worker answering this fetch is the one that will answer the reload (an
   *  uncontrolled page's fetch goes to the network while its reload may not). */
  const checkShell = async (): Promise<boolean> => {
    if (shellMoved) return true
    if (!sw?.controller || !env.nextShell) return false
    try {
      const next = await env.nextShell()
      // `!==`, not "newer": the controller's precache is what a reload WILL get, so a
      // shell that differs from this document is the one a reload fixes it with.
      if (next && next !== env.documentId) shellMoved = true
    } catch {
      // Unreachable or unparsable: no proof, so no reload.
    }
    return shellMoved
  }

  // The poll: one chained timer while a failure is pending, never two.
  let pendingUntil = 0
  let polling = false
  const poll = () => {
    if (polling) return
    polling = true
    const tick = async () => {
      if (healed || Date.now() > pendingUntil) {
        polling = false
        return
      }
      if (!swapped && controllerMoved()) markSwapped()
      if (proven() || (await checkShell())) {
        if (heal()) {
          polling = false
          return
        }
      }
      setTimeout(() => void tick(), pollMs)
    }
    setTimeout(() => void tick(), pollMs)
  }

  let inFlight: Promise<boolean> | null = null
  const onChunkLoadFailure = (): Promise<boolean> => {
    // The LATEST failure's screen: one on a new route re-targets the heal to it.
    failurePending = true
    failurePath = env.path()
    pendingUntil = Date.now() + pendingMs
    poll()
    // One reload for a whole gallery of failing tiles, not one per tile.
    if (inFlight) return inFlight
    inFlight = (async () => {
      // Kicks the update check and waits a while for the answer. Expiring decides only this promise's result: the failure stays pending, and the
      // poll or a later swap still heals it.
      if (!proven() && !(await checkShell())) await waitForFreshShell(waitMs)
      return heal()
    })()
    void inFlight.then((ok) => {
      if (!ok) inFlight = null
    })
    return inFlight
  }

  return { onChunkLoadFailure, waitForFreshShell }
}

/** The entry script of a shell's HTML, absolute — the same selector `documentId` reads,
 *  resolved against the URL it came from, so the two compare as equals. */
export function entryScriptOf(html: string, url: string): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const src = doc.querySelector('script[type="module"][src]')?.getAttribute('src')
  try {
    return src ? new URL(src, url).href : null
  } catch {
    return null
  }
}

/** The entry of the shell a reload would get. Answered by the controlling worker's
 *  precache; `no-cache` matches a reload's revalidation if it ever reaches the network.
 *  Bounded, so a stalled fetch cannot hold a failure open. A non-ok answer (a 404 page
 *  that happens to be a copy of the new index.html) is no proof. */
export async function fetchNextShell(
  fetchFn: typeof fetch,
  base: string,
  pageUrl: string,
): Promise<string | null> {
  const res = await fetchFn(new URL(`${base}index.html`, pageUrl).href, {
    cache: 'no-cache',
    signal: AbortSignal.timeout(5_000),
  })
  return res.ok ? entryScriptOf(await res.text(), res.url || pageUrl) : null
}

function browserEnv(): HealerEnv {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  let storage: Storage | undefined
  try {
    storage = sessionStorage
  } catch {
    storage = undefined // Safari private mode and friends: no guard, so no heal
  }
  return {
    sw: typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
    online: () => navigator.onLine !== false,
    storage,
    reload: () => location.reload(),
    path: () => location.pathname,
    documentId: entry?.src ?? location.href,
    nextShell: () => fetchNextShell(fetch, import.meta.env.BASE_URL, location.href),
  }
}

let shared: Healer | null = null
/** The page-wide healer. `main.tsx` creates it at boot, before any chunk can load:
 *  created later, a swap that already happened would leave `controller` pointing at the
 *  NEW worker with no event left to see, and a stale page would never heal (#426). */
export function staleShell(): Healer {
  return (shared ??= createHealer(browserEnv()))
}
