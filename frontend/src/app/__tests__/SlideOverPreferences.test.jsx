import { webcrypto } from 'node:crypto'
import { useContext } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SlideOver } from '@/components/ui/SlideOver'
import { SlideOverWidthOwner } from '@/components/ui/slideOverWidth'
import { AuthContext } from '@/lib/auth/AuthContext'
import { safeStorage } from '@/lib/safe-storage'
import { SlideOverPreferences } from '../SlideOverPreferences'

function Panel() {
  const ready = Boolean(useContext(SlideOverWidthOwner))
  return <SlideOver open portal title="Work" widthKey="note" data-ready={ready} />
}

function view(id, facility = 'facility-one', sessionReady = true) {
  const user = id ? { id, accessContext: { facility_id: facility } } : null
  return (
    <AuthContext.Provider value={{ user, sessionReady, isAuthenticated: Boolean(user) }}>
      <SlideOverPreferences><Panel /></SlideOverPreferences>
    </AuthContext.Provider>
  )
}

const panel = () => screen.getByRole('dialog')
const ready = () => waitFor(() => expect(panel()).toHaveAttribute('data-ready', 'true'))
const press = key => fireEvent.keyDown(screen.getByRole('separator'), { key })

describe('Slide-over preferences on a shared computer', () => {
  beforeEach(() => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true })
    vi.stubGlobal('crypto', webcrypto)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('isolates the same open panel across clinicians, facilities, logout, re-entry and reset', async () => {
    safeStorage.setJSON('panel_width_note', 470)
    const write = vi.spyOn(safeStorage, 'setJSON')
    const { rerender } = render(view('first-clinician'))
    await ready()
    expect(panel().style.width).toBe('')
    press('Home')
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/^panel_width_[a-f0-9]{64}:note$/), 320)
    rerender(view('second-clinician'))
    expect(panel().style.width).toBe('')
    await ready()
    expect(panel().style.width).toBe('')
    press('End')
    const second = panel().style.width
    expect(second).toBe(window.innerWidth + 'px')
    rerender(view(null))
    expect(panel().style.width).toBe('')
    press('Home')
    rerender(view('first-clinician', 'facility-one', false))
    expect(panel()).toHaveAttribute('data-ready', 'false')
    press('Enter')
    expect(write).toHaveBeenCalledTimes(2)
    rerender(view('first-clinician', 'facility-two'))
    await ready()
    expect(panel().style.width).toBe('')
    rerender(view('first-clinician'))
    await ready()
    expect(panel().style.width).toBe('320px')
    press('Enter')
    rerender(view('second-clinician'))
    await ready()
    expect(panel().style.width).toBe(second)
    rerender(view('first-clinician'))
    await ready()
    expect(panel().style.width).toBe('')
    expect(safeStorage.getJSON('panel_width_note')).toBe(470)
  })

  it('keeps fallback widths isolated when persistent storage is unavailable', async () => {
    vi.spyOn(safeStorage, 'setJSON').mockReturnValue(false)
    const { rerender } = render(view('offline-one'))
    await ready()
    press('Home')
    rerender(view('offline-two'))
    await ready()
    expect(panel().style.width).toBe('')
    rerender(view('offline-one'))
    await ready()
    expect(panel().style.width).toBe('320px')
    press('Enter')
  })
})
