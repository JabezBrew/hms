import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { useAuthScope } from '@/features/auth/useAuthScope'
import { useAuth } from '@/lib/auth'
import { v2Request } from '@/lib/api/v2/client'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageState } from '@/shared/components/page/PageState'
import { usePageMeta } from '@/shared/hooks/usePageMeta'
import { createKeyFactory } from '@/shared/lib/queryKeys'

const keys = createKeyFactory('admission-billing')
const path = '/api/v2/billing/discharge-balances'
const isId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const isAmount = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)

function inCurrency(currency, minor) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits
  if (!digits) return `${currency} ${minor}`
  const value = minor.padStart(digits + 1, '0')
  return `${currency} ${value.slice(0, -digits)}.${value.slice(-digits)}`
}

async function readQueue(cursor, signal) {
  const response = await v2Request({ path, query: { limit: 25, cursor }, signal })
  if (!Array.isArray(response?.data) || response.data.some(row => !isId(row?.discharge_case_id)
    || !isId(row.admission_case_id) || typeof row.patient_display_name !== 'string')) throw new Error('Invalid billing queue')
  return response
}

async function readBalance(id, signal) {
  const { data } = await v2Request({ path: `${path}/{id}`, pathParams: { id }, signal })
  if (data?.discharge_case_id !== id || !isId(data.admission_case_id) || !Array.isArray(data.currencies)
    || data.currencies.some(row => typeof row?.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency) || !isAmount(row.patient_due_minor)
      || !isAmount(row.insurer_due_minor) || !isAmount(row.draft_claim_minor)
      || !Number.isSafeInteger(row.review_required_count) || row.review_required_count < 0)) {
    throw new Error('Invalid admission balance')
  }
  return data
}

function Balances({ balance }) {
  if (balance.currencies.length === 0) return <p className="text-muted-foreground">No active invoices are linked to this admission.</p>
  const needsReview = balance.currencies.some(row => row.review_required_count > 0)
  const patientDue = balance.currencies.some(row => row.patient_due_minor !== '0')
  return <>
    <p role="status" className="font-medium">{needsReview ? 'Finance review required' : patientDue ? 'Patient balance due' : 'Patient balance settled'}</p>
    <Table aria-label="Discharge balances by currency" selectionMode="none">
      <TableHeader><TableColumn isRowHeader>Currency</TableColumn><TableColumn>Known patient balance</TableColumn>
        <TableColumn>Known insurer receivable</TableColumn><TableColumn>Draft insurer claims</TableColumn><TableColumn>Invoices needing review</TableColumn></TableHeader>
      <TableBody items={balance.currencies}>{row => <TableRow id={row.currency} textValue={row.currency}>
        <TableCell>{row.currency}</TableCell><TableCell>{inCurrency(row.currency, row.patient_due_minor)}</TableCell>
        <TableCell>{inCurrency(row.currency, row.insurer_due_minor)}</TableCell><TableCell>{inCurrency(row.currency, row.draft_claim_minor)}</TableCell>
        <TableCell>{row.review_required_count}</TableCell>
      </TableRow>}</TableBody>
    </Table>
  </>
}

export function AdmissionBillingWorkspace() {
  const { user, sessionReady } = useAuth()
  const scope = useAuthScope(user)
  const network = useReadOnlyMode({ optional: true })
  const enabled = Boolean(user?.id && sessionReady && scope && network?.networkConfirmed && network?.canRead)
  const [params] = useSearchParams()
  const requestedId = params.get('case')
  const selected = isId(requestedId) ? requestedId : null
  const pageMeta = usePageMeta({ title: 'Billing Discharges | Hospital Management System',
    breadcrumbs: [{ label: 'Billing', path: '/billing' }, { label: 'Discharges', path: '/billing/discharges' }] })
  const queue = useInfiniteQuery({
    queryKey: keys.list({ scope }), enabled, initialPageParam: undefined,
    queryFn: ({ signal, pageParam }) => readQueue(pageParam, signal),
    getNextPageParam: page => page.page?.has_next ? page.page.next_cursor || undefined : undefined,
  })
  const balance = useQuery({
    queryKey: [...keys.detail(selected), scope], enabled: enabled && selected !== null,
    queryFn: ({ signal }) => readBalance(selected, signal),
  })
  const rows = enabled && !queue.isError ? queue.data?.pages.flatMap(page => page.data) ?? [] : []

  if (!enabled) return <PageShell>{pageMeta}<PageState variant="error" title="Discharge billing access unavailable" /></PageShell>

  return <PageShell>
    {pageMeta}<PageHeader title="Billing Discharges" />
    <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]">
      <nav aria-label="Discharge billing cases" className="space-y-3">
        {queue.isPending && <PageState variant="loading" fullHeight={false} />}
        {queue.isError && <PageState variant="error" fullHeight={false} title="Unable to load discharge cases" action={<Button onClick={() => queue.refetch()}>Retry</Button>} />}
        {enabled && queue.isSuccess && rows.length === 0 && <p className="text-muted-foreground">No discharge cases to review.</p>}
        {rows.length > 0 && <ul className="divide-y rounded-lg border">{rows.map(row => <li key={row.discharge_case_id}>
          <Link className="block px-3 py-2 hover:bg-muted focus-visible:outline-2 aria-[current=page]:bg-muted"
            aria-current={selected === row.discharge_case_id ? 'page' : undefined} to={`?case=${row.discharge_case_id}`}>
            {row.patient_display_name}
          </Link>
        </li>)}</ul>}
        {queue.hasNextPage && <Button variant="outline" disabled={queue.isFetchingNextPage} onClick={() => queue.fetchNextPage()}>Load more cases</Button>}
      </nav>
      <section aria-labelledby="admission-balances" className="min-w-0 space-y-3">
        <h2 id="admission-balances" className="font-medium">Admission balances</h2>
        {!selected && <p className="text-muted-foreground">Select a discharge case.</p>}
        {selected && balance.isPending && <PageState variant="loading" fullHeight={false} />}
        {selected && balance.isError && <PageState variant="error" fullHeight={false} title="Unable to load the selected balance" action={<Button onClick={() => balance.refetch()}>Retry</Button>} />}
        {enabled && balance.isSuccess && <Balances balance={balance.data} />}
      </section>
    </div>
  </PageShell>
}
