import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { harness } from '../test-setup'

// The healer itself is covered in framework/staleShell.test.ts. These pin the WIRING
// (#426): deleting either call site would otherwise leave every suite green, and the
// stale gallery would go back to blank tiles with nothing failing.
const heal = vi.hoisted(() => vi.fn(() => Promise.resolve(false)))
vi.mock('../framework/staleShell', () => ({
  staleShell: () => ({ onChunkLoadFailure: heal, waitForFreshShell: async () => false }),
}))
vi.mock('../framework/registry', async (orig) => ({
  ...(await orig<typeof import('../framework/registry')>()),
  peekDiversion: () => undefined,
  loadDiversion: () => Promise.reject(new Error('404: old chunk name')),
}))

const { Gallery } = await import('./Gallery')
const { RouteLoadError } = await import('../framework/RouteLoadError')

afterEach(() => {
  cleanup()
  heal.mockClear()
})

describe('stale-shell wiring (#426)', () => {
  it('a gallery tile whose chunk fails asks the healer', async () => {
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>,
    )
    const io = harness.lastIntersectionObserver
    expect(io).toBeTruthy()
    await act(async () => {
      io!.cb([{ isIntersecting: true } as IntersectionObserverEntry], io as never)
      await new Promise((r) => setTimeout(r, 250)) // > the 160ms near debounce
    })
    expect(heal).toHaveBeenCalled()
  })

  it('the route error screen asks the healer on mount by DEFAULT', () => {
    render(
      <MemoryRouter>
        <RouteLoadError />
      </MemoryRouter>,
    )
    expect(heal).toHaveBeenCalledTimes(1)
  })
})
