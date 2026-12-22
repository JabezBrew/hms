import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import AnalyticsPage from '../pages/AnalyticsPage'
import InventoryDashboardPage from '../pages/InventoryDashboardPage'

const fixtures = vi.hoisted(() => ({
  role: 'store_keeper', controlled: false, request: vi.fn(), rust: true, canRead: true, inventoryViewer: true,
  legacyConsumption: vi.fn(), legacyValue: vi.fn(), legacyExpiry: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: {
    id: '73100000-0000-4000-8000-000000000001',
    role: fixtures.role,
    adminAccess: { capabilities: fixtures.inventoryViewer
      ? ['inventory.view', ...(fixtures.controlled ? ['patient.demographics.view', 'controlled_substance.manage'] : [])]
      : ['pharmacy.dispense', 'patient.demographics.view'] },
    accessContext: {
      facility_id: '73100000-0000-4000-8000-000000000002', active_profile: 'hospital',
      features: ['inventory'], patient_visibility: fixtures.inventoryViewer && !fixtures.controlled ? [] : ['demographics'],
    },
  } }),
}))
vi.mock('@/contexts/ReadOnlyModeContext', () => ({
  useReadOnlyMode: () => ({ networkConfirmed: true, canRead: fixtures.canRead, networkDecision: { classification: 'onsite' } }),
}))
vi.mock('@/lib/api/v2/runtime', async original => ({ ...await original(), isRustV2ApiMode: () => fixtures.rust }))
vi.mock('@/lib/api/v2/networkAccessGuard', async original => ({ ...await original(), networkClockCurrent: () => true }))
vi.mock('@/lib/api/v2/client', async original => {
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client')
  return {
    ...await original(),
    subscribeV2ClientScope: () => () => {},
    getV2ClientScopeKey: () => 'native-inventory-test',
    v2Api: createGeneratedClient(request => fixtures.request(request)),
  }
})
vi.mock('@/features/inventory/hooks', () => ({
  useConsumptionAnalytics: fixtures.legacyConsumption,
  useStockValuation: fixtures.legacyValue,
  useExpiringItems: fixtures.legacyExpiry,
  useInventoryDashboardMetrics: () => ({ data: {} }),
  useLowStockAlerts: () => ({ data: [] }),
  useABCAnalysis: () => ({ data: {} }),
  useSupplierPerformance: () => ({ data: {} }),
}))

function lot(suffix, batchNumber, date) {
  return {
    id: `73100000-0000-4000-8000-00000000000${suffix}`,
    item_id: '73100000-0000-4000-8000-000000000009',
    item_name: 'Synthetic stock', location_name: 'Synthetic store',
    batch_number: batchNumber, quantity_on_hand: 12, expires_on: date,
  }
}

function open(path, Page) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}><Page /></MemoryRouter>
  </QueryClientProvider>)
}

beforeEach(() => {
  fixtures.role = 'store_keeper'
  fixtures.controlled = false
  fixtures.rust = true
  fixtures.canRead = true
  fixtures.inventoryViewer = true
  fixtures.legacyConsumption.mockReset().mockReturnValue({ data: {} })
  fixtures.legacyValue.mockReset().mockReturnValue({ data: {} })
  fixtures.legacyExpiry.mockReset().mockReturnValue({ data: [] })
  fixtures.request.mockReset().mockImplementation(async ({ method, path, query }) => {
    if (method === 'GET' && path === '/api/v2/inventory/dashboard-summary') {
      return { data: { total_items: 9, low_stock_count: 2, expiring_soon_count: 3, total_stock_value_minor: 0, pending_requisitions: 4, pending_grns: 0, discrepancies: 1 } }
    }
    if (method === 'GET' && path === '/api/v2/inventory/analytics/consumption') {
      const posting = {
        id: query.cursor ? 'posting-two' : 'posting-one',
        item_name: query.cursor ? 'Second posted item' : 'First posted item',
        location_name: 'Synthetic store',
        quantity_issued: '9223372036854775808',
        stock_unit: query.cursor ? null : 'tablet',
        posted_at: '2020-01-01T00:00:00Z',
      }
      return { data: [posting], page: { has_next: !query.cursor, next_cursor: query.cursor ? null : 'synthetic-next' } }
    }
    if (method !== 'GET' || path !== '/api/v2/inventory/stock-batches') throw new Error('Unexpected SDK request')
    if (query.expired) return { data: [lot(5, 'EXPIRED-LOT', '2026-12-01')], page: { has_next: false, next_cursor: null } }
    if (query.cursor) return { data: [lot(4, 'NEXT-LOT', '2026-12-22')], page: { has_next: false, next_cursor: null } }
    return { data: [lot(3, 'FIRST-LOT', '2026-12-10')], page: { has_next: true, next_cursor: 'synthetic-next' } }
  })
})

it('uses server expiry filters, numeric windows, exact calendar dates and native cursors', async () => {
  const user = userEvent.setup()
  open('/inventory/analytics', AnalyticsPage)
  expect(await screen.findByText('FIRST-LOT')).toBeInTheDocument()
  const table = screen.getByRole('grid', { name: 'Stock expiry by batch' })
  expect(within(table).getByText('10 Dec 2026')).toHaveAttribute('datetime', '2026-12-10')
  expect(fixtures.request).toHaveBeenCalledWith(expect.objectContaining({ query: { expiring_within_days: 30, limit: 25 } }))
  await user.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByText('NEXT-LOT')).toBeInTheDocument()
  expect(fixtures.request).toHaveBeenCalledWith(expect.objectContaining({ query: { expiring_within_days: 30, limit: 25, cursor: 'synthetic-next' } }))
  await user.selectOptions(screen.getByLabelText('Expiry window'), 'expired')
  expect(await screen.findByText('EXPIRED-LOT')).toBeInTheDocument()
  expect(fixtures.request).toHaveBeenCalledWith(expect.objectContaining({ query: { expired: true, limit: 25 } }))
  expect(screen.queryByText('NEXT-LOT')).toBeNull()
  expect(fixtures.legacyConsumption).not.toHaveBeenCalled()
})

