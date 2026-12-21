import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ProcurementPage from './ProcurementPage'
import { useRequisitionSelection } from './useRequisitionSelection'
import { purchaseRequestPath } from './purchaseRequestPath'
import RequisitionsPage from '../pages/RequisitionsPage'

vi.mock('@/components/inventory', () => ({ RequisitionForm: () => null }))
vi.mock('@/features/inventory/hooks', () => ({ useRequisitions: vi.fn() }))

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

const ordinaryItem = () => ({
  id: fixtures.item, name: 'Sample stock', code: 'STK1', sku: 'STK1', item_type: 'medication', controlled: false, unit: 'vial',
})

function Handoff({ rows }) {
  const remember = useRequisitionSelection()
  const navigate = useNavigate()
  return <button onClick={() => {
    remember(rows)
    navigate(purchaseRequestPath(rows.map(row => row.id)))
  }}>Request selected</button>
}

function mount(entry = `/inventory/procurement/${fixtures.id}`, rows = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/inventory/items" element={<Handoff rows={rows} />} />
        <Route path="/inventory/requisitions" element={<RequisitionsPage />} />
        <Route path="/inventory/procurement/*" element={<ProcurementPage />} />
      </Routes>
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
      fixtures.current = body.command.action === 'create' ? {
        requisition: { id: fixtures.id, status: 'requested', version: 1, requesting_location_id: body.command.requesting_location_id },
        lines: body.command.lines.map(line => ({
          item_id: line.item_id, item_name: line.item_id === fixtures.item ? 'Sample stock' : 'Sample supply',
          unit: line.expected_unit, quantity: line.quantity,
        })),
        receipt: null, order: null,
      } : {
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
      if (method === 'GET' && path === '/api/v2/inventory/procurement') return { data: [] }
      if (method === 'GET' && path === '/api/v2/inventory/storage-locations') {
        return { data: [{ id: fixtures.location, name: 'Main Store', code: 'STORE' }] }
      }
      if (method === 'GET' && path === '/api/v2/inventory/items') return { data: [ordinaryItem()] }
      if (method === 'GET' && path === '/api/v2/inventory/items/{id}') return { data: ordinaryItem() }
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

  it('requires an explicit choice on bookmarked stock-to-purchase links and carries only stock IDs', async () => {
    const user = userEvent.setup()
    mount(`/inventory/requisitions?action=create&items=${fixtures.item}&search=discard`)
    const purchase = screen.getByRole('link', { name: 'Start purchase requisition' })
    expect(purchase).toHaveAttribute('href', `/inventory/procurement?action=create&items=${fixtures.item}`)
    expect(screen.getByRole('link', { name: 'Review stock requests' })).toHaveAttribute('href', '/inventory/requisitions')
    expect(fixtures.request).not.toHaveBeenCalled()
    await user.click(purchase)
    expect(await screen.findByLabelText('Quantity for Sample stock')).toHaveValue(1)
  })

  it('never forwards invalid item selections from an old bookmark', () => {
    mount(`/inventory/requisitions?action=create&items=${fixtures.item},invalid`)
    expect(screen.getByRole('alert')).toHaveTextContent('Select the items again')
    expect(screen.queryByRole('link', { name: 'Start purchase requisition' })).toBeNull()
    expect(fixtures.request).not.toHaveBeenCalled()
  })

  it('keeps stock-to-purchase links read-only without management authority', () => {
    fixtures.capabilities = ['inventory.view', 'patient.demographics.view']
    mount('/inventory/requisitions?action=create')
    expect(screen.getByRole('alert')).toHaveTextContent('inventory management permission')
    expect(screen.queryByRole('link', { name: 'Start purchase requisition' })).toBeNull()
    expect(fixtures.request).not.toHaveBeenCalled()
  })

  it('routes purchase creation to the line-backed command and requires an explicit requesting location', async () => {
    const user = userEvent.setup()
    mount('/inventory/procurement?action=create')
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Item' }), fixtures.item)
    await user.type(screen.getByLabelText('Quantity (vial)'), '3')
    await user.click(screen.getByRole('button', { name: 'Add item' }))
    const submit = screen.getByRole('button', { name: 'Submit requisition' })
    expect(submit).toBeDisabled()
    expect(fixtures.mutate).not.toHaveBeenCalled()
    await user.selectOptions(screen.getByLabelText('Requesting location'), fixtures.location)
    await user.click(submit)
    await waitFor(() => expect(fixtures.mutate).toHaveBeenCalledOnce())
    expect(fixtures.mutate).toHaveBeenCalledWith({
      client_request_id: expect.any(String),
      command: {
        action: 'create', requesting_location_id: fixtures.location,
        lines: [{ item_id: fixtures.item, expected_unit: 'vial', quantity: 3 }],
      },
    })
    expect(await screen.findByText('3 vial')).toBeVisible()
  })

  it('preserves all reviewed item lines without fetching each detail or accepting invalid quantities', async () => {
    const user = userEvent.setup()
    const supply = { ...ordinaryItem(), id: fixtures.supply, name: 'Sample supply', sku: 'SUP2', unit: 'pack', item_type: 'supply' }
    mount('/inventory/items', [ordinaryItem(), supply])
    await user.click(screen.getByRole('button', { name: 'Request selected' }))
    const quantity = await screen.findByLabelText('Quantity for Sample stock')
    expect(quantity).toHaveValue(1)
    expect(screen.getByLabelText('Quantity for Sample supply')).toHaveValue(1)
    await user.selectOptions(screen.getByLabelText('Requesting location'), fixtures.location)
    await user.clear(quantity)
    const submit = screen.getByRole('button', { name: 'Submit requisition' })
    expect(submit).toBeDisabled()
    await user.type(quantity, '2')
    await user.click(submit)
    await waitFor(() => expect(fixtures.mutate).toHaveBeenCalledOnce())
    expect(fixtures.mutate.mock.calls[0][0].command.lines).toEqual([
      { item_id: fixtures.item, expected_unit: 'vial', quantity: 2 },
      { item_id: fixtures.supply, expected_unit: 'pack', quantity: 1 },
    ])
    expect(fixtures.request.mock.calls.some(([request]) => request.path === '/api/v2/inventory/items/{id}')).toBe(false)
  })

  it('resolves a single item shortcut using the current authorized catalog', async () => {
    mount(`/inventory/procurement?action=create&items=${fixtures.item}`)
    expect(await screen.findByLabelText('Quantity for Sample stock')).toHaveValue(1)
    expect(fixtures.mutate).not.toHaveBeenCalled()
  })

  it('keeps a rejected request editable and describes how to resolve a changed reference', async () => {
    const user = userEvent.setup()
    fixtures.mutate.mockRejectedValueOnce({
      data: { error: { code: 'procurement_reference_unavailable', message: 'Internal detail' } },
    })
    mount(`/inventory/procurement?action=create&items=${fixtures.item}`)
    await user.selectOptions(await screen.findByLabelText('Requesting location'), fixtures.location)
    await user.click(screen.getByRole('button', { name: 'Submit requisition' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Reselect any item whose unit changed')
    expect(screen.getByLabelText('Quantity for Sample stock')).toHaveValue(1)
    expect(fixtures.mutate).toHaveBeenCalledOnce()
  })

  it('blocks direct creation links without inventory management authority', async () => {
    fixtures.capabilities = ['inventory.view', 'patient.demographics.view']
    mount(`/inventory/procurement?action=create&items=${fixtures.item}`)
    expect(await screen.findByRole('alert')).toHaveTextContent('inventory management permission')
    expect(screen.queryByRole('button', { name: 'Submit requisition' })).toBeNull()
    expect(fixtures.mutate).not.toHaveBeenCalled()
  })

  it('does not silently submit a subset of a mixed selection with a controlled item', async () => {
    const user = userEvent.setup()
    mount('/inventory/items', [ordinaryItem(), { ...ordinaryItem(), id: fixtures.supply, controlled: true }])
    await user.click(screen.getByRole('button', { name: 'Request selected' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('non-controlled')
    expect(screen.queryByRole('button', { name: 'Submit requisition' })).toBeNull()
    expect(fixtures.mutate).not.toHaveBeenCalled()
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
