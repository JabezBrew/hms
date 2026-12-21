import { lazy, Suspense, useId, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api } from '@/lib/api/v2/client'
import { currentNetworkAuthorityScope } from '@/lib/api/v2/networkAccessGuard'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { acknowledgeWriteResponse, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty'
import { useAuth } from '@/lib/auth'
import { userHasCapability } from '@/shared/lib/access'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { createKeyFactory } from '@/shared/lib/queryKeys'
import { DispensingLocationPicker } from '@/features/pharmacy/components/DispensingLocationPicker'
import { DispensingPatientDetails } from '@/features/pharmacy/components/DispensingPatientDetails'
import { canReadDispensing } from '@/features/pharmacy/api/dispensingSafety'
import { courseApi } from '@/features/pharmacy/prescribing/courseApi'
import { dischargeKeys } from '@/features/discharge/hooks/useDischargeCaseQueries'
import { TakeHomeIssueRecovery } from './TakeHomeIssueRecovery'

const PrescriptionEditor = lazy(() => import('@/components/chronicle/AddPrescriptionSlideOver'))
const supplyKeys = createKeyFactory('discharge-prescription-supply')
const isId = (value) => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)

function commandUnconfirmed(error) {
  return !error?.status || error.status >= 500 || error.data?.error?.code === 'medication_write_unconfirmed'
}

async function loadSupply({ pharmacy, discharge, cursor, signal }) {
  const query = { limit: 25, ...(cursor ? { cursor } : {}) }
  const response = pharmacy
    ? await v2Api.getPharmacyDischargeSupplyQueue({ query: { ...query, discharge_case_id: discharge || undefined }, signal })
    : await v2Api.getDischargeTakeHomePrescriptions({ discharge_case_id: discharge }, { query, signal })
  if (!Array.isArray(response?.data) || typeof response.page?.has_next !== 'boolean'
    || (response.page.has_next && (!response.page.next_cursor || response.page.next_cursor === cursor))
    || response.data.some((item) => !isId(item.prescription_id) || !isId(item.patient_id)
      || !isId(item.discharge_case_id) || (discharge && item.discharge_case_id !== discharge)
      || (item.order_id && (!isId(item.order_id) || !Number.isSafeInteger(item.quantity) || item.quantity < 1
        || !item.reviewed_stock_unit)))) {
    throw new Error('Take-home prescriptions could not be confirmed.')
  }
  return response
}

async function writeSupply(pharmacy, item, input) {
  const path = { discharge_case_id: item.discharge_case_id, prescription_id: item.prescription_id }
  let response
  try {
    response = pharmacy
      ? await v2Api.postIssuePharmacyDischargeSupply(path, input)
      : await v2Api.postReviewDischargeTakeHomePrescription(path, input)
    const receipt = response?.data
    const sourceMatches = pharmacy
      ? receipt?.order_id === input.order_id && receipt.location_id === input.location_id
      : receipt?.prescription_id === item.prescription_id
    if (!sourceMatches || !isId(receipt?.id) || receipt.client_request_id !== input.client_request_id
      || receipt.quantity !== input.quantity || receipt.stock_unit !== input.expected_stock_unit
      || typeof receipt.replayed !== 'boolean') {
      throw new Error('The original command receipt could not be confirmed.')
    }
    acknowledgeWriteResponse(response)
  } catch (error) {
    if (commandUnconfirmed(error)) {
      markWriteResponseUncertain(response || error)
      throw new Error('The change may have been saved. Confirm it by retrying this exact request.', { cause: error })
    }
    throw error
  }
}

