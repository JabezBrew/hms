import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ProcurementPage from './ProcurementPage'

const fixtures = vi.hoisted(() => ({
  id: '30400000-0000-4000-8000-000000000001',
  order: '30400000-0000-4000-8000-000000000002',
  supplier: '30400000-0000-4000-8000-000000000003',
  location: '30400000-0000-4000-8000-000000000004',
  item: '30400000-0000-4000-8000-000000000005',
  receipt: '30400000-0000-4000-8000-000000000006',
  supply: '30400000-0000-4000-8000-000000000010',
  actor: '30400000-0000-4000-8000-000000000007',
  facility: '30400000-0000-4000-8000-000000000008',
  current: null,
  capabilities: [],
  permitted: true,
  request: vi.fn(),
  mutate: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: {
      id: fixtures.actor, role: 'doctor', adminAccess: { capabilities: fixtures.capabilities },
      accessContext: { facility_id: fixtures.facility, features: ['inventory'], patient_visibility: fixtures.permitted ? ['demographics'] : [] },
    },
  }),
}))
vi.mock('@/contexts/ReadOnlyModeContext', () => ({
  useReadOnlyMode: () => ({
    networkConfirmed: true, canRead: true, isReadOnly: false, networkDecision: { classification: 'onsite' },
  }),
}))
vi.mock('@/shared/lib/authorizationScope', () => ({ requestAuthorizationScope: () => 'procurement-test-scope' }))
vi.mock('@/shared/hooks/useScopedNotifications', () => ({
  useScopedNotifications: () => () => ({ isCurrent: () => true }),
}))
vi.mock('@/lib/api/v2/networkAccessGuard', () => ({
  networkClockCurrent: () => true, currentNetworkPrincipal: () => null,
  currentNetworkAuthorityScope: () => 'procurement-test-authority',
}))
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }))
vi.mock('@/lib/api/v2/client', async () => {
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client')
  return {
    subscribeV2ClientScope: () => () => {},
    getV2ClientScopeKey: () => 'procurement-test-transport',
    v2Api: createGeneratedClient(request => fixtures.request(request)),
    v2ApiWithResponseValidation: validate => createGeneratedClient(async request => {
      const response = await fixtures.request(request)
      validate(response)
      return response
    }),
  }
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[`/inventory/procurement/${fixtures.id}`]}>
      <ProcurementPage />
    </MemoryRouter>
  </QueryClientProvider>)
}

