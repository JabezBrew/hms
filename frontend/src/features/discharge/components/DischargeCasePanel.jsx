import { lazy, Suspense, useMemo } from 'react'
import Clock3 from 'lucide-react/dist/esm/icons/clock-3.js'
import Receipt from 'lucide-react/dist/esm/icons/receipt-text.js'
import ClipboardCheck from 'lucide-react/dist/esm/icons/clipboard-check.js'
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js'
import format from 'date-fns/format'
import { useNavigate } from 'react-router-dom'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useDischargeCases } from '@/features/discharge/hooks/useDischargeCaseQueries'
import { useAuth } from '@/lib/auth'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { DischargeCancellation } from './DischargeCancellation'
import { DischargeFinalization } from './DischargeFinalization'

const TakeHomeDischargeSupply = lazy(() => import('./TakeHomeDischargeSupply').then(({ TakeHomeDischargeSupply }) => ({ default: TakeHomeDischargeSupply })))

const BILLING_QUEUE_ROLES = new Set(['admin', 'billing'])
const NURSING_QUEUE_ROLES = new Set(['admin', 'nurse', 'head_nurse', 'nurse_practitioner'])

function formatDateTime(value) {
  if (!value) return 'Not set'
  try {
    return format(new Date(value), 'PPP p')
  } catch {
    return value
  }
}

function getStatusTone(status) {
  switch (status) {
    case 'awaiting_clearance':
      return 'bg-amber-100 text-amber-800'
    case 'ready_for_finalization':
      return 'bg-sky-100 text-sky-800'
    case 'finalized':
      return 'bg-emerald-100 text-emerald-800'
    case 'cancelled':
      return 'bg-rose-100 text-rose-800'
    case 'reopened':
      return 'bg-zinc-200 text-zinc-900'
    default:
      return 'bg-muted text-foreground'
  }
}

function dischargeWorkflowPath(caseItem) {
  const params = new URLSearchParams({ view: 'discharge' })
  if (caseItem?.patient) params.set('patient', caseItem.patient)
  if (caseItem.id) params.set('case', caseItem.id)
  const wardId = caseItem?.ward_id
    || caseItem?.ward
    || caseItem?.admission_ward_id
    || caseItem?.admission?.ward_id
    || null
  const basePath = wardId ? `/wards/${wardId}/board` : '/ward-board'
  return `${basePath}?${params.toString()}`
}

