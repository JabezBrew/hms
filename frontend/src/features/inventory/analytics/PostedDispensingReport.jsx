import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { PageState } from '@/shared/components/page/PageState'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table'
import { usePostedDispensingPage } from './nativeReads'
import { postedDispensingPeriods, postedDispensingWindow } from './postedDispensingPeriod'

const numbers = new Intl.NumberFormat('en-GB')
const postedTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

export function PostedDispensingReport({ scope, period, onPeriodChange }) {
  return <section aria-label="Posted dispensing report" className="grid min-w-0 grid-cols-1 gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor="posted-dispensing-period" className="text-sm font-medium">Reporting period</label>
      <select id="posted-dispensing-period" className="min-h-9 max-w-full rounded-md border bg-background px-2 text-sm text-foreground"
        value={period} onChange={event => onPeriodChange(event.target.value)}>
        {Array.from(postedDispensingPeriods, ([value, { label }]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <p className="text-sm text-muted-foreground">Multi-lot issues appear as separate postings.</p>
    </div>
    <PostedDispensingResults key={`${scope}:${period}`} scope={scope} period={period} />
  </section>
}

function PostedDispensingResults({ scope, period }) {
  const [through] = useState(Date.now)
  const [cursors, setCursors] = useState([null])
  const page = cursors.length
  const query = usePostedDispensingPage(scope, postedDispensingWindow(period, through), cursors.at(-1))
  const rows = query.data?.data ?? []
  const next = query.data?.page?.has_next && query.data?.page.next_cursor

  return <>
    {query.isError ? <PageState variant="error" fullHeight={false} title="Could not load posted dispensing" action={() => query.refetch()} />
      : query.isPending ? <PageState variant="loading" fullHeight={false} title="Loading posted dispensing" />
        : <Table stickyColumn={1} aria-label="Posted dispensing">
          <TableHeader>
            <TableColumn isRowHeader>Item</TableColumn>
            <TableColumn>Location</TableColumn>
            <TableColumn><span className="block text-right">Quantity issued</span></TableColumn>
            <TableColumn>Stock unit</TableColumn>
            <TableColumn>Posted (UTC)</TableColumn>
          </TableHeader>
          <TableBody items={rows} renderEmptyState={() => 'No dispensing was posted in this period.'}>
            {row => <TableRow id={row.id}>
              <TableCell><span className="block min-w-[min(9rem,35cqi)] font-semibold">{row.item_name}</span></TableCell>
              <TableCell>{row.location_name}</TableCell>
              <TableCell><span className="block text-right tabular-nums">{numbers.format(BigInt(row.quantity_issued))}</span></TableCell>
              <TableCell>{row.stock_unit?.trim() ? row.stock_unit : 'Unknown'}</TableCell>
              <TableCell><time className="tabular-nums" dateTime={row.posted_at}>{postedTime.format(new Date(row.posted_at))}</time></TableCell>
            </TableRow>}
          </TableBody>
        </Table>}
    {(page > 1 || next) && <nav aria-label="Posted dispensing pages" className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" disabled={page <= 1 || query.isFetching} onClick={() => setCursors(old => old.slice(0, -1))}>Previous</Button>
      <span aria-live="polite">Page {page}</span>
      <Button type="button" variant="outline" disabled={!next || query.isFetching} onClick={() => setCursors(old => [...old, next])}>Next</Button>
    </nav>}
  </>
}