function SupplyDialog({ item, pharmacy, scope, onClose, onSaved }) {
  const quantityId = useId()
  const [quantityText, setQuantity] = useState('')
  const [location, setLocation] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const [attempt, retainAttempt] = useState(null)
  const inFlight = useRef(false)
  const detail = useQuery({
    queryKey: supplyKeys.detail([scope, item.prescription_id]),
    queryFn: ({ signal }) => courseApi.detail(item.prescription_id, item.patient_id, { signal }),
    enabled: !pharmacy,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  })
  const detailReady = !detail.isError && !detail.isFetching && detail.data?.status === 'active'
    && detail.data?.discharge_case_id === item.discharge_case_id
    && detail.data?.inventory_item_id === item.inventory_item_id
    && detail.data?.stock_unit === item.inventory_stock_unit
  const unit = pharmacy ? item.reviewed_stock_unit : item.inventory_stock_unit
  const quantity = pharmacy ? item.quantity : Number(quantityText)
  const canSubmit = pharmacy ? Boolean(location) : detailReady && Number.isSafeInteger(quantity) && quantity > 0
  const lock = pending || Boolean(attempt)
  const submit = async (event) => {
    event.preventDefault()
    if (inFlight.current || (!attempt && !canSubmit)) return
    const lease = [getV2ClientScopeKey(), currentNetworkAuthorityScope()]
    const isCurrent = () => getV2ClientScopeKey() === lease[0] && currentNetworkAuthorityScope() === lease[1]
    const input = attempt || {
      client_request_id: crypto.randomUUID(),
      expected_stock_unit: unit,
      quantity,
      ...(pharmacy
        ? { order_id: item.order_id, location_id: location.id }
        : { expected_snapshot_token: detail.data.snapshot_token }),
    }
    inFlight.current = true
    setPending(true)
    setError(null)
    try {
      await writeSupply(pharmacy, item, input)
      if (isCurrent()) onSaved()
    } catch (failure) {
      if (isCurrent()) {
        retainAttempt(failure.cause ? input : null)
        setError(failure.message)
      }
    } finally {
      inFlight.current = false
      if (isCurrent()) setPending(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{pharmacy ? 'Issue take-home medication' : 'Review take-home quantity'}</DialogTitle>
            <DialogDescription>{item.medication_name} · {item.dose} · {item.route} · {item.frequency}</DialogDescription>
          </DialogHeader>
          {pharmacy ? (
            <>
              <DispensingPatientDetails medication={item} name={item.patient_display_name} />
              <p className="text-sm">{quantity} {unit}</p>
              <DispensingLocationPicker value={location} onSelect={setLocation} disabled={lock} />
            </>
          ) : (
            <>
              {detail.isFetching && <p role="status">Loading prescription…</p>}
              {detail.isError && <Alert variant="destructive"><AlertDescription>Prescription could not be loaded.</AlertDescription></Alert>}
              {detailReady && (
                <div className="grid gap-2">
                  {detail.data.instructions && <p className="whitespace-pre-wrap text-sm">{detail.data.instructions}</p>}
                  <Label htmlFor={quantityId}>Total quantity ({unit})</Label>
                  <Input id={quantityId} type="number" min="1" max={Number.MAX_SAFE_INTEGER} step="1" required value={quantityText} disabled={lock} onChange={(event) => setQuantity(event.target.value)} />
                </div>
              )}
            </>
          )}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={pending || (!attempt && !canSubmit)}>
              {attempt ? 'Retry exact request' : pharmacy ? 'Confirm stock issue' : 'Send to pharmacy'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function SupplyList({ pharmacy, discharge, patient, allowPrescribing, canWrite, scope }) {
  const client = useQueryClient()
  const [cursors, setCursors] = useState([null])
  const [selected, select] = useState(null)
  const [prescribing, setPrescribing] = useState(false)
  const cursor = cursors.at(-1)
  const queue = useQuery({
    queryKey: supplyKeys.list([scope, pharmacy, discharge || null, cursor]),
    queryFn: ({ signal }) => loadSupply({ pharmacy, discharge, cursor, signal }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  })
  const rows = !queue.isError && !queue.isFetching ? queue.data?.data : null
  const refresh = () => {
    void client.invalidateQueries({ queryKey: supplyKeys.all })
    void client.invalidateQueries({ queryKey: dischargeKeys.all })
  }
  return (
    <section className="grid gap-3 rounded-lg border p-4" aria-label="Take-home prescriptions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Take-home prescriptions</h3>
        {allowPrescribing && canWrite && rows && <Button type="button" variant="outline" size="sm" onClick={() => setPrescribing(true)}>Add take-home prescription</Button>}
      </div>
      {pharmacy && !selected && <TakeHomeIssueRecovery discharge={discharge} scope={scope} onRecorded={refresh} />}
      {queue.isFetching && <p role="status" className="text-sm text-muted-foreground">Loading take-home prescriptions…</p>}
      {queue.isError && <Alert variant="destructive"><AlertDescription>Take-home prescriptions could not be loaded. <Button type="button" variant="outline" size="sm" onClick={() => queue.refetch()}>Retry</Button></AlertDescription></Alert>}
      {rows?.length === 0 && <p className="text-sm text-muted-foreground">{pharmacy ? 'No reviewed take-home orders to issue.' : 'No take-home prescriptions recorded.'}</p>}
      {rows?.length > 0 && <ul className="grid divide-y">
        {rows.map((item) => (
          <li key={item.prescription_id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div className="min-w-0 space-y-1">
              <p className="break-words font-medium">{item.medication_name}</p>
              <p className="break-words text-sm text-muted-foreground">
                {pharmacy && item.patient_display_name ? `${item.patient_display_name} · ` : ''}{item.dose} · {item.route} · {item.frequency}
              </p>
              {item.order_id && <p className="text-sm">{item.quantity} {item.reviewed_stock_unit} · {item.issued_at ? 'Issued' : item.current_order ? 'Reviewed' : 'Review is out of date'}</p>}
            </div>
            {canWrite && item.prescription_status === 'active' && (
              pharmacy ? item.current_order && item.issue_available && (
                <Button type="button" size="sm" onClick={() => select(item)}>Review stock issue</Button>
              ) : !item.order_id && item.inventory_item_id && (
                <Button type="button" size="sm" onClick={() => select(item)}>Review take-home quantity</Button>
              )
            )}
          </li>
        ))}
      </ul>}
      {(cursors.length > 1 || rows && queue.data.page.has_next) && (
        <nav className="flex flex-wrap gap-2" aria-label="Take-home prescription pages">
          <Button type="button" size="sm" variant="outline" disabled={cursors.length < 2 || queue.isFetching} onClick={() => setCursors(cursors.slice(0, -1))}>Previous</Button>
          <Button type="button" size="sm" variant="outline" disabled={!rows || !queue.data.page.has_next} onClick={() => setCursors([...cursors, queue.data.page.next_cursor])}>Next</Button>
        </nav>
      )}
      {selected && canWrite && !queue.isError && <SupplyDialog item={selected} pharmacy={pharmacy} scope={scope} onClose={() => select(null)} onSaved={() => { select(null); refresh() }} />}
      {prescribing && canWrite && !queue.isError && <Suspense fallback={<p role="status">Loading prescribing form…</p>}>
        <PrescriptionEditor open patient={patient} dischargeCaseId={discharge} onClose={() => setPrescribing(false)} onPrescriptionCreated={refresh} />
      </Suspense>}
    </section>
  )
}

export function TakeHomeDischargeSupply({ pharmacy = false, discharge, patient, allowPrescribing = false }) {
  const { user } = useAuth()
  const network = useReadOnlyMode({ optional: true })
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const capability = pharmacy ? 'pharmacy.dispense' : 'clinical_documentation.view'
  const visibility = user?.accessContext?.patient_visibility || []
  const canRead = network?.canRead === true && (pharmacy
    ? canReadDispensing(user, true)
    : userHasCapability(user, capability) && visibility.includes('full_clinical'))
  if (!isRustV2ApiMode() || !canRead || (!pharmacy && !isId(discharge))) return null
  const scope = requestAuthorizationScope(user, JSON.stringify([transport, network.networkDecision?.policy_version]))
  const canWrite = network.canWrite() && userHasCapability(user, pharmacy ? capability : 'clinical_documentation.manage')
  return <SupplyList key={JSON.stringify([scope, discharge])} pharmacy={pharmacy} discharge={discharge} patient={patient} canWrite={canWrite} allowPrescribing={allowPrescribing} scope={scope} />
}
