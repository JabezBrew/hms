import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PspReconciliationPage from '../PspReconciliationPage'

const state = vi.hoisted(() => ({ intentsError: null, reloadIntents: vi.fn(), reloadBatches: vi.fn() }))

vi.mock('@/features/billing/hooks', () => ({
  usePaymentIntents: () => ({
    data: { count: 0, results: [], next: null },
    isLoading: false,
    error: state.intentsError,
    refetch: state.reloadIntents,
  }),
  useSettlementBatches: () => ({
    data: { count: 0, results: [], next: null },
    isLoading: false,
    error: null,
    refetch: state.reloadBatches,
  }),
  useImportSettlement: () => ({
    isPending: false,
    mutateAsync: vi.fn(),
  }),
  useSettlementLines: () => ({
    data: { count: 0, results: [], next: null },
    isLoading: false,
  }),
}))

vi.mock('@/components/ui/VirtualizedTable', () => ({
  VirtualizedTable: () => <div data-testid="virtualized-table" />,
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>
}

function renderPage(route = '/billing/psp') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <PspReconciliationPage />
      <LocationProbe />
    </MemoryRouter>
  )
}

async function openSettlementsTab() {
  const user = userEvent.setup()
  await user.click(screen.getByRole('tab', { name: /settlements/i }))
}

describe('PspReconciliationPage Rust V2 settlement guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.intentsError = null
  })

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__
  })

  it('hides settlement import controls in Rust V2 mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }

    renderPage()
    await openSettlementsTab()

    expect(screen.getByTestId('location-probe')).toHaveTextContent('/billing/psp?tab=settlements')
    expect(screen.queryByText('Import Settlement Statement')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^import$/i })).not.toBeInTheDocument()
    expect(screen.getByText(/settlement batches are read-only. importing new statements is unavailable/i)).toBeInTheDocument()
  })

  it('keeps the other tab usable during a list failure and refreshes the selected list', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    state.intentsError = new Error('Unavailable')
    renderPage()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load payment intents')
    await openSettlementsTab()
    expect(screen.getByText('No settlement batches found.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(state.reloadBatches).toHaveBeenCalledOnce()
    expect(state.reloadIntents).not.toHaveBeenCalled()
  })

  it('keeps settlement import controls available outside Rust V2 mode', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }

    renderPage()
    await openSettlementsTab()

    expect(screen.getByTestId('location-probe')).toHaveTextContent('/billing/psp?tab=settlements')
    expect(screen.getByText('Import Settlement Statement')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^import$/i })).toBeInTheDocument()
  })
})
