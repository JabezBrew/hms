import { useLayoutEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { Textarea } from '@/components/ui/textarea'
import { canAccessPath } from '@/shared/lib/workspaceAccess'
import { userHasCapability } from '@/shared/lib/access'
import { scopedClient } from '../api/scopedClient'
import { Button } from '@/components/ui/button'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { useAuthScope } from '@/features/auth/useAuthScope'
import { useAuth } from '@/lib/auth'
import { v2Api } from '@/lib/api/v2/client'
import { billingKeys } from '@/features/billing/hooks'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageState } from '@/shared/components/page/PageState'
import { usePageMeta } from '@/shared/hooks/usePageMeta'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'

const taskDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
const fresh = { staleTime: 0, gcTime: 0, refetchOnWindowFocus: true }
const isId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const isAmount = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)

function inCurrency(currency, minor) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits
  if (!digits) return `${currency} ${minor}`
  const value = minor.padStart(digits + 1, '0')
  return `${currency} ${value.slice(0, -digits)}.${value.slice(-digits)}`
}

async function readQueue(cursor, signal) {
  const response = await v2Api.getAdmissionBillingQueue({ query: { limit: 25, cursor }, signal })
  if (!Array.isArray(response?.data) || response.data.length > 25 || response.data.some(row => !isId(row?.discharge_case_id)
    || !isId(row.admission_case_id) || typeof row.patient_display_name !== 'string')) throw new Error('Invalid billing queue')
  return response
}

async function readBalance(id, signal) {
  const { data } = await v2Api.getAdmissionBillingBalance({ id }, { signal })
  if (data?.discharge_case_id !== id || !isId(data.admission_case_id) || !Array.isArray(data.currencies)
    || (data.exception_approved !== undefined && typeof data.exception_approved !== 'boolean')
    || (data.billing_revision != null && !/^[0-9a-f]{64}$/.test(data.billing_revision))
    || new Set(data.currencies.map(row => row?.currency)).size !== data.currencies.length
    || data.currencies.some(row => typeof row?.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency) || !isAmount(row.patient_due_minor)
      || (row.patient_invoice_id != null && !isId(row.patient_invoice_id))
      || !isAmount(row.insurer_due_minor) || !isAmount(row.draft_claim_minor)
      || !Number.isSafeInteger(row.review_required_count) || row.review_required_count < 0)) {
    throw new Error('Invalid admission balance')
  }
  return data
}

function ExceptionReview({ balance, taskKey, network }) {
  const query = useQueryClient()
  const [stage, setStage] = useState('closed')
  const [reason, setReason] = useState('')
  const pending = useRef(null)
  useLayoutEffect(() => () => pending.current?.abort(), [])
  const busy = stage === 'saving'

  async function approve(event) {
    event.preventDefault()
    if (pending.current || !reason.trim() || !network.canWrite()) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setStage('saving')
    try {
      const client = await scopedClient(() => signal.throwIfAborted(), ({ data }) => {
        if (data?.id !== balance.discharge_case_id || data.admission_case_id !== balance.admission_case_id
          || !data.blockers?.some(row => row.blocker_type === 'billing_clearance' && row.status === 'overridden')) {
          throw new Error('Unable to confirm the finance exception')
        }
      })
      await client.postDischargeBlockerOverride({ id: balance.discharge_case_id }, {
        blocker_type: 'billing_clearance', reason: reason.trim(), expected_billing_revision: balance.billing_revision,
      }, { signal })
    } catch (error) {
      if (!signal.aborted) setStage(error.status === 403 ? 'denied' : 'check')
    } finally {
      await query.invalidateQueries({ queryKey: taskKey })
      if (!signal.aborted) setStage(current => current === 'saving' ? 'check' : current)
      pending.current = null
    }
  }

  if (stage === 'closed') return <Button variant="outline" onClick={() => setStage('review')}>Review exception</Button>
  if (stage === 'check') return <p role="alert">Approval could not be confirmed. Check the current task before trying again.</p>
  return <form onSubmit={approve} className="space-y-3 rounded-lg border bg-card p-4">
    <p className="text-sm">This closes the finance task. It leaves the amount owed on the invoice.</p>
    <label className="block text-sm font-medium" htmlFor="finance-reason">Reason for exception</label>
    <Textarea id="finance-reason" required maxLength={500} disabled={busy} value={reason} onChange={event => setReason(event.target.value)} />
    {stage === 'denied' && <p role="alert">Verify your sign-in and billing permissions before approving.</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy || !reason.trim()}>{busy ? 'Saving…' : 'Approve exception'}</Button>
      <Button type="button" variant="outline" disabled={busy} onClick={() => { setReason(''); setStage('closed') }}>Cancel</Button>
    </div>
  </form>
}