it('uses a filtered dashboard preview and hides unsupported valuation and activity', async () => {
  open('/inventory', InventoryDashboardPage)
  expect(await screen.findByText('Depleted stock batches')).toBeInTheDocument()
  expect(await screen.findByText(/FIRST-LOT/)).toHaveTextContent('Synthetic store')
  expect(screen.getByRole('link', { name: 'View items' })).toHaveAttribute('href', '/inventory/items')
  expect(screen.queryByRole('link', { name: 'New purchase requisition' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Item catalog' })).toHaveAttribute('href', '/inventory/catalog')
  expect(screen.queryByRole('link', { name: 'Controlled registers' })).toBeNull()
  expect(screen.queryByText('Discrepancies to resolve')).toBeNull()
  expect(fixtures.request.mock.calls.map(([request]) => request.path).sort()).toEqual([
    '/api/v2/inventory/dashboard-summary', '/api/v2/inventory/stock-batches',
  ])
  expect(fixtures.request).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/v2/inventory/stock-batches', query: { expiring_within_days: 30, limit: 5 } }))
  expect(screen.queryByText('Stock Value')).toBeNull()
  expect(screen.queryByText('No recent activity')).toBeNull()
  expect(fixtures.legacyExpiry).not.toHaveBeenCalled()
})

it('offers controlled register actions to authorized pharmacy staff', async () => {
  fixtures.role = 'pharmacist'
  fixtures.controlled = true
  open('/inventory', InventoryDashboardPage)
  expect(await screen.findByText('Discrepancies to resolve')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Controlled registers' })).toHaveAttribute('href', '/inventory/controlled')
})

it('gates unsupported native deep links without drawing a zero valuation', () => {
  open('/inventory/analytics?tab=valuation', AnalyticsPage)
  expect(screen.getByText('Report unavailable')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'View stock expiry' })).toHaveAttribute('href', '/inventory/analytics')
  expect(fixtures.legacyValue).not.toHaveBeenCalled()
  expect(fixtures.request).not.toHaveBeenCalled()
})

it('keeps the Django report branch available', async () => {
  fixtures.rust = false
  open('/inventory/analytics?tab=consumption', AnalyticsPage)
  await waitFor(() => expect(fixtures.legacyConsumption).toHaveBeenCalledWith({ period: '30d' }))
  expect(screen.getByText('Total Consumption')).toBeInTheDocument()
  expect(fixtures.request).not.toHaveBeenCalled()
})

it('conceals the report and dispatches no protected reads without a confirmed read decision', () => {
  fixtures.canRead = false
  open('/inventory/analytics', AnalyticsPage)
  expect(screen.getByText('Inventory analytics unavailable')).toBeInTheDocument()
  expect(fixtures.request).not.toHaveBeenCalled()
})

function dispensingRequests() {
  return fixtures.request.mock.calls.map(([request]) => request)
    .filter(request => request.path === '/api/v2/inventory/analytics/consumption')
}

it('opens the native dispensing deep link, keeps a fixed UTC window through paging and resets on period change', async () => {
  const user = userEvent.setup()
  open('/inventory/analytics?tab=consumption&period=7d', AnalyticsPage)
  const table = await screen.findByRole('grid', { name: 'Posted dispensing' })
  expect(within(table).getByText('First posted item')).toBeInTheDocument()
  expect(within(table).getByText('9,223,372,036,854,775,808')).toBeInTheDocument()
  expect(within(table).getByText('tablet')).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Reporting period' })).toHaveValue('7d')
  expect(screen.getByRole('link', { name: 'Posted dispensing' })).toHaveAttribute('aria-current', 'page')

  const [first] = dispensingRequests()
  expect(first.signal).toBeInstanceOf(AbortSignal)
  expect(Date.parse(first.query.end_at) - Date.parse(first.query.start_at)).toBe(7 * 86400000)
  await user.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByText('Second posted item')).toBeInTheDocument()
  expect(screen.getByText('Unknown')).toBeInTheDocument()
  expect(dispensingRequests().at(-1).query).toEqual({ ...first.query, cursor: 'synthetic-next' })

  const period = screen.getByRole('combobox', { name: 'Reporting period' })
  period.focus()
  await user.selectOptions(period, '1y')
  expect(period).toHaveFocus()
  expect(await screen.findByText('First posted item')).toBeInTheDocument()
  const { start_at: startAt, end_at: endAt, cursor } = dispensingRequests().at(-1).query
  expect(Date.parse(endAt) - Date.parse(startAt)).toBe(365 * 86400000)
  expect(cursor).toBeUndefined()
  expect(fixtures.legacyConsumption).not.toHaveBeenCalled()
  expect(fixtures.legacyValue).not.toHaveBeenCalled()
})

it('blocks the native dispensing report without inventory or current network access', async () => {
  fixtures.inventoryViewer = false
  const first = open('/inventory/analytics?tab=consumption', AnalyticsPage)
  expect(screen.getByText('Inventory analytics unavailable')).toBeInTheDocument()
  expect(fixtures.request).not.toHaveBeenCalled()
  first.unmount()

  fixtures.inventoryViewer = true
  fixtures.canRead = false
  open('/inventory/analytics?tab=consumption', AnalyticsPage)
  expect(screen.getByText('Inventory analytics unavailable')).toBeInTheDocument()
  expect(fixtures.request).not.toHaveBeenCalled()
})
