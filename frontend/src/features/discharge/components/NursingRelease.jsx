import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext'
import { useOnlineStatusWithReconnect } from '@/hooks/useOnlineStatus'
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client'
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard'
import { useAuth } from '@/lib/auth'
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope'
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications'
import { admissionCaseKeys } from '@/features/admissions/hooks/useAdmissionCaseQueries'
import { wardBoardKeys } from '@/features/ward-board/hooks'
import { dischargeKeys } from '../hooks/useDischargeCaseQueries'
import { canReviewNursingRelease } from '../nursingReleaseAccess'
import {
  MAX_RELEASE_TEXT_LENGTH, isNursingReleaseId, matchesRecordedRelease, normalizeReleaseText,
  readNursingRelease, recordNursingRelease,
} from '../api/nursingRelease'

const fields = { education: 'Patient and caregiver education', instructions: 'Discharge instructions' }
const emptyDraft = { education: '', instructions: '' }
const releaseTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function networkCanWrite(network) {
  return network?.canWrite() === true && networkClockCurrent(network.networkDecision)
}

function reviewFailure(error) {
  switch (error?.data?.error?.code) {
    case 'discharge_not_found': return 'There is no current discharge to release.'
    case 'nursing_context_changed': return 'The current ward changed. Reopen the release from the current admission.'
    case 'write_review_required': return 'Review the previous workflow change before recording this release.'
    default: return 'The current nursing release could not be confirmed. Refresh the release and check your access.'
  }
}

