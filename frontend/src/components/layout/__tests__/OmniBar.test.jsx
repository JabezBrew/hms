import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { OmniBar } from '../OmniBar'

const openDialog = vi.fn()
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ facilityCode: 'MAIN' }) }))
vi.mock('@/shared/components/omni-search/OmniSearchContext', () => ({
  useOmniSearch: () => ({ openDialog }),
}))
vi.mock('@/components/ui/sidebar', () => ({ SidebarTrigger: () => null }))
vi.mock('../../theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('../NotificationCenter', () => ({ default: () => null }))
vi.mock('../sidebar', () => ({ ChronicleNavigation: () => <nav aria-label="Clinical navigation" /> }))

function renderToolbar(clinical) {
  const connection = new EventTarget()
  vi.stubGlobal('navigator', { onLine: true, connection })
  render(<MemoryRouter><OmniBar clinical={clinical} /></MemoryRouter>)
  return {
    status: within(screen.getByRole('banner')).getByRole('status'),
    changeLink(values) {
      Object.assign(connection, values)
      act(() => connection.dispatchEvent(new Event('change')))
    },
    setOnline(online) {
      navigator.onLine = online
      fireEvent(window, new Event(online ? 'online' : 'offline'))
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('toolbar connectivity status', () => {
  it.each([true, false])('keeps one polite live region and working search in clinical=%s', (clinical) => {
    const { status, changeLink } = renderToolbar(clinical)
    const search = screen.getByRole('button', { name: /Search patients/ })
    expect(search).toHaveAttribute('aria-keyshortcuts', 'Meta+K Control+K')
    expect(screen.queryAllByRole('navigation', { name: 'Clinical navigation' })).toHaveLength(clinical ? 1 : 0)
    expect(screen.queryByRole('button', { name: /^facility:/i })).not.toBeInTheDocument()
    search.focus()
    expect(status).toBeEmptyDOMElement()
    changeLink({ saveData: true })
    expect(status).toHaveTextContent('Limited connection')
    expect(status.querySelector('svg')).toHaveClass('lucide-wifi', 'bg-[var(--chronicle-amber-bg)]')
    changeLink({ effectiveType: '2g' })
    expect(status).toHaveTextContent('Slow connection')
    expect(status.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(search).toHaveFocus()
    fireEvent.click(search)
    expect(openDialog).toHaveBeenCalledTimes(1)
    changeLink({ effectiveType: '4g', saveData: false })
    expect(status).toBeEmptyDOMElement()
  })

  it('gives offline priority, then clears the brief reconnect message', () => {
    vi.useFakeTimers()
    const { status, changeLink, setOnline } = renderToolbar(true)
    setOnline(false)
    changeLink({ effectiveType: '2g' })
    expect(status).toHaveTextContent('Offline')
    expect(status.querySelector('svg')).toHaveClass('lucide-wifi-off')
    setOnline(true)
    expect(status).toHaveTextContent('Slow connection')
    setOnline(false)
    changeLink({ effectiveType: '4g' })
    setOnline(true)
    expect(status).toHaveTextContent('Back online')
    expect(status.querySelector('svg')).toHaveClass('bg-[var(--chronicle-emerald-bg)]')
    act(() => vi.advanceTimersByTime(3000))
    expect(status).toBeEmptyDOMElement()
  })
})
