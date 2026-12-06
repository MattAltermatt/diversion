import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHealer, type HealerEnv } from './staleShell'

function fakeEnv(opts: { controlled?: boolean; online?: boolean; storage?: HealerEnv['storage'] | null } = {}) {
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
    ;(env.sw!.getRegistration as ReturnType<typeof vi.fn>).mockResolvedValue({ update, active: {} })
    const h = createHealer(env, 1000)
    await vi.advanceTimersByTimeAsync(0) // the boot-time registration lookup settles
    swap() // the NEXT deploy's worker: nothing claimed this page before it
    await expect(h.onChunkLoadFailure()).resolves.toBe(true)
    expect(env.reload).toHaveBeenCalledTimes(1)
  })
})
