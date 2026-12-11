import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PostedDeliveryHistory } from './PostedDeliveryHistory'
import { procurementKeys } from './model'

const fixture = vi.hoisted(() => ({
  get: vi.fn(),
  id: '30400000-0000-4000-8000-000000000001',
  firstReceipt: '30400000-0000-4000-8000-000000000002',
  olderReceipt: '30400000-0000-4000-8000-000000000003',
  firstItem: '30400000-0000-4000-8000-000000000004',
  secondItem: '30400000-0000-4000-8000-000000000005',
  scope: 'synthetic-inventory-scope',
}))

vi.mock('@/lib/api/v2/client', () => ({
  v2Api: { getInventoryProcurementPostedDeliveries: fixture.get },
}))

const postedAt = '2026-12-10T12:10:00Z'
const newer = {
  receipt_id: fixture.firstReceipt,
  receipt_version: 2,
  posted_version: 11,
  item_id: fixture.firstItem,
  item_name: 'Recorded rinsing supply',
  batch_number: 'NEWER-LOT',
  expires_on: '2027-01-12',
  quantity_received: 3,
  stock_unit: 'pack of 6',
  posting_recorded_at: postedAt,
}
const sameReceipt = {
  ...newer,
  item_id: fixture.secondItem,
  item_name: 'Recorded cleaning supply',
  batch_number: 'SECOND-LOT',
  stock_unit: 'bottle',
}
const older = {
  ...newer,
  receipt_id: fixture.olderReceipt,
  receipt_version: 1,
  posted_version: 8,
  batch_number: 'LEGACY-LOT',
  expires_on: null,
  stock_unit: null,
  posting_recorded_at: null,
}
const page = (data, cursor = null) => ({ data, page: { limit: 25, has_next: Boolean(cursor), next_cursor: cursor } })

function mount() {
  const queryClient = new QueryClient()
  const rendered = render(<QueryClientProvider client={queryClient}>
    <PostedDeliveryHistory id={fixture.id} scope={fixture.scope} />
  </QueryClientProvider>)
  return { ...rendered, queryClient, user: userEvent.setup() }
}

async function openHistory(user) {
  await user.click(screen.getByRole('button', { name: 'View posted deliveries' }))
}

describe('posted delivery history', () => {
  beforeEach(() => {
    fixture.get.mockReset()
  })

  it('requests scoped cursor pages and preserves recorded units and missing legacy evidence', async () => {
    fixture.get.mockResolvedValueOnce(page([newer], 'synthetic-after-first'))
    fixture.get.mockResolvedValueOnce(page([sameReceipt, older]))
    const { user, queryClient } = mount()
    expect(fixture.get).not.toHaveBeenCalled()

    await openHistory(user)
    const newerLot = await screen.findByText('NEWER-LOT')
    const newerRow = within(newerLot.closest('tr'))
    expect(newerRow.getByText('pack of 6')).toBeVisible()
    expect(newerRow.getByText('2027-01-12')).toBeVisible()
    expect(newerLot.closest('tr').querySelector('time')).toHaveAttribute('dateTime', postedAt)
    expect(fixture.get).toHaveBeenNthCalledWith(1, { id: fixture.id }, {
      query: { limit: 25 }, signal: expect.any(AbortSignal),
    })

    await user.click(screen.getByRole('button', { name: 'Next page' }))
    const olderLot = await screen.findByText('LEGACY-LOT')
    const olderRow = within(olderLot.closest('tr'))
    expect(olderRow.getAllByText('Not recorded')).toHaveLength(2)
    expect(olderRow.queryByText('pack of 6')).toBeNull()
    expect(screen.getByText('SECOND-LOT')).toBeVisible()
    expect(screen.queryByText('NEWER-LOT')).toBeNull()
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
    expect(fixture.get).toHaveBeenNthCalledWith(2, { id: fixture.id }, {
      query: { limit: 25, cursor: 'synthetic-after-first' }, signal: expect.any(AbortSignal),
    })
    expect(queryClient.getQueryData(procurementKeys.postedDeliveries(
      fixture.scope, fixture.id, 'synthetic-after-first',
    ))).toEqual(page([sameReceipt, older]))
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map(query => query.queryKey)))
      .not.toContain('synthetic-after-first')
  })

  it('conceals rows immediately offline and reloads them on reconnect', async () => {
    fixture.get.mockResolvedValueOnce(page([newer], 'synthetic-after-first'))
      .mockResolvedValueOnce(page([{ ...sameReceipt, batch_number: 'REFRESHED-LOT' }]))
    const { user, unmount } = mount()
    try {
      await openHistory(user)
      expect(await screen.findByText('NEWER-LOT')).toBeVisible()
      expect(screen.getByRole('button', { name: 'Next page' })).toBeEnabled()

      await act(async () => {
        window.dispatchEvent(new Event('offline'))
      })
      expect(fixture.get).toHaveBeenCalledTimes(1)
      expect(screen.queryByText('NEWER-LOT')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent('Waiting for a connection to load posted deliveries')

      await act(async () => { window.dispatchEvent(new Event('online')) })
      expect(await screen.findByText('REFRESHED-LOT')).toBeVisible()
      expect(screen.queryByText('NEWER-LOT')).toBeNull()
    } finally {
      unmount()
      window.dispatchEvent(new Event('online'))
    }
  })

  it('conceals earlier rows while rechecking and distinguishes a denial from an empty history', async () => {
    const currentCheck = Promise.withResolvers()
    fixture.get.mockResolvedValueOnce(page([newer])).mockReturnValueOnce(currentCheck.promise).mockResolvedValueOnce(page([]))
    const { user, queryClient } = mount()
    await openHistory(user)
    await screen.findByText('NEWER-LOT')

    await act(async () => { void queryClient.invalidateQueries({ queryKey: procurementKeys.all(fixture.scope) }) })
    await waitFor(() => expect(fixture.get).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('status')).toHaveTextContent('Loading posted deliveries')
    expect(screen.queryByText('NEWER-LOT')).toBeNull()

    await act(async () => {
      currentCheck.reject(Object.assign(new Error('Synthetic denial'), { status: 403 }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Posted deliveries unavailable')
    expect(screen.queryByText('No deliveries have been posted.')).toBeNull()
    expect(screen.queryByText('NEWER-LOT')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No deliveries have been posted.')).toBeVisible()
  })
})
