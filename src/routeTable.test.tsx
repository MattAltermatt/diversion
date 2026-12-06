import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { routes } from './routeTable'
import { staleShell } from './framework/staleShell'
import { reloadForFreshChunks } from './framework/RouteLoadError'
import { RootError, UnknownDiversion } from './framework/NotFound'
import { NOT_FOUND_TITLE } from './framework/useDocumentTitle'

// #427: a URL that matched no route rendered React Router's developer page ("Hey
// developer 👋") with no way back. These mount the app's REAL route table, so deleting
// the `*` route or the root errorElement fails here, not in a hand-built copy.
const DEV_PAGE = /Hey developer|Unexpected Application Error/

// The routed screens use their DEFAULT heal and reload. Mocked at the module so the
// tests below can prove the defaults reach the real ones — an injected spy alone
// left `healStaleShell = () => Promise.resolve(false)` green (round-2 review).
const heal = vi.hoisted(() => ({ onChunkLoadFailure: vi.fn(() => Promise.resolve(false)) }))
vi.mock('./framework/staleShell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./framework/staleShell')>()),
  staleShell: vi.fn(() => heal),
}))
vi.mock('./framework/RouteLoadError', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./framework/RouteLoadError')>()),
  reloadForFreshChunks: vi.fn(() => Promise.resolve()),
}))

function mount(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

describe('not-found screens (#427)', () => {
  beforeEach(() => {
    vi.stubGlobal('scrollTo', vi.fn())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // The issue's own live repro (Config is /d/<slug>, there is no /config), plus a
  // path outside /d/ entirely and one with too many segments.
  it.each(['/d/flow-field/config', '/nope', '/d/flow-field/play/extra'])(
    'an unmatched path %s gets the app’s not-found screen',
    (path) => {
      const router = mount(path)
      // Matched by the `*` route, not caught as a 404 by the root errorElement —
      // which would render the same words, so the text alone cannot tell them apart.
      // The errorElement path also drops ScrollRestoration and logs a router error.
      expect(router.state.errors).toBeNull()
      expect(router.state.matches.at(-1)?.route.path).toBe('*')
      // ...and nested inside the Root layout, which carries ScrollRestoration. A
      // top-level `*` sibling would pass every other assertion here.
      expect(router.state.matches[0].route.element).toBe(routes[0].element)
      expect(document.title).toBe(NOT_FOUND_TITLE)
      expect(screen.getByText('This page doesn’t exist.')).toBeTruthy()
      expect(screen.getByRole('link', { name: '← All diversions' }).getAttribute('href')).toBe(
        '/',
      )
      expect(document.body.textContent).not.toMatch(DEV_PAGE)
    },
  )

  it('the gallery link actually leaves the not-found screen', async () => {
    const router = mount('/nope')
    await act(async () => {
      screen.getByRole('link', { name: '← All diversions' }).click()
    })
    expect(router.state.location.pathname).toBe('/')
  })

  it.each(['/d/not-a-piece', '/d/not-a-piece/play'])(
    'an unknown slug at %s says so and links home',
    (path) => {
      mount(path)
      expect(screen.getByText('There’s no diversion here.')).toBeTruthy()
      expect(screen.getByRole('link', { name: '← All diversions' })).toBeTruthy()
      expect(screen.getByRole('heading', { name: 'There’s no diversion here.' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
      // The route's own title effect runs after the screen's; both must say "not found".
      expect(document.title).toBe(NOT_FOUND_TITLE)
    },
  )

  it('an unknown slug arms the stale-shell heal once and its Reload reloads', async () => {
    // The likeliest visitor here is a returning one on the PREVIOUS precached shell,
    // opening the link to a piece that just shipped (#426) — no chunk fails, so this
    // is the only thing that arms the heal.
    const autoHeal = vi.fn(() => Promise.resolve(false))
    const onReload = vi.fn()
    const router = createMemoryRouter(
      [{ path: '/', element: <UnknownDiversion autoHeal={autoHeal} onReload={onReload} /> }],
      { initialEntries: ['/'] },
    )
    render(<RouterProvider router={router} />)
    expect(autoHeal).toHaveBeenCalledTimes(1)
    await act(async () => {
      screen.getByRole('button', { name: 'Reload' }).click()
    })
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Reloading…' }).hasAttribute('disabled')).toBe(true)
  })

  it.each(['/d/not-a-piece', '/nope'])(
    'the routed screen at %s arms the REAL stale-shell heal once',
    async (path) => {
      heal.onChunkLoadFailure.mockClear()
      mount(path)
      expect(staleShell).toHaveBeenCalled()
      expect(heal.onChunkLoadFailure).toHaveBeenCalledTimes(1)
    },
  )

  it('the routed unknown-slug Reload calls the real reload, and the heal stays once', async () => {
    heal.onChunkLoadFailure.mockClear()
    vi.mocked(reloadForFreshChunks).mockClear()
    mount('/d/not-a-piece')
    await act(async () => {
      screen.getByRole('button', { name: 'Reload' }).click()
    })
    expect(reloadForFreshChunks).toHaveBeenCalledTimes(1)
    // The click re-renders; an effect without its [] deps would heal again here.
    expect(heal.onChunkLoadFailure).toHaveBeenCalledTimes(1)
  })

  it.each(['/d/not-a-piece', '/d/not-a-piece/play', '/nope'])(
    'leaving %s restores the tab title it found',
    async (path) => {
      // Rests on React running deletion cleanups parent-first: the route and its
      // child NotFound both set the title, and the child's restore must land last.
      document.title = 'BASELINE'
      const router = mount(path)
      expect(document.title).toBe(NOT_FOUND_TITLE)
      await act(async () => {
        await router.navigate('/')
      })
      expect(router.state.location.pathname).toBe('/')
      expect(document.title).toBe('BASELINE')
    },
  )

  it('the root route declares the app’s error element', () => {
    // The `*` route means a 404 never reaches it; what it catches is a throw outside
    // the /d/:slug boundaries. Asserted structurally because the only such throw today
    // would come from Gallery, which this test cannot make throw without a mock.
    expect(routes[0].errorElement).toBeTruthy()
    expect((routes[0].errorElement as { type: unknown }).type).toBe(RootError)
  })
})

describe('RootError', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  function Boom(): never {
    throw new Error('boom')
  }

  it('a render throw gets app chrome with a working reload, not the developer page', async () => {
    // Under the Pages base: a hardcoded '/' would leave the app for the account root,
    // and BASE_URL is '/' under vitest, so the stub is what makes this assertion bite.
    vi.stubEnv('BASE_URL', '/diversion/')
    const onReload = vi.fn()
    const router = createMemoryRouter(
      [{ path: '/', element: <Boom />, errorElement: <RootError onReload={onReload} /> }],
      { initialEntries: ['/'] },
    )
    render(<RouterProvider router={router} />)
    expect(screen.getByRole('heading', { name: 'Something went wrong.' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '← All diversions' }).getAttribute('href')).toBe(
      '/diversion/',
    )
    await act(async () => {
      screen.getByRole('button', { name: 'Reload' }).click()
    })
    expect(onReload).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toMatch(DEV_PAGE)
  })

  it('a router 404 that reaches it renders the not-found screen', () => {
    // No `*` route here, so the unmatched path reaches the errorElement as a 404.
    const router = createMemoryRouter(
      [{ path: '/', element: <p>home</p>, errorElement: <RootError /> }],
      { initialEntries: ['/missing'] },
    )
    render(<RouterProvider router={router} />)
    expect(screen.getByText('This page doesn’t exist.')).toBeTruthy()
  })
})
