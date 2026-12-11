import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { admissionCaseKeys } from '@/features/admissions/hooks/useAdmissionCaseQueries'
import { wardKeys } from '@/features/wards/hooks/useWardQueries'
import { useAuth } from '@/lib/auth'
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client'
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { hashQueryValue } from '@/shared/lib/privateQueryKey'
import {
  cancelExactDischarge, isDischargeCancellationId, matchesCancellation,
  MAX_DISCHARGE_CANCELLATION_REASON, readDischargeCancellation,
} from '../api/cancellation'
import { canReviewDischargeCancellation } from '../cancellationAccess'
import { dischargeKeys } from '../hooks/useDischargeCaseQueries'

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const unknown = 'Cancellation could not be confirmed. Check the current discharge status.'

function canWrite(network) {
  return network?.canWrite() === true && networkClockCurrent(network.networkDecision)
}

function failureMessage(error) {
  switch (error?.data?.error?.code) {
    case 'discharge_cancellation_context_changed':
    case 'discharge_placement_context_changed':
    case 'discharge_cancel_invalid_status':
      return 'The discharge changed. Review its current status before trying again.'
    case 'write_review_required':
      return 'Review the previous workflow change before submitting this cancellation.'
    default:
      return 'The current discharge could not be confirmed.'
  }
}

function CancellationEvidence({ current }) {
  if (current.status === 'completed') return <p className="text-sm">This discharge is finalized.</p>
  if (current.status === 'requested') return <p className="text-sm">{current.can_cancel
    ? 'This discharge is still requested.' : 'This discharge cannot be cancelled in its current state.'}</p>
  const evidence = current.evidence
  return <div className="space-y-2 text-sm">
    <p>This discharge is cancelled.</p>
    {evidence && <p>Recorded {timeFormat.format(new Date(evidence.cancelled_at))}</p>}
    {evidence?.reason && <dl>
      <dt className="font-medium">Reason</dt>
      <dd className="whitespace-pre-wrap wrap-anywhere">{evidence.reason}</dd>
    </dl>}
  </div>
}

