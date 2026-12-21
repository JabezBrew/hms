import { useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/lib/auth'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { Button } from '@/components/ui/button'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageState } from '@/shared/components/page/PageState'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table'
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client'
import { currentNetworkPrincipal, networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import {
  acknowledgeWriteReview, assertWriteRecoveryReadCurrent, getNonAuditWriteUncertaintySnapshot,
  inventoryProcurementCommandRecoveryCandidate, markWriteResponseUncertain, subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty'
import { procurementIntent, readProcurementReceipt } from '@/lib/api/v2/inventoryProcurementWriteScopes'
import { validId } from '../catalog/model'
import { canManageProcurement, canReadProcurement } from './access'
import { PostedDeliveryHistory } from './PostedDeliveryHistory'
import { ProcurementActionForm, RequisitionForm } from './ProcurementForms'
import { actionLabels, procurementKeys, stages } from './model'

const PATH = '/inventory/procurement'
const requisitionHref = id => `${PATH}/${id}`
const dateLabel = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

function createRequestError(code) {
  switch (code) {
    case 'procurement_reference_unavailable':
      return 'Check that the requesting location and items are active. Reselect any item whose unit changed.'
    case 'procurement_invalid':
      return 'Choose a requesting location and enter a positive whole quantity for each item.'
    case 'procurement_busy':
      return 'A selected item or location is being updated. Review the details again before submitting.'
    case 'procurement_authority_required':
      return 'Check your current inventory permissions and network access before submitting.'
    default:
      return 'Could not confirm the requisition. Check the original receipt before submitting again.'
  }
}

function RequisitionsTable({ rows }) {
  return <Table aria-label="Purchase requisitions" stickyColumn={1}>
    <TableHeader>
      <TableColumn isRowHeader>Requisition</TableColumn>
      <TableColumn>Status</TableColumn>
      <TableColumn>Created</TableColumn>
    </TableHeader>
    <TableBody items={rows} renderEmptyState={() => 'No purchase requisitions'}>
      {row => <TableRow id={row.id}>
        <TableCell>
          <Link className="font-mono text-primary underline underline-offset-2" to={requisitionHref(row.id)} title={row.id} aria-label={`Requisition ${row.id}`}>
            <span className="@[44rem]:hidden">{row.id.slice(0, 8)}…{row.id.slice(-4)}</span>
            <span className="hidden @[44rem]:inline">{row.id}</span>
          </Link>
        </TableCell>
        <TableCell>{stages[row.status]?.[0] ?? 'Unavailable'}</TableCell>
        <TableCell><time dateTime={row.created_at}>{dateLabel.format(new Date(row.created_at))}</time></TableCell>
      </TableRow>}
    </TableBody>
  </Table>
}

function OrderLines({ record }) {
  const lots = new Map(record.receipt?.lots.map(lot => [lot.item_id, lot]))
  const progress = new Map(record.delivery_progress?.map(line => [line.item_id, line]))
  const deliveryLabel = record.requisition.status === 'receipt_review' ? 'Under review' : 'Latest delivery'
  return <Table aria-label="Reviewed purchase lines" size="sm" stickyColumn={1}>
    <TableHeader>
      <TableColumn isRowHeader>Item</TableColumn>
      <TableColumn>Ordered</TableColumn>
      <TableColumn>Posted</TableColumn>
      <TableColumn>Remaining</TableColumn>
      <TableColumn>{deliveryLabel}</TableColumn>
      <TableColumn>Batch</TableColumn>
      <TableColumn>Expiry</TableColumn>
    </TableHeader>
    <TableBody items={record.lines.map(line => ({ ...line, id: line.item_id }))} dependencies={[record.receipt, record.delivery_progress]}>
      {line => <TableRow id={line.id}>
        <TableCell><span className="block min-w-24 [overflow-wrap:anywhere]">{line.item_name}</span></TableCell>
        <TableCell><span className="whitespace-nowrap">{line.quantity} {line.unit}</span></TableCell>
        <TableCell>{progress.get(line.id)?.posted_quantity ?? '—'}</TableCell>
        <TableCell>{progress.get(line.id)?.remaining_quantity ?? '—'}</TableCell>
        <TableCell>{lots.get(line.id)?.quantity_received ?? '—'}</TableCell>
        <TableCell>{lots.get(line.id)?.batch_number ?? '—'}</TableCell>
        <TableCell>{lots.get(line.id)?.expires_on ?? '—'}</TableCell>
      </TableRow>}
    </TableBody>
  </Table>
}

function RequisitionOverview({ record, scope }) {
  const deliveryId = record.order?.delivery_location_id
  const place = useQuery({
    queryKey: procurementKeys.location(scope, deliveryId),
    enabled: Boolean(deliveryId),
    queryFn: ({ signal }) => v2Api.getStorageLocationById({ id: deliveryId }, { signal }),
    retry: false,
  })
  const locationName = place.isError ? null : place.data?.data?.name
  return <section className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border bg-card p-4">
    <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3 text-sm">
      <div><dt className="text-muted-foreground">Requisition</dt><dd className="break-all font-mono text-xs leading-5">{record.requisition.id}</dd></div>
      <div><dt className="text-muted-foreground">Status</dt><dd>{stages[record.requisition.status]?.[0] ?? 'Unavailable'}</dd></div>
      {record.order && <>
        <div><dt className="text-muted-foreground">Purchase order</dt><dd className="break-all font-mono text-xs leading-5">{record.order.id}</dd></div>
        <div><dt className="text-muted-foreground">Supplier</dt><dd className="break-words">{record.order.supplier_name}</dd></div>
        <div><dt className="text-muted-foreground">Delivery location</dt><dd className="[overflow-wrap:anywhere]">{locationName || deliveryId}</dd></div>
      </>}
      {record.receipt && <div><dt className="text-muted-foreground">{record.requisition.status === 'receipt_review' ? 'Delivery under review' : 'Latest posted delivery'}</dt><dd className="break-all font-mono text-xs leading-5">{record.receipt.id}</dd></div>}
    </dl>
    <OrderLines record={record} />
  </section>
}

function Recovery({ capture, onRecovered }) {
  const working = useRef(false)
  const [state, setState] = useState({})
  const recover = async () => {
    const lease = capture()
    if (working.current || !lease.isCurrent()) return
    working.current = true
    setState({ busy: true })
    try {
      const candidate = await inventoryProcurementCommandRecoveryCandidate()
      if (!candidate) throw new Error('No original procurement command was found.')
      const response = await v2Api.getInventoryProcurementCommand({ client_request_id: candidate.requestId })
      if (!lease.isCurrent()) return
      const receipt = readProcurementReceipt(response, candidate.requestId)
      assertWriteRecoveryReadCurrent(response)
      if (!getNonAuditWriteUncertaintySnapshot().entries.some(entry => entry.id === candidate.reviewId && entry.reviewed)) {
        throw new Error('The original receipt could not be matched to the command.')
      }
      setState({ receipt, response, candidate, lease })
    } catch (error) {
      if (lease.isCurrent()) setState({ error: error.message })
    } finally {
      working.current = false
    }
  }
  const acknowledge = async () => {
    if (working.current || !state.lease?.isCurrent()) return
    working.current = true
    try {
      assertWriteRecoveryReadCurrent(state.response)
      await acknowledgeWriteReview(state.candidate.reviewId, currentNetworkPrincipal())
      if (state.lease.isCurrent()) onRecovered(state.receipt)
    } catch {
      if (state.lease.isCurrent()) setState({ error: 'Check the original receipt again with current access.' })
    } finally {
      working.current = false
    }
  }
  const reviewed = state.receipt && state.lease.isCurrent()
  return <section aria-label="Procurement command recovery" className="grid min-w-0 gap-3 rounded-xl border p-4">
    <h2 className="font-semibold">Review an unconfirmed command</h2>
    {state.error && <p role="alert">{state.error}</p>}
    {reviewed ? <>
      <p>{stages[state.receipt.result.requisition.status]?.[0]} · {dateLabel.format(new Date(state.receipt.recorded_at))}</p>
      <div><Button type="button" onClick={acknowledge}>Acknowledge original command</Button></div>
    </> : <div><Button variant="outline" type="button" disabled={state.busy} onClick={recover}>Check original receipt</Button></div>}
  </section>
}

function Workspace({ id, scope, canManage }) {
  const navigate = useNavigate()
  const params = new URLSearchParams(useLocation().search)
  const creating = !id && params.get('action') === 'create'
  const selection = params.get('items') || ''
  const cache = useQueryClient()
  const capture = useScopedNotifications(id ?? scope)
  const working = useRef(false)
  const [view, setView] = useState(null)
  const [cursor, setCursor] = useState(null)
  const [notice, setNotice] = useState(null)
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getNonAuditWriteUncertaintySnapshot, getNonAuditWriteUncertaintySnapshot)
  const uncertain = barrier.unavailable || barrier.entries.length > 0
  const query = useQuery({
    queryKey: id ? procurementKeys.detail(scope, id) : procurementKeys.list(scope, cursor),
    queryFn: ({ signal }) => id ? v2Api.getInventoryProcurementById({ id }, { signal })
      : v2Api.getInventoryProcurement({ query: { limit: 25, ...(cursor ? { cursor } : {}) }, signal }),
    retry: false,
  })
  const record = id && !query.isError ? query.data?.data : null
  const locked = saving || uncertain || query.isFetching || !canManage
  const displayError = error && !query.isError ? error : null
  const finish = receipt => {
    setView(null)
    setNotice(stages[receipt.result.requisition.status]?.[0])
    void cache.invalidateQueries({ queryKey: procurementKeys.all(scope) })
    navigate(requisitionHref(receipt.result.requisition.id), { replace: creating })
  }
  const submit = async command => {
    const lease = capture()
    if (locked || working.current || !lease.isCurrent()) return
    working.current = true
    setSaving(true)
    setNotice(null)
    setError(null)
    const body = { client_request_id: crypto.randomUUID(), command }
    const validate = response => {
      const receipt = readProcurementReceipt(response, body.client_request_id)
      if (procurementIntent(body) !== procurementIntent({ ...body, command: receipt.reviewed_command })) {
        throw new Error('The procurement response did not match the reviewed command.')
      }
      return receipt
    }
    try {
      const response = await v2ApiWithResponseValidation(validate).postInventoryProcurementCommand(body)
      if (!lease.isCurrent()) {
        markWriteResponseUncertain(response)
        return
      }
      finish(validate(response))
    } catch (problem) {
      if (lease.isCurrent()) {
        const failure = problem.data?.error
        setError(command.action === 'create'
          ? createRequestError(failure?.code)
          : failure?.message ?? problem.message)
      }
      if (problem.data?.error?.code === 'procurement_version_conflict') void query.refetch()
    } finally {
      working.current = false
      if (lease.isCurrent()) setSaving(false)
    }
  }
  const currentView = view?.id === id && view?.version === record?.requisition.version ? view.action : null
  const closeCreate = () => {
    setError(null)
    navigate(PATH, { replace: true })
  }
  return <PageShell>
    <PageHeader title={id ? 'Purchase requisition' : 'Inventory procurement'} actions={id
      ? <Button asChild variant="outline"><Link to={PATH} onClick={() => setView(null)}>Back to requisitions</Link></Button>
      : canManage && !creating && <Button type="button" disabled={locked || query.isError} onClick={() => navigate(`${PATH}?action=create`)}>New requisition</Button>} />
    <div className="@container grid min-w-0 grid-cols-1 gap-4 p-4">
      {uncertain && canManage && <Recovery capture={capture} onRecovered={finish} />}
      {saving && <p role="status">Recording procurement command…</p>}
      {notice && <p role="status">{notice}</p>}
      {displayError && <p role="alert">{displayError}</p>}
      {query.isError && <PageState variant="error" title="Procurement unavailable" action={() => query.refetch()} />}
      {query.isPending && <PageState variant="loading" title="Loading procurement" />}
      {record && <>
        <RequisitionOverview record={record} scope={scope} />
        {canManage && <div className="flex flex-wrap gap-2">
          {(stages[record.requisition.status]?.[1] ?? []).map(action =>
            <Button key={action} type="button" variant="outline" disabled={locked}
              onClick={() => setView({ id, version: record.requisition.version, action })}>{actionLabels[action]}</Button>)}
        </div>}
        {canManage && currentView && <ProcurementActionForm key={`${currentView}:${record.requisition.version}`}
          record={record} action={currentView} scope={scope} blocked={locked} onSubmit={submit} onClose={() => setView(null)} />}
        {record.order && <PostedDeliveryHistory key={id} id={id} scope={scope} />}
      </>}
      {!id && query.data && !query.isError && <>
        {creating && (canManage
          ? <RequisitionForm key={selection} selection={selection} scope={scope} blocked={locked} onSubmit={submit} onClose={closeCreate} />
          : <p role="alert">Creating a requisition requires inventory management permission and confirmed on-site access.</p>)}
        <RequisitionsTable rows={query.data.data} />
        {(cursor || query.data.page?.has_next) && <nav aria-label="Requisition pages" className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={!cursor || query.isFetching} onClick={() => setCursor(null)}>First page</Button>
          <Button type="button" variant="outline" disabled={!query.data.page?.has_next || query.isFetching} onClick={() => setCursor(query.data.page.next_cursor)}>Next page</Button>
        </nav>}
      </>}
    </div>
  </PageShell>
}

export default function ProcurementPage() {
  const { user } = useAuth()
  const network = useReadOnlyMode({ optional: true })
  const location = useLocation()
  const id = location.pathname.replace(/^\/inventory\/procurement\/?/, '') || null
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const ready = isRustV2ApiMode() && canReadProcurement(user) && network?.networkConfirmed === true
    && network.canRead === true && networkClockCurrent(network.networkDecision)
  if (!ready || (id && !validId(id))) return <PageShell><PageState variant="error" title="Procurement unavailable" /></PageShell>
  const scope = requestAuthorizationScope(user, transport)
  return <Workspace key={scope} id={id} scope={scope} canManage={canManageProcurement(user, network)} />
}
