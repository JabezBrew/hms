import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { useOnlineStatusWithReconnect } from '@/hooks/useOnlineStatus'
import { v2Api } from '@/lib/api/v2/client'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table'
import { PageState } from '@/shared/components/page/PageState'
import { procurementKeys } from './model'

const quantityLabel = new Intl.NumberFormat('en-GB')
const postingLabel = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

function RecordedPostingTime({ value }) {
  const time = Date.parse(value)
  return Number.isFinite(time)
    ? <time dateTime={value}>{postingLabel.format(time)}</time>
    : 'Not recorded'
}

function PostedDeliveryTable({ lots }) {
  const rows = lots.map(lot => ({ ...lot, id: `${lot.receipt_id}:${lot.item_id}` }))
  return <Table aria-label="Posted delivery lots">
    <TableHeader>
      <TableColumn isRowHeader>Item</TableColumn>
      <TableColumn>Receipt</TableColumn>
      <TableColumn>Batch</TableColumn>
      <TableColumn>Expiry</TableColumn>
      <TableColumn>Quantity received</TableColumn>
      <TableColumn>Recorded unit</TableColumn>
      <TableColumn>Posted (UTC)</TableColumn>
    </TableHeader>
    <TableBody items={rows} renderEmptyState={() => 'No deliveries have been posted.'}>
      {row => <TableRow id={row.id}>
        <TableCell>{row.item_name}</TableCell>
        <TableCell className="break-all font-mono">{row.receipt_id}</TableCell>
        <TableCell>{row.batch_number}</TableCell>
        <TableCell>{row.expires_on ?? '—'}</TableCell>
        <TableCell>{quantityLabel.format(row.quantity_received)}</TableCell>
        <TableCell className="whitespace-pre-wrap">{row.stock_unit ?? 'Not recorded'}</TableCell>
        <TableCell><RecordedPostingTime value={row.posting_recorded_at} /></TableCell>
      </TableRow>}
    </TableBody>
  </Table>
}

function PostedDeliveryPage({ id, scope, cursor, setCursor }) {
  const history = useQuery({
    queryKey: procurementKeys.postedDeliveries(scope, id, cursor),
    queryFn: async ({ signal }) => {
      const response = await v2Api.getInventoryProcurementPostedDeliveries({ id }, {
        query: { limit: 25, ...(cursor ? { cursor } : {}) },
        signal,
      })
      const page = response?.page
      if (!Array.isArray(response?.data) || typeof page?.has_next !== 'boolean'
        || (page.has_next && (typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor === cursor))) {
        throw new Error('Posted deliveries returned an invalid page.')
      }
      return response
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
  const waiting = history.isPending || history.fetchStatus !== 'idle'
  const waitingTitle = history.fetchStatus === 'paused'
    ? 'Waiting for a connection to load posted deliveries'
    : 'Loading posted deliveries'
  const current = !waiting && history.isSuccess ? history.data : null
  const next = current?.page.has_next ? current.page.next_cursor : null

  return <>
    {waiting
      ? <PageState variant="loading" fullHeight={false} title={waitingTitle} />
      : current
        ? <PostedDeliveryTable lots={current.data} />
        : <PageState variant="error" fullHeight={false} title="Posted deliveries unavailable" action={() => history.refetch()} />}
    {(cursor || next) && <nav aria-label="Posted delivery pages" className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={!cursor || waiting} onClick={() => setCursor(null)}>First page</Button>
      <Button type="button" variant="outline" disabled={!next || waiting} onClick={() => setCursor(next)}>Next page</Button>
    </nav>}
  </>
}

function PostedDeliveryPages({ id, scope }) {
  const [cursor, setCursor] = useState(null)
  const { isOnline } = useOnlineStatusWithReconnect()

  if (!isOnline) {
    return <p role="status" className="text-sm text-muted-foreground">
      Waiting for a connection to load posted deliveries
    </p>
  }

  return <PostedDeliveryPage id={id} scope={scope} cursor={cursor} setCursor={setCursor} />
}

export function PostedDeliveryHistory({ id, scope }) {
  const headingId = useId()
  const contentId = useId()
  const [open, setOpen] = useState(false)

  return <section aria-labelledby={headingId} className="grid min-w-0 gap-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id={headingId} className="font-heading text-lg font-semibold">Posted deliveries</h2>
      <Button type="button" variant="outline" aria-expanded={open} aria-controls={contentId}
        onClick={() => setOpen(value => !value)}>
        {open ? 'Hide posted deliveries' : 'View posted deliveries'}
      </Button>
    </div>
    <div id={contentId} hidden={!open} className={open ? 'grid min-w-0 gap-4' : undefined}>
      {open && <PostedDeliveryPages id={id} scope={scope} />}
    </div>
  </section>
}