function Balances({ balance, canApprove, network, taskKey }) {
  if (balance.currencies.length === 0) return <p className="text-muted-foreground">No active invoices are linked to this admission.</p>
  const needsReview = balance.currencies.some(row => row.review_required_count > 0)
  const patientDue = balance.currencies.some(row => row.patient_due_minor !== '0')
  return <>
    <p role="status" className="font-medium">{balance.exception_approved ? 'Finance exception approved' : needsReview ? 'Finance review required' : patientDue ? 'Patient balance due' : 'Patient balance settled'}</p>
    {balance.currencies.map(row => <div key={row.currency} className="divide-y rounded-lg border bg-card px-4 text-sm">
      <dl className="divide-y">
        <div className="flex flex-wrap items-baseline justify-between gap-2 py-3">
          <dt>{row.review_required_count ? 'Known patient balance' : 'Patient share'}</dt>
          <dd className="break-all text-xl font-semibold tabular-nums">{inCurrency(row.currency, row.patient_due_minor)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2 py-3">
          <dt>Insurer owes</dt><dd className="break-all tabular-nums">{inCurrency(row.currency, row.insurer_due_minor)}</dd>
        </div>
        {row.draft_claim_minor !== '0' && <div className="flex flex-wrap justify-between gap-2 py-3">
          <dt>Draft claims</dt><dd className="break-all tabular-nums">{inCurrency(row.currency, row.draft_claim_minor)}</dd>
        </div>}
        {row.review_required_count > 0 && <div className="flex flex-wrap justify-between gap-2 py-3">
          <dt>Invoices to review</dt><dd>{row.review_required_count}</dd>
        </div>}
      </dl>
      {!balance.exception_approved && row.patient_invoice_id && row.currency === 'GHS' && row.patient_due_minor !== '0'
        && row.review_required_count === 0 && <div className="py-3">
          <Button asChild><Link to={`/billing/invoices/${row.patient_invoice_id}`}>Open invoice</Link></Button>
        </div>}
    </div>)}
    {canApprove && balance.exception_approved === false && (patientDue || needsReview)
      && balance.billing_revision && (
        <ExceptionReview key={balance.billing_revision} balance={balance} network={network} taskKey={taskKey} />
      )}
  </>
}

export function AdmissionBillingWorkspace() {
  const { user, sessionReady } = useAuth()
  const scope = useAuthScope(user)
  const network = useReadOnlyMode({ optional: true })
  const enabled = Boolean(user?.id && sessionReady && scope && network?.networkConfirmed && network?.canRead
    && canAccessPath(user, '/billing/discharges'))
  const [params] = useSearchParams()
  const requestedId = params.get('case')
  const selected = isId(requestedId) ? requestedId : null
  const pageMeta = usePageMeta({ title: 'Discharge billing | Hospital Management System',
    breadcrumbs: [{ label: 'Billing', path: '/billing' }, { label: 'Discharges', path: '/billing/discharges' }] })
  const taskKey = [...billingKeys.invoices(), 'discharges', scope]
  const queue = useInfiniteQuery({
    ...fresh, queryKey: taskKey, enabled, initialPageParam: undefined,
    queryFn: ({ signal, pageParam }) => readQueue(pageParam, signal),
    getNextPageParam: page => page.page?.has_next ? page.page.next_cursor || undefined : undefined,
  })
  const balance = useQuery({
    ...fresh, queryKey: [...taskKey, hashQueryValue(selected)], enabled: enabled && selected !== null,
    queryFn: ({ signal }) => readBalance(selected, signal),
  })
  const rows = enabled && !queue.isError ? queue.data?.pages.flatMap(page => page.data) ?? [] : []

  const selectedCase = rows.find(row => row.discharge_case_id === selected)
  const canApprove = Boolean(selectedCase && network?.canWrite?.()
    && ['billing.manage', 'admission.manage', 'patient.demographics.view'].every(permission => userHasCapability(user, permission)))
  const mismatch = selectedCase && balance.isSuccess && selectedCase.admission_case_id !== balance.data.admission_case_id

  if (!enabled) return <PageShell>{pageMeta}<PageState variant="error" title="Discharge billing access unavailable" /></PageShell>

  return <PageShell>
    {pageMeta}<PageHeader title="Discharge billing" />
    <div className="@container p-3 sm:p-4">
      <div className="grid items-start gap-4 @2xl:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)]">
        <nav aria-label="Discharge billing cases" className="min-w-0 space-y-3">
          <h2 className="font-semibold">Open finance tasks</h2>
          {queue.isPending && <PageState variant="loading" fullHeight={false} />}
          {queue.isError && <PageState variant="error" fullHeight={false} title="Unable to load discharge cases" action={<Button onClick={() => queue.refetch()}>Retry</Button>} />}
          {queue.isSuccess && rows.length === 0 && <p className="text-sm text-muted-foreground">No open finance tasks.</p>}
          {rows.length > 0 && <ul className="max-h-36 divide-y overflow-y-auto rounded-xl border bg-card @2xl:max-h-[60vh]">{rows.map(row => <li key={row.discharge_case_id}>
            <Link className="block [overflow-wrap:anywhere] border-l-4 border-transparent px-3 py-2 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 aria-[current=page]:border-primary aria-[current=page]:bg-accent"
              aria-current={selected === row.discharge_case_id ? 'page' : undefined} to={`?case=${row.discharge_case_id}`}>
              {row.patient_display_name}
              {Number.isFinite(Date.parse(row.requested_at)) && <time className="block text-sm text-muted-foreground" dateTime={row.requested_at}>{taskDate.format(new Date(row.requested_at))}</time>}
            </Link>
          </li>)}</ul>}
          {queue.hasNextPage && <Button variant="outline" disabled={queue.isFetchingNextPage} onClick={() => queue.fetchNextPage()}>Load more cases</Button>}
        </nav>
        {(selected || rows.length > 0) && <section aria-labelledby="admission-balances" className="min-w-0 max-w-xl space-y-3">
          <h2 id="admission-balances" className="text-lg font-semibold [overflow-wrap:anywhere]">{selectedCase?.patient_display_name || 'Admission balances'}</h2>
          {selectedCase && Number.isFinite(Date.parse(selectedCase.requested_at)) && (
            <p className="text-sm text-muted-foreground">Requested <time dateTime={selectedCase.requested_at}>{taskDate.format(new Date(selectedCase.requested_at))}</time></p>
          )}
          {!selected && rows.length > 0 && <p className="text-sm text-muted-foreground">Select a discharge case.</p>}
          {selected && (balance.isPending || queue.isPending) && <PageState variant="loading" fullHeight={false} />}
          {selected && !queue.isPending && (balance.isError || mismatch) && <PageState variant="error" fullHeight={false} title="Unable to load the selected balance" action={<Button onClick={() => { void queue.refetch(); void balance.refetch() }}>Retry</Button>} />}
          {queue.isSuccess && balance.isSuccess && !mismatch && <Balances key={scope} balance={balance.data} canApprove={canApprove} network={network} taskKey={taskKey} />}
        </section>}
      </div>
    </div>
  </PageShell>
}