describe('governed procurement workspace', () => {
  beforeEach(() => {
    fixtures.capabilities = ['inventory.view', 'patient.demographics.view', 'inventory.manage']
    fixtures.permitted = true
    fixtures.current = {
      requisition: { id: fixtures.id, status: 'receipt_review', version: 8 },
      order: { id: fixtures.order, supplier_id: fixtures.supplier, supplier_name: 'Synthetic Supplier', delivery_location_id: fixtures.location },
      receipt: { id: fixtures.receipt, version: 1, lots: [
        { item_id: fixtures.item, batch_number: 'ORIGINAL-LOT', quantity_received: 4, expires_on: null },
      ] },
      lines: [{ item_id: fixtures.item, item_name: 'Sample stock', unit: 'vial', quantity: 4 }],
      delivery_progress: [{ item_id: fixtures.item, posted_quantity: 0, remaining_quantity: 4 }],
    }
    fixtures.mutate.mockReset().mockImplementation(async body => {
      const version = fixtures.current.requisition.version + 1
      const completed = body.command.action === 'post_receipt'
      fixtures.current = {
        ...fixtures.current,
        requisition: { ...fixtures.current.requisition, version, status: completed ? 'completed' : 'receipt_review' },
        receipt: completed ? fixtures.current.receipt : {
          ...fixtures.current.receipt, version: fixtures.current.receipt.version + 1, lots: body.command.lots,
        },
      }
      return {
        data: {
          client_request_id: body.client_request_id,
          reviewed_command: body.command,
          result: fixtures.current,
          recorded_at: '2026-12-10T08:00:00Z',
        },
      }
    })
    fixtures.request.mockReset().mockImplementation(async ({ path, method, pathParams, body }) => {
      if (method === 'GET' && path === '/api/v2/inventory/procurement/{id}' && pathParams.id === fixtures.id) {
        return { data: fixtures.current }
      }
      if (method === 'GET' && path === '/api/v2/inventory/storage-locations/{id}' && pathParams.id === fixtures.location) {
        return { data: { name: 'Main Store' } }
      }
      if (method === 'POST' && path === '/api/v2/inventory/procurement-commands') {
        return fixtures.mutate(body)
      }
      throw new Error(`Unexpected generated request: ${method} ${path}`)
    })
  })

  it('allows a capability-only reader to inspect current procurement without management controls', async () => {
    fixtures.capabilities = ['inventory.view', 'patient.demographics.view']
    mount()
    expect(await screen.findByText('ORIGINAL-LOT')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Correct reviewed delivery' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Accept and post stock' })).toBeNull()
    expect(screen.getByRole('button', { name: 'View posted deliveries' })).toBeVisible()
    expect(fixtures.mutate).not.toHaveBeenCalled()
  })

  it('blocks procurement reads before dispatch without demographics visibility', () => {
    fixtures.permitted = false
    mount()
    expect(screen.getByText('Procurement unavailable')).toBeInTheDocument()
    expect(fixtures.request).not.toHaveBeenCalled()
  })

  it('records the exact corrected full lot before permitting explicit stock posting', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByRole('button', { name: 'Correct reviewed delivery' }))
    const batch = screen.getByRole('textbox', { name: 'Batch number' })
    expect(batch).toHaveValue('ORIGINAL-LOT')
    await user.clear(batch)
    await user.type(batch, 'REVIEWED-LOT')
    const quantity = screen.getByRole('spinbutton', { name: 'Quantity received' })
    await user.clear(quantity)
    await user.type(quantity, '5')
    expect(screen.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled()
    await user.clear(quantity)
    await user.type(quantity, '4')
    await user.click(screen.getByRole('button', { name: 'Confirm', exact: true }))

    await waitFor(() => expect(fixtures.mutate).toHaveBeenCalledTimes(1))
    expect(fixtures.mutate.mock.calls[0][0]).toEqual({
      client_request_id: expect.any(String),
      command: {
        action: 'correct_receipt', requisition_id: fixtures.id, expected_version: 8,
        lots: [{ item_id: fixtures.item, batch_number: 'REVIEWED-LOT', expires_on: null, quantity_received: 4 }],
      },
    })
    expect(await screen.findByText('REVIEWED-LOT')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Accept and post stock' }))
    await user.click(screen.getByRole('button', { name: 'Confirm', exact: true }))
    await waitFor(() => expect(fixtures.mutate).toHaveBeenCalledTimes(2))
    expect(fixtures.mutate.mock.calls[1][0].command).toEqual({
      action: 'post_receipt', requisition_id: fixtures.id, expected_version: 9,
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Accept and post stock' })).toBeNull())
    expect(screen.getAllByText('Stock posted').length).toBeGreaterThan(0)
  })

  it('starts a new delivery with only the selected outstanding lot', async () => {
    fixtures.current.requisition.status = 'order_sent'
    fixtures.current.delivery_progress = [
      { item_id: fixtures.item, posted_quantity: 3, remaining_quantity: 1 },
      { item_id: fixtures.supply, posted_quantity: 0, remaining_quantity: 2 },
    ]
    fixtures.current.lines.push({ item_id: fixtures.supply, item_name: 'Sample supply', unit: 'pack', quantity: 2 })

    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByRole('button', { name: 'Record delivery' }))
    expect(screen.queryByRole('textbox', { name: 'Batch number' })).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Sample stock' }))
    const batch = screen.getByRole('textbox', { name: 'Batch number' })
    expect(batch).toHaveValue('')
    await user.type(batch, 'BALANCE-LOT')
    const quantity = screen.getByRole('spinbutton', { name: 'Quantity received' })
    expect(quantity).toHaveAttribute('max', '1')
    await user.type(quantity, '1')
    await user.click(screen.getByRole('button', { name: 'Confirm', exact: true }))

    await waitFor(() => expect(fixtures.mutate).toHaveBeenCalledOnce())
    expect(fixtures.mutate.mock.calls[0][0].command).toEqual({
      action: 'record_receipt', requisition_id: fixtures.id, expected_version: 8,
      lots: [{ item_id: fixtures.item, batch_number: 'BALANCE-LOT', expires_on: null, quantity_received: 1 }],
    })
  })

})
