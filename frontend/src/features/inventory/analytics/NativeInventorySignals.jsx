import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageState } from '@/shared/components/page/PageState'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table'
import { canReadPostedDispensing, DASHBOARD_DAYS, useExpiryPage, useInventorySignalAccess } from './nativeReads'
import { PostedDispensingReport } from './PostedDispensingReport'
import { postedDispensingPeriod } from './postedDispensingPeriod'

const EXPIRY_PATH = '/inventory/analytics'
const LIST_LIMIT = 25
const DASHBOARD_LIMIT = 5
const DISPENSING_PATH = '/inventory/analytics?tab=consumption'
const legacyReports = new Set(['abc', 'suppliers', 'valuation'])
const numbers = new Intl.NumberFormat('en-GB')
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
function formatDate(value, formatter) {
  const date = new Date(value)
  return typeof value === 'string' && Number.isFinite(date.getTime()) ? formatter.format(date) : '—'
}

function RequestState({ query, subject }) {
  if (query.isError) return <PageState variant="error" fullHeight={false} title={`Could not load ${subject}`} action={() => query.refetch()} />
  return <PageState variant="loading" fullHeight={false} title={`Loading ${subject}`} />
}

export function NativeExpiryPreview({ scope }) {
  const query = useExpiryPage(scope, String(DASHBOARD_DAYS), DASHBOARD_LIMIT, null)
  const rows = query.data?.data ?? []
  return <Card>
    <CardHeader>
      <CardTitle>Stock expiring within 30 days</CardTitle>
    </CardHeader>
    <CardContent className="grid gap-3">
      {query.isError || query.isPending ? <RequestState query={query} subject="expiring batches" />
        : rows.length ? <ul className="grid gap-2">
          {rows.map(row => <li key={row.id} className="flex min-w-0 flex-wrap justify-between gap-2 border-b py-2 text-sm">
            <span className="min-w-0 break-words">{row.item_name} · {row.batch_number}</span>
            <time dateTime={row.expires_on}>{formatDate(row.expires_on, dateFormat)}</time>
          </li>)}
        </ul> : <p>No stocked batches expire in this window.</p>}
      <div><Button asChild variant="outline"><Link to={EXPIRY_PATH}>View expiry report</Link></Button></div>
    </CardContent>
  </Card>
}

function ExpiryReport({ scope }) {
  const [window, setWindow] = useState(String(DASHBOARD_DAYS))
  const [cursors, setCursors] = useState([null])
  const page = cursors.length
  const query = useExpiryPage(scope, window, LIST_LIMIT, cursors.at(-1))
  const rows = query.data?.data ?? []
  const next = query.data?.page?.has_next && query.data?.page.next_cursor
  return <>
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor="stock-expiry-window" className="text-sm font-medium">Expiry window</label>
      <select id="stock-expiry-window" className="min-h-10 rounded-md border bg-background px-2 text-foreground"
        value={window} onChange={event => { setWindow(event.target.value); setCursors([null]) }}>
        <option value="7">Within 7 days</option>
        <option value="30">Within 30 days</option>
        <option value="60">Within 60 days</option>
        <option value="90">Within 90 days</option>
        <option value="expired">Already expired</option>
      </select>
    </div>
    {query.isPending || query.isError ? <RequestState query={query} subject="stock expiry" /> : <>
      <Table aria-label="Stock expiry by batch">
        <TableHeader>
          <TableColumn isRowHeader>Item</TableColumn>
          <TableColumn>Batch</TableColumn>
          <TableColumn>Location</TableColumn>
          <TableColumn>Expires on</TableColumn>
          <TableColumn>On hand</TableColumn>
        </TableHeader>
        <TableBody items={rows} renderEmptyState={() => 'No stocked batches match this expiry window.'}>
          {row => <TableRow id={row.id}>
            <TableCell>{row.item_name}</TableCell>
            <TableCell>{row.batch_number}</TableCell>
            <TableCell>{row.location_name}</TableCell>
            <TableCell><time dateTime={row.expires_on}>{formatDate(row.expires_on, dateFormat)}</time></TableCell>
            <TableCell>{numbers.format(row.quantity_on_hand)}</TableCell>
          </TableRow>}
        </TableBody>
      </Table>
      {(page > 1 || next) && <nav aria-label="Expiry report pages" className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={page <= 1 || query.isFetching} onClick={() => setCursors(old => old.slice(0, -1))}>Previous</Button>
        <span>Page {page}</span>
        <Button type="button" variant="outline" disabled={!next || query.isFetching} onClick={() => setCursors(old => [...old, next])}>Next</Button>
      </nav>}
    </>}
  </>
}

function InventoryReport({ scope, tab, canReadDispensing, period, onPeriodChange }) {
  if (!scope || (tab === 'consumption' && !canReadDispensing)) {
    return <PageState variant="error" title="Inventory analytics unavailable" />
  }
  if (legacyReports.has(tab)) {
    return <PageState variant="empty" title="Report unavailable" action={<Button asChild variant="outline"><Link to={EXPIRY_PATH}>View stock expiry</Link></Button>} />
  }
  if (tab === 'consumption') {
    return <PostedDispensingReport scope={scope} period={period} onPeriodChange={onPeriodChange} />
  }
  return <ExpiryReport key={scope} scope={scope} />
}

export function NativeInventoryAnalytics() {
  const { user, scope } = useInventorySignalAccess()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab')
  const dispensing = tab === 'consumption'
  const unavailableReport = legacyReports.has(tab)
  const canReadDispensing = Boolean(scope && canReadPostedDispensing(user))
  const period = postedDispensingPeriod(params.get('period'))
  const setPeriod = next => {
    const search = new URLSearchParams(params)
    search.set('period', next)
    setParams(search)
  }

  return <PageShell>
    <PageHeader title="Inventory Analytics" />
    <div className="grid min-w-0 gap-4 p-4 sm:p-6">
      {canReadDispensing && !unavailableReport ? <nav aria-label="Inventory reports" className="flex flex-wrap gap-2">
        <Button asChild variant={dispensing ? 'outline' : 'secondary'}><Link to={EXPIRY_PATH} aria-current={dispensing ? undefined : 'page'}>Stock expiry</Link></Button>
        <Button asChild variant={dispensing ? 'secondary' : 'outline'}><Link to={DISPENSING_PATH} aria-current={dispensing ? 'page' : undefined}>Posted dispensing</Link></Button>
      </nav> : null}
      <InventoryReport scope={scope} tab={tab} canReadDispensing={canReadDispensing}
        period={period} onPeriodChange={setPeriod} />
    </div>
  </PageShell>
}