function CancellationReview({ target, scope, status, network, actorId, onCancelled }) {
  const [open, setOpen] = useState(false)
  const [stage, setStage] = useState({ type: 'idle' })
  const [draft, setDraft] = useState('')
  const reasonId = useId()
  const active = useRef(null)
  const networkNow = useRef(network)
  const leaseFor = useScopedNotifications(scope)
  const queryClient = useQueryClient()
  const writable = canWrite(network)

  useLayoutEffect(() => { networkNow.current = network }, [network])
  useLayoutEffect(() => () => active.current?.controller.abort(), [])

  function refreshPanels() {
    void queryClient.invalidateQueries({ queryKey: dischargeKeys.detail(target.caseId) })
    void queryClient.invalidateQueries({ queryKey: dischargeKeys.lists() })
    void queryClient.invalidateQueries({ queryKey: admissionCaseKeys.detail(target.admissionId) })
    void queryClient.invalidateQueries({ queryKey: wardKeys.admissions() })
  }

  async function run(action) {
    const confirming = action === 'confirm'
    const checking = action === 'check'
    const reason = draft.trim() || null
    if (active.current || (confirming && (stage.type !== 'review' || !canWrite(networkNow.current)
      || [...(reason || '')].length > MAX_DISCHARGE_CANCELLATION_REASON))) return
    const lease = leaseFor()
    if (!lease.isCurrent()) return
    const controller = new AbortController()
    const { signal } = controller
    const running = { controller, dispatched: false, returnTo: checking ? stage : null }
    active.current = running
    const current = () => !signal.aborted && lease.isCurrent()
    const reviewed = confirming ? { review: stage.review, reason } : checking ? stage.reviewed : null
    setStage({ type: 'loading' })
    try {
      const latest = await readDischargeCancellation(target, signal)
      if (!current()) return
      if (checking) {
        if (latest.status === 'requested') {
          setStage({ type: 'unknown', reviewed, message: 'This discharge is still requested. Cancellation is unconfirmed.' })
          return
        }
        const matched = matchesCancellation(latest, reviewed.review, reviewed.reason, actorId)
        setDraft('')
        setStage({ type: 'observed', current: latest, message: matched ? 'The saved cancellation matches your review.' : null })
        refreshPanels()
        return
      }
      if (!latest.can_cancel || !canWrite(networkNow.current)) {
        setDraft('')
        setStage({ type: 'observed', current: latest })
        return
      }
      if (!confirming) {
        setStage({ type: 'review', review: latest })
        return
      }
      if (latest.cancellation_revision !== reviewed.review.cancellation_revision
        || latest.placement_revision !== reviewed.review.placement_revision
        || latest.ward_id !== reviewed.review.ward_id) {
        setDraft('')
        setStage({ type: 'blocked', message: 'The discharge changed. Review its current status before trying again.' })
        return
      }
      running.dispatched = true
      setStage({ type: 'submitting' })
      await cancelExactDischarge(target, latest, reviewed.reason, signal)
      if (!current()) return
      setDraft('')
      setStage({ type: 'saved', message: 'Discharge cancelled.' })
      refreshPanels()
    } catch (error) {
      if (!current()) return
      const code = error?.data?.error?.code
      if (checking || (running.dispatched && (!error.status || error.status >= 500 || String(code || '').endsWith('_unconfirmed')))) {
        setStage({ type: 'unknown', reviewed, message: unknown })
      } else {
        setDraft('')
        setStage({ type: 'blocked', message: failureMessage(error) })
      }
    } finally {
      if (active.current === running) active.current = null
    }
  }

  const submitting = stage.type === 'submitting'
  const busy = stage.type === 'loading' || submitting
  const reviewing = stage.type === 'review' && writable && status !== 'completed'
  const tooLong = [...draft.trim()].length > MAX_DISCHARGE_CANCELLATION_REASON
  const completed = stage.type === 'saved' || (stage.type === 'observed' && stage.current.status !== 'requested')
  const showTrigger = open || (writable && status === 'requested') || status === 'cancelled'
    || stage.type === 'unknown' || stage.type === 'saved'
  if (!showTrigger) return null

  function changeOpen(next) {
    const running = active.current
    if (running?.dispatched) return
    if (!next && running) {
      running.controller.abort()
      active.current = null
    }
    setOpen(next)
    if (next && stage.type !== 'unknown') void run('review')
    if (!next && stage.type !== 'unknown') {
      setDraft('')
      setStage(running?.returnTo || { type: 'idle' })
      if (stage.type === 'saved' || (stage.type === 'observed' && stage.message)) onCancelled?.()
    }
  }

  const actionLabel = status === 'cancelled' || stage.type === 'saved' ? 'View cancellation'
    : stage.type === 'unknown' ? 'Check cancellation' : 'Review discharge cancellation'
  return <AlertDialog open={open} onOpenChange={changeOpen}>
    <AlertDialogTrigger asChild><Button type="button" size="sm" variant="outline">{actionLabel}</Button></AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Discharge cancellation</AlertDialogTitle>
        <AlertDialogDescription>Cancelling the discharge keeps this admission active.</AlertDialogDescription>
      </AlertDialogHeader>
      {busy && <p role="status" className="text-sm">{submitting ? 'Submitting cancellation…' : 'Checking current discharge…'}</p>}
      {reviewing && <div className="grid gap-2">
        <Label htmlFor={reasonId}>Reason (optional)</Label>
        <Textarea id={reasonId} rows={3} value={draft} aria-invalid={tooLong}
          aria-describedby={tooLong ? `${reasonId}-limit` : undefined}
          onChange={(event) => setDraft(event.target.value)} />
        {tooLong && <p id={`${reasonId}-limit`} className="text-sm text-destructive">Enter at most {MAX_DISCHARGE_CANCELLATION_REASON} characters.</p>}
      </div>}
      {stage.type === 'observed' && <CancellationEvidence current={stage.current} />}
      {stage.message && <Alert role={completed ? 'status' : 'alert'}><AlertDescription>{stage.message}</AlertDescription></Alert>}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={submitting}>{completed ? 'Done' : 'Close'}</AlertDialogCancel>
        {stage.type === 'blocked' && <Button type="button" variant="outline" onClick={() => run('review')}>Review current discharge</Button>}
        {stage.type === 'unknown' && <Button type="button" variant="outline" onClick={() => run('check')}>Check current discharge</Button>}
        {reviewing && <Button type="button" variant="destructive" disabled={tooLong} onClick={() => run('confirm')}>Cancel discharge</Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function DischargeCancellation({ caseId, admissionId, patientId, status, onCancelled }) {
  const { user } = useAuth()
  const network = useReadOnlyMode({ optional: true })
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  if (network?.canRead !== true || !canReviewDischargeCancellation(user)
    || ![caseId, admissionId, patientId].every(isDischargeCancellationId)) return null

  const scope = hashQueryValue(JSON.stringify([requestAuthorizationScope(user, transport),
    network.networkDecision?.policy_version, caseId, admissionId, patientId]))
  return <CancellationReview key={scope} target={{ caseId, admissionId, patientId }} scope={scope}
    status={status} network={network} actorId={user.id} onCancelled={onCancelled} />
}