function NursingReleaseFields({ draft, onChange, onReview }) {
  const formId = useId()
  const education = normalizeReleaseText(draft.education)
  const instructions = normalizeReleaseText(draft.instructions)
  const canReview = [education, instructions].every((text) => text.length && [...text].length <= MAX_RELEASE_TEXT_LENGTH)

  return <form className="grid gap-3" onSubmit={(event) => {
    event.preventDefault()
    if (canReview) onReview({ education, instructions })
  }}>
    {Object.entries(fields).map(([field, label]) => {
      const length = [...normalizeReleaseText(draft[field])].length
      const tooLong = length > MAX_RELEASE_TEXT_LENGTH
      const id = `${formId}-${field}`
      return <div key={field} className="grid gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Textarea id={id} value={draft[field]} rows={3} required aria-invalid={tooLong}
          aria-describedby={`${id}-length`} onChange={(event) => onChange({ ...draft, [field]: event.target.value })} />
        <p id={`${id}-length`} className={tooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {length} of {MAX_RELEASE_TEXT_LENGTH} characters
        </p>
      </div>
    })}
    <Button type="submit" size="sm" disabled={!canReview} className="justify-self-start">Review release</Button>
  </form>
}

function ReleaseNarratives({ value }) {
  return <dl className="grid gap-3 text-sm sm:grid-cols-2">
    {Object.entries(fields).map(([field, label]) => <div key={field} className="min-w-0 rounded-md border bg-background p-3">
      <dt className="font-medium">{label}</dt>
      <dd className="mt-1 whitespace-pre-wrap wrap-anywhere">{value[field] || 'No text recorded.'}</dd>
    </div>)}
  </dl>
}

function ReleaseReview({ target, network, fromBoard, scope }) {
  const query = useQueryClient()
  const leaseFor = useScopedNotifications(scope)
  const [stage, setStage] = useState({ type: 'idle' })
  const [draft, setDraft] = useState(emptyDraft)
  const active = useRef(null)
  const networkNow = useRef(network)
  const titleRef = useRef(null)
  const stageType = stage.type
  const writable = networkCanWrite(network)

  useLayoutEffect(() => { networkNow.current = network }, [network])
  useLayoutEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(() => {
    if (fromBoard || stageType !== 'idle') titleRef.current?.focus()
  }, [fromBoard, stageType])

  function refreshPanels(caseId) {
    void query.invalidateQueries({ queryKey: dischargeKeys.detail(caseId) })
    void query.invalidateQueries({ queryKey: dischargeKeys.lists() })
    void query.invalidateQueries({ queryKey: wardBoardKeys.lists() })
    void query.invalidateQueries({ queryKey: admissionCaseKeys.detail(target.admissionId) })
  }

  async function run(action) {
    if (active.current || (action === 'record' && (stage.type !== 'confirm' || !networkCanWrite(networkNow.current)))) return
    const lease = leaseFor()
    if (!lease.isCurrent()) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const current = () => !signal.aborted && lease.isCurrent()
    const attempted = action === 'record' || action === 'check' ? stage.attempt : null
    let possiblyRecorded = action === 'check'
    setStage({ type: 'loading' })

    try {
      if (action === 'record') {
        const latest = await readNursingRelease(attempted.target, signal)
        if (!current()) return
        if (!latest.can_record || !networkCanWrite(networkNow.current)) {
          setDraft(emptyDraft)
          setStage({ type: 'read', release: latest })
          return
        }
        try {
          possiblyRecorded = true
          await recordNursingRelease(attempted.target, attempted.draft, signal)
        } catch (error) {
          const code = error?.data?.error?.code
          const uncertain = !error?.status || error.status >= 500 || String(code || '').endsWith('_unconfirmed')
          possiblyRecorded = uncertain
          if (!uncertain && code !== 'discharge_nursing_release_already_recorded') throw error
        }
        if (!current()) return
      }

      const release = await readNursingRelease(attempted?.target ?? target, signal)
      if (!current()) return
      if (possiblyRecorded && matchesRecordedRelease(release, attempted.draft)) {
        setDraft(emptyDraft)
        setStage({ type: 'read', release, saved: true })
        refreshPanels(release.discharge_case_id)
      } else if (possiblyRecorded && release.release_status === 'not_recorded') {
        setStage({ type: 'unknown', attempt: attempted })
      } else {
        setDraft(emptyDraft)
        setStage({ type: 'read', release, changed: Boolean(attempted) })
        if (attempted) refreshPanels(release.discharge_case_id)
      }
    } catch (error) {
      if (!current()) return
      if (possiblyRecorded) {
        setStage({ type: 'unknown', attempt: attempted })
      } else {
        setDraft(emptyDraft)
        setStage({ type: 'error', message: reviewFailure(error) })
      }
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return <section id="nursing-release" aria-labelledby="nursing-release-title" className="mx-4 mt-3 grid scroll-mt-20 gap-3 rounded-lg border bg-card p-4 sm:mx-6">
    <h2 id="nursing-release-title" ref={titleRef} tabIndex={-1} className="font-heading text-base font-semibold">Nursing release</h2>
    {stage.type === 'loading' && <p role="status" className="text-sm text-muted-foreground">Checking current nursing release…</p>}
    {(stage.type === 'idle' || stage.type === 'error') && <div className="grid justify-items-start gap-2">
      {stage.type === 'error' && <Alert variant="destructive"><AlertDescription>{stage.message}</AlertDescription></Alert>}
      <Button type="button" variant="outline" size="sm" onClick={() => run('read')}>
        {stage.type === 'idle' ? 'Open nursing release' : 'Refresh nursing release'}
      </Button>
    </div>}
    {stage.type === 'read' && stage.release.can_record && writable && <NursingReleaseFields draft={draft} onChange={setDraft} onReview={(reviewed) => {
      setStage({ type: 'confirm', attempt: { target: { ...target, caseId: stage.release.discharge_case_id }, draft: reviewed }, release: stage.release })
    }} />}
    {stage.type === 'read' && stage.release.release_status === 'not_recorded' && (!stage.release.can_record || !writable) &&
      <p className="text-sm text-muted-foreground">{stage.release.can_record ? 'Use a connection with write access to record the release.' : 'Recording is unavailable for this discharge.'}</p>}
    {stage.type === 'confirm' && <>
      <p className="text-sm">The recorded release is kept as part of the discharge record.</p>
      <ReleaseNarratives value={stage.attempt.draft} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setStage({ type: 'read', release: stage.release })}>Edit release</Button>
        <Button type="button" size="sm" disabled={!writable} onClick={() => run('record')}>Record nursing release</Button>
      </div>
    </>}
    {stage.type === 'read' && stage.release.release_status !== 'not_recorded' && <>
      <p role="status" className="text-sm font-medium">
        {stage.saved ? 'Nursing release recorded.' : stage.release.release_status === 'recorded' ? 'Recorded nursing release' : 'Existing nursing release evidence is incomplete.'}
        {stage.release.recorded_at && <time dateTime={stage.release.recorded_at} className="ml-2 font-normal text-muted-foreground">{releaseTime.format(new Date(stage.release.recorded_at))}</time>}
      </p>
      {stage.changed && <p className="text-sm text-muted-foreground">The current record differs from your reviewed release.</p>}
      <ReleaseNarratives value={stage.release} />
    </>}
    {stage.type === 'unknown' && <div className="grid justify-items-start gap-2">
      <Alert><AlertDescription>The recording could not be confirmed. Check the current nursing release.</AlertDescription></Alert>
      <Button type="button" variant="outline" size="sm" onClick={() => run('check')}>Check current nursing release</Button>
    </div>}
  </section>
}

export default function NursingRelease({ admission, patientId }) {
  const { user } = useAuth()
  const location = useLocation()
  const network = useReadOnlyMode({ optional: true })
  const { isOnline } = useOnlineStatusWithReconnect()
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey)
  const fromBoard = location.hash === '#nursing-release' && location.state?.nursingRelease
  if (!isOnline || !canReviewNursingRelease(user) || network?.canRead !== true || !networkClockCurrent(network.networkDecision)) return null

  const admissionId = admission?.admission_id
  const wardId = admission?.ward_id
  const matchesAdmission = isNursingReleaseId(admissionId) && isNursingReleaseId(wardId)
    && isNursingReleaseId(patientId) && admission.patient_id === patientId && admission.status === 'discharge_pending'
  const matchesBoard = !fromBoard || (fromBoard.admissionId === admissionId && fromBoard.wardId === wardId && isNursingReleaseId(fromBoard.caseId))
  if (!matchesAdmission || !matchesBoard) {
    return fromBoard ? <p id="nursing-release" role="alert" className="mx-4 mt-3 text-sm sm:mx-6">The selected admission or ward is no longer current.</p> : null
  }

  const target = { admissionId, patientId, wardId, caseId: fromBoard?.caseId }
  const scope = JSON.stringify([requestAuthorizationScope(user, transport), network.networkDecision?.policy_version,
    network.networkDecision?.classification, network.isReadOnly, admissionId, patientId, wardId, target.caseId])
  return <ReleaseReview key={scope} {...{ target, network, fromBoard: Boolean(fromBoard), scope }} />
}
