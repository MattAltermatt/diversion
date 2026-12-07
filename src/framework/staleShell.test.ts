// @ts-expect-error tsconfig.app exposes only vite/client types; node's are not available to src
import { readFileSync } from 'node:fs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createHealer,
  entryScriptOf,
  fetchNextShell,
  PENDING_MS,
  POLL_MS,
  type HealerEnv,
} from './staleShell'

function fakeEnv(
  opts: {
    controlled?: boolean
    online?: boolean
    storage?: HealerEnv['storage'] | null
    nextShell?: HealerEnv['nextShell']
  } = {},
) {
  let listener: (() => void) | undefined
  const update = vi.fn(() => Promise.resolve())
  const store = new Map<string, string>()
  const currentPath = { value: '/diversion/' }
  const env: HealerEnv = {
    sw: {
      controller: opts.controlled === false ? null : ({} as ServiceWorker),
      getRegistration: vi.fn(async () => ({ update }) as unknown as ServiceWorkerRegistration),
      addEventListener: vi.fn((_type: string, cb: unknown) => {
        listener = cb as () => void
      }) as unknown as ServiceWorkerContainer['addEventListener'],
    },
    online: () => opts.online !== false,
    storage:
      opts.storage === null
        ? undefined
        : (opts.storage ?? {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
          }),
    reload: vi.fn(),
    path: () => currentPath.value,
    documentId: 'https://x/assets/index-AAA.js',
    nextShell: opts.nextShell,
  }
  return { env, swap: () => listener?.(), update, store, currentPath }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('stale-shell self-heal (#426)', () => {
  it('a failure followed by a newer worker taking control reloads exactly once', async () => {
    const { env, swap, update } = fakeEnv()
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(10)
    expect(update).toHaveBeenCalled() // an open tab must be told to look
    swap()
    await expect(p).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('a failure AFTER the swap reloads immediately', async () => {
    const { env, swap } = fakeEnv()
    const h = createHealer(env, 1000)
    swap()
    await expect(h.onChunkLoadFailure()).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('thirteen concurrent tile failures produce ONE reload', async () => {
    const { env, swap } = fakeEnv()
    const h = createHealer(env, 1000)
    const all = Array.from({ length: 13 }, () => h.onChunkLoadFailure())
    await vi.advanceTimersByTimeAsync(10)
    swap()
    await Promise.all(all)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('the FIRST install taking an uncontrolled page is not a stale shell', async () => {
    const { env, swap } = fakeEnv({ controlled: false })
    const h = createHealer(env, 1000)
    swap()
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('no newer worker within the wait: no reload (a missing chunk a reload cannot fix)', async () => {
    const { env } = fakeEnv()
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('a slow update still heals: a "no" lets the next failure ask again', async () => {
    const { env, swap } = fakeEnv()
    const h = createHealer(env, 1000)
    const first = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(first).resolves.toBe(false)
    swap()
    await expect(h.onChunkLoadFailure()).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('offline: never reloads, even with a swap', async () => {
    const { env, swap } = fakeEnv({ online: false })
    const h = createHealer(env, 1000)
    swap()
    await expect(h.onChunkLoadFailure()).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('loop guard: a document that already healed once never reloads again', async () => {
    const { env, swap, store } = fakeEnv()
    store.set('diversion:stale-shell-healed', env.documentId)
    const h = createHealer(env, 1000)
    swap()
    await expect(h.onChunkLoadFailure()).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('records the guard before reloading, keyed on this document', async () => {
    const { env, swap, store } = fakeEnv()
    const h = createHealer(env, 1000)
    swap()
    await h.onChunkLoadFailure()
    expect(store.get('diversion:stale-shell-healed')).toBe(env.documentId)
  })

  it('no storage (private mode) means no guard, so never reload', async () => {
    const { env, swap } = fakeEnv({ storage: null })
    const h = createHealer(env, 1000)
    swap()
    await expect(h.onChunkLoadFailure()).resolves.toBe(false)
    const throwing = fakeEnv({
      storage: {
        getItem: () => {
          throw new Error('denied')
        },
        setItem: () => {},
      },
    })
    const h2 = createHealer(throwing.env, 1000)
    throwing.swap()
    await expect(h2.onChunkLoadFailure()).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
    expect(throwing.env.reload).not.toHaveBeenCalled()
  })

  it('no service worker at all (dev, unsupported browser): never reloads', async () => {
    const { env } = fakeEnv()
    const h = createHealer({ ...env, sw: undefined }, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('a registration lookup that throws does not escape', async () => {
    const { env } = fakeEnv()
    ;(env.sw!.getRegistration as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'))
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
  })
  it('a swap that lands AFTER the wait expired still heals, with no new failure', async () => {
    // The new worker downloads the whole precache while the tiles compete for the
    // network; a tile that stays on screen never retries, so the swap must answer.
    const { env, swap } = fakeEnv()
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
    swap()
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('a page that booted UNCONTROLLED heals at the next deploy after its own worker', async () => {
    const { env, swap } = fakeEnv({ controlled: false })
    const h = createHealer(env, 1000)
    swap() // its own worker claims it: the baseline, not a stale shell
    swap() // a later deploy takes the page
    await expect(h.onChunkLoadFailure()).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('a swap with no failure never reloads (a running piece is never restarted)', async () => {
    const { env, swap } = fakeEnv()
    createHealer(env, 1000)
    swap()
    swap()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('a late swap AND a pending promise reload only once between them', async () => {
    const { env, swap } = fakeEnv()
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(10)
    swap() // resolves the waiter AND finds the pending failure
    await p
    expect(env.reload).toHaveBeenCalledTimes(1)
  })
  it('never reloads a screen the viewer has LEFT: a gallery failure must not restart a piece', async () => {
    const { env, swap, currentPath } = fakeEnv()
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure() // tiles 404 on the stale gallery
    await vi.advanceTimersByTimeAsync(10)
    currentPath.value = '/diversion/d/aurora/play' // a cached piece, now running
    swap()
    await expect(p).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('a container without addEventListener yields an inert healer, not a throw', async () => {
    const { env } = fakeEnv()
    const sw = { ...env.sw!, addEventListener: undefined } as unknown as HealerEnv['sw']
    const h = createHealer({ ...env, sw }, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
  })
  it('a HARD-reloaded page (uncontrolled, worker already active) heals at the next deploy', async () => {
    const { env, swap, update } = fakeEnv({ controlled: false })
    ;(env.sw!.getRegistration as ReturnType<typeof vi.fn>).mockResolvedValue({ update, active: { state: 'activated' } })
    const h = createHealer(env, 1000)
    await vi.advanceTimersByTimeAsync(0) // the boot-time registration lookup settles
    swap() // the NEXT deploy's worker: nothing claimed this page before it
    await expect(h.onChunkLoadFailure()).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })
})

// The first real deploy after #426 did not heal: the new worker had the page before (or
// while) it booted and no `controllerchange` was ever heard. Proof that needs no event.
describe('stale-shell self-heal without the swap event', () => {
  const NEW = 'https://x/assets/index-BBB.js'

  it('the controlling worker serves a different shell: reloads with NO event, at once', async () => {
    const nextShell = vi.fn(async () => NEW)
    const { env, update } = fakeEnv({ nextShell })
    const h = createHealer(env, 10_000)
    await expect(h.onChunkLoadFailure()).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled() // proof in hand: no update round, no 10 s wait
  })

  it('the same shell is no proof: waits for a swap, and none comes -> no reload', async () => {
    const nextShell = vi.fn(async () => 'https://x/assets/index-AAA.js')
    const { env } = fakeEnv({ nextShell })
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('a SILENT takeover during the wait is caught by the poll', async () => {
    let served = 'https://x/assets/index-AAA.js'
    const nextShell = vi.fn(async () => served)
    const { env } = fakeEnv({ nextShell })
    const h = createHealer(env, 1000)
    void h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(10)
    served = NEW // the new worker took the page; no event reached us
    await vi.advanceTimersByTimeAsync(POLL_MS + 10)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('a takeover a MINUTE later with no event still heals (the live timeline)', async () => {
    let served = 'https://x/assets/index-AAA.js'
    const { env } = fakeEnv({ nextShell: async () => served })
    const h = createHealer(env, 1000)
    await vi.advanceTimersByTimeAsync(0)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false) // the caller's answer is not held for a minute
    await vi.advanceTimersByTimeAsync(58_000)
    expect(env.reload).not.toHaveBeenCalled()
    served = NEW
    await vi.advanceTimersByTimeAsync(POLL_MS + 10)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('a different controller OBJECT with no event and no shell answer is a takeover', async () => {
    const { env } = fakeEnv() // no nextShell at all
    const h = createHealer(env, 1000)
    void h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(5000)
    expect(env.reload).not.toHaveBeenCalled()
    ;(env.sw as { controller: unknown }).controller = {} // the next deploy's worker
    await vi.advanceTimersByTimeAsync(POLL_MS + 10)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it('the poll gives up after PENDING_MS: a takeover after that is not this failure', async () => {
    let served = 'https://x/assets/index-AAA.js'
    const nextShell = vi.fn(async () => served)
    const { env } = fakeEnv({ nextShell })
    const h = createHealer(env, 1000)
    void h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(PENDING_MS + POLL_MS * 2)
    const asked = nextShell.mock.calls.length
    served = NEW
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(nextShell.mock.calls.length).toBe(asked) // stopped asking
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('an uncontrolled boot: its OWN worker appearing silently is not proof; a moved shell is', async () => {
    let served = 'https://x/assets/index-AAA.js'
    const { env } = fakeEnv({ controlled: false, nextShell: async () => served })
    const h = createHealer(env, 1000)
    void h.onChunkLoadFailure()
    ;(env.sw as { controller: unknown }).controller = {} // claimed, event unheard
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(env.reload).not.toHaveBeenCalled() // same shell: it IS this page's worker
    served = NEW
    await vi.advanceTimersByTimeAsync(POLL_MS + 10)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })

  it("an uncontrolled boot's own worker, claimed WITH its event, is the poll's baseline", async () => {
    const { env, swap } = fakeEnv({ controlled: false })
    const h = createHealer(env, 1000)
    ;(env.sw as { controller: unknown }).controller = {} // its own worker...
    swap() // ...heard claiming it: the baseline, not a takeover
    void h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('thirteen failures run ONE poll chain, not thirteen', async () => {
    const nextShell = vi.fn(async () => 'https://x/assets/index-AAA.js')
    const { env } = fakeEnv({ nextShell })
    const h = createHealer(env, 1000)
    for (let i = 0; i < 13; i++) void h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(10)
    const atFailure = nextShell.mock.calls.length // the in-flight check
    await vi.advanceTimersByTimeAsync(POLL_MS * 3 + 10)
    expect(nextShell.mock.calls.length - atFailure).toBe(3)
  })

  it('a worker still ACTIVATING at boot is the page\'s own: its claim is the baseline', async () => {
    const { env, swap, update } = fakeEnv({ controlled: false })
    ;(env.sw!.getRegistration as ReturnType<typeof vi.fn>).mockResolvedValue({ update, active: { state: 'activating' } })
    const h = createHealer(env, 1000)
    await vi.advanceTimersByTimeAsync(0)
    ;(env.sw as { controller: unknown }).controller = {}
    swap() // its own clients.claim()
    void h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('an UNCONTROLLED page never asks: its fetch is not what its reload would get', async () => {
    const nextShell = vi.fn(async () => NEW)
    const { env } = fakeEnv({ controlled: false, nextShell })
    const h = createHealer(env, 1000)
    const p = h.onChunkLoadFailure()
    await vi.advanceTimersByTimeAsync(1500)
    await expect(p).resolves.toBe(false)
    expect(nextShell).not.toHaveBeenCalled()
    expect(env.reload).not.toHaveBeenCalled()
  })

  it('an unanswerable shell (throws, or null) is no proof', async () => {
    for (const nextShell of [vi.fn(async () => null), vi.fn(async () => Promise.reject(new Error('x')))]) {
      const { env } = fakeEnv({ nextShell })
      const h = createHealer(env, 1000)
      const p = h.onChunkLoadFailure()
      await vi.advanceTimersByTimeAsync(1500)
      await expect(p).resolves.toBe(false)
      expect(env.reload).not.toHaveBeenCalled()
    }
  })

  it('a moved shell still honours offline, the loop guard and the left-screen rule', async () => {
    const off = fakeEnv({ online: false, nextShell: async () => NEW })
    await createHealer(off.env, 1000).onChunkLoadFailure()
    expect(off.env.reload).not.toHaveBeenCalled()

    const guarded = fakeEnv({ nextShell: async () => NEW })
    guarded.store.set('diversion:stale-shell-healed', guarded.env.documentId)
    await expect(createHealer(guarded.env, 1000).onChunkLoadFailure()).resolves.toBe(false)
    expect(guarded.env.reload).not.toHaveBeenCalled()

    let release: (v: string) => void = () => {}
    const left = fakeEnv({ nextShell: () => new Promise<string>((r) => (release = r)) })
    const p = createHealer(left.env, 1000).onChunkLoadFailure()
    left.currentPath.value = '/diversion/d/aurora/play' // moved on before the answer
    release(NEW)
    await expect(p).resolves.toBe(false)
    expect(left.env.reload).not.toHaveBeenCalled()
  })

  it('thirteen tiles with a moved shell: one reload', async () => {
    const nextShell = vi.fn(async () => NEW)
    const { env } = fakeEnv({ nextShell })
    const h = createHealer(env, 1000)
    await Promise.all(Array.from({ length: 13 }, () => h.onChunkLoadFailure()))
    expect(env.reload).toHaveBeenCalledTimes(1)
  })
})

describe('entryScriptOf', () => {
  it('reads the module entry past the inline preload and registerSW scripts', () => {
    const html = readFileSync('index.html', 'utf8') as string
    expect(html.length).toBeGreaterThan(0)
    // The source index.html points at the TS entry; the built one at the hashed chunk.
    expect(entryScriptOf(html, 'https://h/diversion/index.html?__WB_REVISION__=abc')).toBe('https://h/src/main.tsx')
    const built = `<!doctype html><head><meta charset="UTF-8"><script>/*preload*/</script>
      <script type="module" crossorigin src="/diversion/assets/index-CE5jGlem.js"></script>
      <link rel="modulepreload" crossorigin href="/diversion/assets/rolldown-runtime-QTnfLwEv.js">
      <script id="vite-plugin-pwa:register-sw" src="/diversion/registerSW.js"></script></head>`
    expect(entryScriptOf(built, 'https://h/diversion/index.html?__WB_REVISION__=abc')).toBe(
      'https://h/diversion/assets/index-CE5jGlem.js',
    )
  })

  it('no module entry, or garbage: null, never a throw', () => {
    expect(entryScriptOf('<p>404</p>', 'https://h/x')).toBeNull()
    expect(entryScriptOf('', 'https://h/x')).toBeNull()
  })
})

describe('fetchNextShell', () => {
  const html = '<script type="module" crossorigin src="/diversion/assets/index-NEW.js"></script>'
  const answer = (body: string, init: { status?: number; url?: string } = {}) => {
    const res = new Response(body, { status: init.status ?? 200 })
    Object.defineProperty(res, 'url', { value: init.url ?? '' })
    return res
  }

  it('asks for BASE_URL + index.html, never the origin root', async () => {
    const f = vi.fn(async () => answer(html, { url: 'https://h/diversion/index.html' }))
    await expect(fetchNextShell(f as unknown as typeof fetch, '/diversion/', 'https://h/diversion/d/x/play')).resolves.toBe(
      'https://h/diversion/assets/index-NEW.js',
    )
    expect((f.mock.calls[0] as unknown[])[0]).toBe('https://h/diversion/index.html')
  })

  it('a non-ok answer is no proof, even when its body is a shell (Pages 404.html)', async () => {
    const f = vi.fn(async () => answer(html, { status: 404, url: 'https://h/diversion/index.html' }))
    await expect(fetchNextShell(f as unknown as typeof fetch, '/diversion/', 'https://h/diversion/')).resolves.toBeNull()
  })

  it('a synthetic answer with no url resolves against the page', async () => {
    const f = vi.fn(async () => answer(html))
    await expect(fetchNextShell(f as unknown as typeof fetch, '/diversion/', 'https://h/diversion/')).resolves.toBe(
      'https://h/diversion/assets/index-NEW.js',
    )
  })
})