export function DischargeCasePanel({ admissionId, patientId, dischargeCaseId, title = 'Discharge Status', className = '', enabled = true, onFinalized, onCancelled }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { data, isLoading, isError } = useDischargeCases(
    { admission: admissionId },
    { enabled: enabled && !!admissionId }
  )

  const caseItem = useMemo(() => {
    const results = Array.isArray(data?.results) ? data.results : Array.isArray(data) ? data : []
    if (!isRustV2ApiMode()) return results[0] || null
    return results.find((item) => item.admission_case_id === admissionId
      && (!dischargeCaseId || item.id === dischargeCaseId)
      && (!patientId || item.patient === patientId)) || null
  }, [data, admissionId, dischargeCaseId, patientId])
  const openBlockers = useMemo(
    () => (caseItem?.blockers || []).filter((item) => item.blocking !== false && !['completed', 'overridden'].includes(item.status)),
    [caseItem]
  )
  const userType = user?.user_type

  if (enabled && admissionId && dischargeCaseId && (isError || (!isLoading && !caseItem))) {
    return <p role="alert">Discharge clearance for this stay could not be confirmed. Refresh the admission before continuing.</p>
  }
  if (!enabled || !admissionId || (!isLoading && !caseItem) || isError) {
    return null
  }

  return (
    <Card className={className}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>
              Operational clearance after medical discharge submission.
            </CardDescription>
          </div>
          {caseItem && (
            <Badge className={getStatusTone(caseItem.v2_status === 'requested' ? 'awaiting_clearance' : caseItem.status)}>
              {caseItem.v2_status === 'requested' ? 'Discharge requested' : caseItem.status.replace(/_/g, ' ')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading && !caseItem ? (
          <p className="text-sm text-muted-foreground">Loading discharge status…</p>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-lg border p-3">
                <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">
                  <Clock3 className="size-3.5" />
                  {caseItem.v2_status ? 'Requested' : 'Medical Ready'}
                </div>
                <p className="mt-2 text-sm font-medium">{formatDateTime(caseItem.medical_ready_at)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">
                  <Receipt className="size-3.5" />
                  Billing Cutoff
                </div>
                <p className="mt-2 text-sm font-medium">{formatDateTime(caseItem.billing_cutoff_at)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted-foreground">
                  <ClipboardCheck className="size-3.5" />
                  Finalized
                </div>
                <p className="mt-2 text-sm font-medium">{formatDateTime(caseItem.finalized_at)}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 text-sm">
              {caseItem.blockers_available === false ? (
                <p role="alert">Current discharge tasks are unavailable.</p>
              ) : (
                <>
                  <div className="rounded-full border px-3 py-1">
                    Blocking tasks open: {openBlockers.length}
                  </div>
                  <div className="rounded-full border px-3 py-1">
                    Advisory tasks open: {caseItem.advisory_tasks_open ?? 0}
                  </div>
                </>
              )}
              <div className="rounded-full border px-3 py-1">
                Review patient and insurer balances in Billing Discharges.
              </div>
            </div>

            {openBlockers.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-sm">
                <div className="mb-2 flex items-center gap-2 font-medium text-amber-900">
                  <AlertTriangle className="size-4" />
                  Current blockers
                </div>
                <div className="flex flex-wrap gap-2">
                  {openBlockers.map((blocker) => (
                    <Button
                      key={`${blocker.task_type}-${blocker.status}`}
                      variant="outline"
                      size="sm"
                      className="h-auto justify-start whitespace-normal"
                      onClick={() => blocker.workflow_path && navigate(blocker.workflow_path)}
                    >
                      {blocker.task_type.replace(/_/g, ' ')}: {blocker.status.replace(/_/g, ' ')}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {isRustV2ApiMode() && <div className="flex flex-wrap gap-2 empty:hidden">
              <DischargeFinalization
                caseId={caseItem.id}
                admissionId={admissionId}
                patientId={caseItem.patient}
                requested={caseItem.v2_status === 'requested'}
                onFinalized={onFinalized}
              />
              {caseItem.admission_case_id === admissionId && (!patientId || patientId === caseItem.patient) && <DischargeCancellation
                caseId={caseItem.id}
                admissionId={admissionId}
                patientId={caseItem.patient}
                status={caseItem.v2_status}
                onCancelled={onCancelled}
              />}
            </div>}

            {isRustV2ApiMode() && <Suspense fallback={null}>
              <TakeHomeDischargeSupply
                discharge={caseItem.id}
                patient={{ id: caseItem.patient, display_name: caseItem.patient_name }}
                allowPrescribing={caseItem.v2_status === 'requested'}
              />
            </Suspense>}

            {(BILLING_QUEUE_ROLES.has(userType) || NURSING_QUEUE_ROLES.has(userType)) && (
              <div className="flex flex-wrap gap-2">
                {BILLING_QUEUE_ROLES.has(userType) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(`/billing/discharges?case=${caseItem.id}`)}
                  >
                    Open Billing Queue
                  </Button>
                )}
                {NURSING_QUEUE_ROLES.has(userType) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(dischargeWorkflowPath(caseItem))}
                  >
                    Open Discharge Workflow
                  </Button>
                )}
                {caseItem.schedule_follow_up_action?.path && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(caseItem.schedule_follow_up_action.path)}
                  >
                    {caseItem.schedule_follow_up_action.label || 'Schedule follow-up'}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default DischargeCasePanel
