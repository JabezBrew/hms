import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StandaloneOrderForm, StandaloneReceiptForm } from './StandaloneRecords'

const api = vi.hoisted(() => ({ create: vi.fn(), orders: vi.fn() }))
vi.mock('../hooks', () => ({
  useSuppliers: () => ({ data: { results: [{ id: 'supplier', is_active: true, name: 'Test Supplier' }] } }),
  usePurchaseOrders: api.orders,
  useCreateGRN: () => ({ mutateAsync: api.create }),
  useCreatePurchaseOrder: () => ({ mutateAsync: api.create }),
}))
vi.mock('@/shared/hooks/useScopedNotifications', () => ({
  useScopedNotifications: () => () => ({ isCurrent: () => true, success: vi.fn(), error: vi.fn() }),
}))

const sent = { id: 'po-test', status: 'sent', supplier_name: 'Test Supplier' }
describe('standalone procurement records', () => {
  beforeEach(() => {
    api.create.mockReset().mockResolvedValue({})
    api.orders.mockReset().mockReturnValue({ data: { results: [sent] } })
  })

  it('only requests and submits the supplier for a standalone draft', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StandaloneOrderForm /></MemoryRouter>)
    expect(screen.queryByPlaceholderText('Price')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create PO' })).toBeDisabled()
    screen.getByRole('combobox', { name: 'Supplier' }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('option', { name: 'Test Supplier' })).toBeVisible()
    await user.keyboard('{Enter}')
    await user.click(screen.getByRole('button', { name: 'Create PO' }))
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ supplier_name: sent.supplier_name })
  })

  it('requires the exact sent order even for a deep link', () => {
    api.orders.mockReturnValue({ data: { results: [sent, { ...sent, id: 'draft', status: 'draft' }] } })
    render(<MemoryRouter><StandaloneReceiptForm initialPOId="draft" /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Create GRN' })).toBeDisabled()
    expect(screen.getByText(/no matching sent purchase orders/i)).toBeVisible()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('does not offer a direct receipt and requires an explicit choice', () => {
    render(<MemoryRouter><StandaloneReceiptForm /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Create GRN' })).toBeDisabled()
    expect(screen.queryByText(/direct receipt/i)).not.toBeInTheDocument()
  })

  it('resolves a changed link against the current sent orders without retaining the prior selection', async () => {
    const user = userEvent.setup()
    const receipt = id => <MemoryRouter><StandaloneReceiptForm initialPOId={id} /></MemoryRouter>
    const view = render(receipt(sent.id))
    api.orders.mockReturnValue({ isFetching: true })
    view.rerender(receipt('po-other'))
    expect(screen.getByRole('button', { name: 'Create GRN' })).toBeDisabled()
    expect(screen.getByRole('combobox')).not.toHaveTextContent(sent.id)
    api.orders.mockReturnValue({ data: { results: [sent, { ...sent, id: 'po-other' }] } })
    view.rerender(receipt('po-other'))
    expect(screen.getByRole('combobox')).toHaveTextContent('po-other')
    await user.click(screen.getByRole('button', { name: 'Create GRN' }))
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ purchase_order_id: 'po-other' })
  })

  it('resolves and submits a linked sent order without collecting unused stock fields', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><StandaloneReceiptForm initialPOId={sent.id} /></MemoryRouter>)
    expect(api.orders).toHaveBeenCalledWith(expect.objectContaining({ status: 'sent', search: sent.id }))
    expect(screen.getByRole('combobox', { name: 'Sent purchase order' })).toHaveTextContent(sent.id)
    expect(screen.queryByPlaceholderText('Batch #')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Create GRN' }))
    expect(api.create).toHaveBeenCalledExactlyOnceWith({ purchase_order_id: sent.id })
  })
})
