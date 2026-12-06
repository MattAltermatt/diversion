import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { diversionTitle, NOT_FOUND_TITLE, useDocumentTitle } from './useDocumentTitle'

describe('diversionTitle', () => {
  it('distinguishes the two diversion routes, which are distinct URLs', () => {
    expect(diversionTitle('Flow Field', 'play')).toBe('Flow Field — Diversion')
    expect(diversionTitle('Flow Field', 'config')).toBe('Flow Field settings — Diversion')
  })

  it('names an unknown piece (a 404 slug) as not found, matching NotFound (#427)', () => {
    expect(diversionTitle(undefined, 'play')).toBe(NOT_FOUND_TITLE)
    expect(diversionTitle(undefined, 'config')).toBe(NOT_FOUND_TITLE)
  })
})

describe('useDocumentTitle', () => {
  it('sets the title and restores the previous one on unmount', () => {
    document.title = 'Diversion'
    const { unmount, rerender } = renderHook(({ t }) => useDocumentTitle(t), {
      initialProps: { t: 'Flow Field — Diversion' },
    })
    expect(document.title).toBe('Flow Field — Diversion')

    // A slug change re-runs the effect rather than stacking a second one.
    rerender({ t: 'Ablation — Diversion' })
    expect(document.title).toBe('Ablation — Diversion')

    // Back to the gallery: the piece's name must not keep being announced.
    unmount()
    expect(document.title).toBe('Diversion')
  })
})
