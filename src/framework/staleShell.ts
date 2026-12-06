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
}

export interface Healer {
  /** A chunk failed. Resolves true if it reloaded (or is about to). */
  onChunkLoadFailure(): Promise<boolean>
  /** Resolves true once a newer worker controls this page, false after `ms`. Asks the
   *  registration for an update first, since an open tab otherwise never checks. */
  waitForFreshShell(ms: number): Promise<boolean>
}

export function createHealer(env: HealerEnv, waitMs = SWAP_WAIT_MS): Healer {
  const { sw } = env
  // A page that booted under a worker has a baseline already. One that booted without
  // (a first visit, a hard reload) gets its baseline from the FIRST takeover — that is
  // the worker for the document it already runs — and every later takeover is a newer
  // deploy. Refusing such a page forever would strand a tab left open across a deploy.
  let hasBaseline = !!sw?.controller
  let swapped = false
  let failurePending = false
  let failurePath: string | null = null
  let healed = false
  const waiters = new Set<() => void>()

  /** The guards, then the one reload. Reached from a failure that sees a swap, or from
   *  a swap that finds an unanswered failure. */
  const heal = (): boolean => {
    if (healed) return true
    if (!swapped || !env.online()) return false // offline: a reload cannot fix it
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
      return
    }
    swapped = true
    for (const w of waiters) w()
    waiters.clear()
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
        if (reg?.active) hasBaseline = true
      })
      .catch(() => {})
  }

  const waitForFreshShell = async (ms: number): Promise<boolean> => {
    if (swapped) return true
    if (!sw || !hasBaseline) return false
    try {
      // Not awaited: update() can hang on a captive portal, and the timeout below is
      // what bounds the wait. Its rejection is irrelevant — no swap means no reload.
      void (await sw.getRegistration())?.update().catch(() => {})
    } catch {
      // No registration reachable — fall through to the wait; it times out.
    }
    if (swapped) return true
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

  let inFlight: Promise<boolean> | null = null
  const onChunkLoadFailure = (): Promise<boolean> => {
    // The LATEST failure's screen: one on a new route re-targets the heal to it.
    failurePending = true
    failurePath = env.path()
    // One reload for a whole gallery of failing tiles, not one per tile.
    if (inFlight) return inFlight
    inFlight = (async () => {
      // Kicks the update check and waits a while for the answer. Expiring decides only
      // this promise's result: the failure stays pending, so a later swap still heals.
      if (!swapped) await waitForFreshShell(waitMs)
      return heal()
    })()
    void inFlight.then((ok) => {
      if (!ok) inFlight = null
    })
    return inFlight
  }

  return { onChunkLoadFailure, waitForFreshShell }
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
  }
}

let shared: Healer | null = null
/** The page-wide healer. `main.tsx` creates it at boot, before any chunk can load:
 *  created later, a swap that already happened would leave `controller` pointing at the
 *  NEW worker with no event left to see, and a stale page would never heal (#426). */
export function staleShell(): Healer {
  return (shared ??= createHealer(browserEnv()))
}
