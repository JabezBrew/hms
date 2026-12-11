import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/lib/auth'
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client'
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { userHasCapability } from '@/shared/lib/access'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { admissionCaseKeys } from '@/features/admissions/hooks/useAdmissionCaseQueries'
import { dischargeKeys } from '../hooks/useDischargeCaseQueries'
import { wardKeys } from '@/features/wards/hooks/useWardQueries'
import { patientKeys } from '@/features/patients/hooks/usePatientQueries'
import { finalizeExactDischarge, readExactDischarge, readFinalization } from '../api/finalization'

function writable(network) {
  const decision = network?.networkDecision
  return network?.networkConfirmed === true && network.canWrite()
    && ['onsite', 'offsite'].includes(decision?.classification)
    && Number.isSafeInteger(decision.policy_version) && networkClockCurrent(decision)
}

const unavailable = 'The current discharge details could not be confirmed. Refresh and review the discharge again.'
const unknown = 'Completion could not be confirmed. Check the current discharge status.'
const changed = 'The current discharge changed. Review it again before finalizing.'

function FinalizationReview({ target, requested, network, onFinalized }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(null)
  const [result, setResult] = useState(null)
  const active = useRef(null)
  const networkNow = useRef(network)
  const query = useQueryClient()
  const canWrite = requested && writable(network)

  useLayoutEffect(() => { networkNow.current = network }, [network])
  useLayoutEffect(() => () => active.current?.abort(), [])

  function refreshPanels() {
    void query.invalidateQueries({ queryKey: dischargeKeys.all })
    void query.invalidateQueries({ queryKey: wardKeys.admissions() })
    void query.invalidateQueries({ queryKey: admissionCaseKeys.detail(target.admissionId) })
    void query.invalidateQueries({ queryKey: patientKeys.detail(target.patientId) })
  }

  async function run(action) {
    if (active.current || (action !== 'status' && (!requested || !writable(networkNow.current)))) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setBusy(true)
    let attemptedRevision = action === 'status' ? result?.cancellationRevision : undefined
    try {
      if (action === 'status') {
        const current = await readExactDischarge(target, signal)
        if (signal.aborted) return
        const confirmed = current.status === 'completed' && current.discharged_at
          && Number.isSafeInteger(attemptedRevision) && current.cancellation_revision === attemptedRevision
        setResult(confirmed
          ? { status: 'observed', message: 'The current discharge is finalized.' }
          : { status: 'unknown', message: unknown, cancellationRevision: attemptedRevision })
        if (confirmed) {
          refreshPanels()
          onFinalized?.(current.discharged_at)
        }
        return
      }
      const current = await readFinalization(target, signal)
      if (signal.aborted) return
      if (!current.ready || !writable(networkNow.current)) {
        setReview(null)
        setResult({ status: 'blocked', message: current.message || 'The current connection cannot finalize this discharge.' })
        return
      }
      if (action === 'review') {
        setReview(current)
        return
      }
      setReview(null)
      if (current.stamp !== review?.stamp) {
        setResult({ status: 'blocked', message: changed })
        return
      }
      attemptedRevision = current.cancellationRevision
      const dischargedAt = await finalizeExactDischarge(target, current, signal)
      if (signal.aborted) return
      setResult({ status: 'saved', message: 'Discharge finalized.' })
      refreshPanels()
      onFinalized?.(dischargedAt)
    } catch (error) {
      if (signal.aborted) return
      setReview(null)
      const code = error.data?.error?.code
      const uncertain = action === 'status' || (attemptedRevision !== undefined
        && (!error.status || error.status >= 500 || String(code || '').endsWith('_unconfirmed')))
      if (uncertain) {
        setResult({ status: 'unknown', message: unknown, cancellationRevision: attemptedRevision })
      } else {
        const contextChanged = ['discharge_cancellation_context_changed', 'discharge_placement_context_changed'].includes(code)
        const message = code === 'discharge_blockers_open' ? 'The current discharge still has open blockers.'
          : contextChanged ? changed : unavailable
        setResult({ status: 'blocked', message })
      }
    } finally {
      if (!signal.aborted) setBusy(false)
      active.current = null
    }
  }

  function openReview() {
    if (!canWrite || result?.status === 'unknown') return
    setReview(null)
    setResult(null)
    setOpen(true)
    void run('review')
  }

  const unknownOutcome = result?.status === 'unknown'
  const completed = result?.status === 'saved' || result?.status === 'observed'
  return <>
    {canWrite && !completed && !unknownOutcome && <Button type="button" size="sm" onClick={openReview}>Review final discharge</Button>}
    {!open && unknownOutcome && <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>Check final discharge status</Button>}
    <AlertDialog open={open} onOpenChange={(next) => { if (!active.current) setOpen(next) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Finalize this discharge</AlertDialogTitle>
          <AlertDialogDescription>Finalizing ends this admission and marks any assigned bed for cleaning.</AlertDialogDescription>
        </AlertDialogHeader>
        {busy && <p role="status" className="text-sm">Checking current discharge status…</p>}
        {review && canWrite && <ul aria-label="Current discharge blockers" className="grid gap-2 text-sm">
          {review.blockers.map((blocker) => <li key={blocker.kind} className="flex flex-wrap justify-between gap-2 rounded-md border p-2">
            <span>{blocker.label}</span><span>{blocker.status === 'completed' ? 'Completed' : 'Overridden'}</span>
          </li>)}
        </ul>}
        {result && <Alert role={completed ? 'status' : 'alert'}><AlertDescription>{result.message}</AlertDescription></Alert>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{completed ? 'Done' : 'Close'}</AlertDialogCancel>
          {unknownOutcome && <Button type="button" variant="outline" disabled={busy} onClick={() => run('status')}>Check current discharge</Button>}
          {review && canWrite && <Button type="button" variant="destructive" disabled={busy} onClick={() => run('finalize')}>Finalize discharge</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

export function DischargeFinalization({ caseId, admissionId, patientId, requested, onFinalized }) {
  const { user } = useAuth()
  const network = useReadOnlyMode({ optional: true })
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const access = user?.accessContext
  if (network?.canRead !== true || !user?.id || !access?.facility_id || !access.active_profile
    || !access.features?.includes('admissions') || !access.patient_visibility?.includes('demographics')
    || !userHasCapability(user, 'admission.manage') || !userHasCapability(user, 'patient.demographics.view')
    || !caseId || !admissionId || !patientId) return null

  const key = JSON.stringify([requestAuthorizationScope(user, transport), network.networkDecision?.policy_version, caseId, admissionId, patientId])
  return <FinalizationReview key={key} target={{ caseId, admissionId, patientId }} requested={requested} network={network} onFinalized={onFinalized} />
}
