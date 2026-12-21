import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js'
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check-big.js'
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js'
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js'
import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import format from 'date-fns/format'

import { BedAssignment } from '@/features/wards/components/BedAssignment'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { PageShell } from '@/shared/components/page/PageShell'
import { PageHeader } from '@/shared/components/page/PageHeader'
import { PageState } from '@/shared/components/page/PageState'
import { usePageMeta } from '@/shared/hooks/usePageMeta'
import { useAuth } from '@/lib/auth'
import { useAuthScope } from '@/features/auth/useAuthScope'
import { usePatient } from '@/features/patients/hooks/usePatientQueries'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { canAccessPath } from '@/shared/lib/workspaceAccess'
import { canUseAdmissionAdvisories } from '@/features/admissions/advisory/access'
import { canUseAdmissionMoves } from '@/features/admissions/moves/access'
import { uuid } from '@/features/admissions/advisory/model'
import {
  useAdmissionCase,
  useActivateAdmissionCase,
  useAcknowledgeAdmissionTask,
  useCancelAdmissionCase,
  useClearFinancial,
  useClearRegistration,
  useCompleteAdmissionIntake,
  useCompleteAdmissionTask,
  useReserveAdmissionBed,
} from '@/features/admissions/hooks/useAdmissionCaseQueries'
import { AdmissionStatusBadge, AdmissionTaskStatusBadge } from '@/features/admissions/components/AdmissionStatusBadge'

function formatDateTime(value) {
  if (!value) {
    return 'Not set'
  }
  try {
    return format(new Date(value), 'dd MMM yyyy, HH:mm')
  } catch {
    return 'Not set'
  }
}

function titleizeTask(taskType) {
  return taskType.replaceAll('_', ' ')
}

function getUserCapabilities(user) {
  const directPermissions = Array.isArray(user?.permissions) ? user.permissions : []
  const adminCapabilities = Array.isArray(user?.adminAccess?.capabilities) ? user.adminAccess.capabilities : []
  const snakeAdminCapabilities = Array.isArray(user?.admin_access?.capabilities) ? user.admin_access.capabilities : []
  const accessContextPermissions = Array.isArray(user?.accessContext?.permissions) ? user.accessContext.permissions : []
  const snakeAccessContextPermissions = Array.isArray(user?.access_context?.permissions) ? user.access_context.permissions : []

  return new Set([
    ...directPermissions,
    ...adminCapabilities,
    ...snakeAdminCapabilities,
    ...accessContextPermissions,
    ...snakeAccessContextPermissions,
  ])
}

function AdmissionCaseHeaderActions({ admissionCase, cancelCase, onNavigate, canOpenProfile, canFollowUp, canMove, canCancel }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => onNavigate('/admissions/requests')}>
        <ChevronLeft className="mr-2 size-4" />
        Admissions
      </Button>
      {canOpenProfile && <Button variant="outline" size="sm" onClick={() => onNavigate(`/patients/${encodeURIComponent(admissionCase.patient)}/profile`)}>View Profile</Button>}
      {canFollowUp && <Button variant="outline" size="sm" onClick={() => onNavigate(`/patients/${encodeURIComponent(admissionCase.patient)}/chronicle?${new URLSearchParams({ action: 'admission_follow_up', admission: admissionCase.id, visit: 'all' }).toString()}`)}>Admission follow-up</Button>}
      {canMove && <Button variant="outline" size="sm" onClick={() => onNavigate(`/patients/${encodeURIComponent(admissionCase.patient)}/chronicle?${new URLSearchParams({ action: 'admission_move', admission: admissionCase.id, visit: 'all' }).toString()}`)}>{['admitted', 'discharge_pending'].includes(admissionCase.status) ? 'Move bed' : 'Placement history'}</Button>}
      {admissionCase.admission_id && (
        <Button variant="outline" size="sm" onClick={() => onNavigate(`/admissions/${admissionCase.admission_id}`)}>
          Active Stay
        </Button>
      )}
      {canCancel && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => cancelCase.mutateAsync({ caseId: admissionCase.id, notes: '' })}
          disabled={cancelCase.isPending}
        >
          Cancel Case
        </Button>
      )}
    </div>
  )
}

function AdmissionCaseHeaderBadges({ admissionCase }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {admissionCase.medical_record_number && <span className="font-mono text-sm text-muted-foreground [overflow-wrap:anywhere]">MRN {admissionCase.medical_record_number}</span>}
      <AdmissionStatusBadge status={admissionCase.status} />
      {admissionCase.active_reservation && <Badge variant="outline">Bed Reserved</Badge>}
    </div>
  )
}

function SummaryField({ label, value }) {
  return (
    <div>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-sm font-medium [overflow-wrap:anywhere]">{value}</p>
    </div>
  )
}

function AdmissionCaseSummaryCard({ admissionCase }) {
  const reserved = isRustV2ApiMode() && admissionCase.active_reservation
  const placement = admissionCase.requested_bed_label || admissionCase.requested_ward_name || 'Not assigned'
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Admission Summary</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-[repeat(auto-fit,minmax(min(11rem,100%),1fr))] gap-3 px-4">
        <SummaryField
          label={reserved ? 'Reserved bed' : 'Placement'}
          value={reserved?.bed_number ? [reserved.ward_name, `Bed ${reserved.bed_number}`].filter(Boolean).join(' · ') : placement}
        />
        <SummaryField label="Requested" value={formatDateTime(admissionCase.requested_at)} />
        {admissionCase.ready_for_activation_at && admissionCase.ready_for_activation_at !== admissionCase.requested_at && (
          <SummaryField label="Ready for activation" value={formatDateTime(admissionCase.ready_for_activation_at)} />
        )}
        {admissionCase.activated_at && <SummaryField label="Activated" value={formatDateTime(admissionCase.activated_at)} />}
        {admissionCase.discharged_at && <SummaryField label="Discharged" value={formatDateTime(admissionCase.discharged_at)} />}
      </CardContent>
    </Card>
  )
}

function ReservedBedPanel({ reservation }) {
  return (
    <div className="text-sm">
      <p className="font-medium">{reservation.ward_name} · Bed {reservation.bed_number}</p>
      {reservation.reserved_at && (
        <p className="mt-1 text-sm text-muted-foreground">Reserved at {formatDateTime(reservation.reserved_at)}</p>
      )}
    </div>
  )
}

function AdmissionPlacementCard({
  admissionCase,
  canReserveBed,
  onReserveBed,
  onSelectedBedChange,
  patientGender,
  reserveBed,
  selectedBed,
}) {
  if (admissionCase.admission_id || (isRustV2ApiMode() && admissionCase.active_reservation)) {
    return null
  }

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>{admissionCase.active_reservation ? 'Reserved bed' : 'Choose a bed'}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 px-4">
        {admissionCase.active_reservation ? (
          <ReservedBedPanel reservation={admissionCase.active_reservation} />
        ) : (
          <>
            <BedAssignment
              onBedSelect={onSelectedBedChange}
              selectedBedId={selectedBed?.id}
              wardId={admissionCase.requested_ward || undefined}
              patientGender={patientGender}
              showAdvancedFilters={!isRustV2ApiMode()}
            />
            {canReserveBed && (
              <Button onClick={onReserveBed} disabled={!selectedBed?.id || reserveBed.isPending}>
                Reserve Selected Bed
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

function AdmissionActivationCard({ admissionCase, activateCase, canActivateAdmission, awaitingReservation }) {
  if (!admissionCase.can_activate || !canActivateAdmission) {
    return null
  }
  const automaticBed = isRustV2ApiMode() && !admissionCase.active_reservation

  return (
    <Card className="flex-row flex-wrap items-center justify-between gap-3 p-4">
      <CardHeader className="min-w-0 flex-[1_1_20rem] px-0">
        <CardTitle>Ward Activation</CardTitle>
        <CardDescription>
          {automaticBed
            ? awaitingReservation
              ? 'Reserve the selected bed before activating this admission, or clear the selection for automatic placement.'
              : 'Activation assigns the first available bed in this ward. Reserve a bed above to choose a specific bed.'
            : 'Activate this case to start the inpatient stay.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        <Button onClick={() => activateCase.mutateAsync({ caseId: admissionCase.id, data: {} })} disabled={activateCase.isPending || (automaticBed && awaitingReservation)}>
          Activate Admission
        </Button>
      </CardContent>
    </Card>
  )
}

function AdmissionIntakeCard({
  admissionCase,
  admissionTaskMutationsAvailable,
  completeIntake,
  isNursingRole,
  pendingBlockers,
}) {
  if (admissionCase.status !== 'intake_in_progress' || !isNursingRole || !admissionTaskMutationsAvailable) {
    return null
  }

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Finish Admission Intake</CardTitle>
        <CardDescription>Close the admission case after the required intake tasks are complete.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Pending blockers: {pendingBlockers.length}
        </p>
        <Button onClick={() => completeIntake.mutateAsync({ caseId: admissionCase.id })} disabled={completeIntake.isPending}>
          Complete Intake
        </Button>
      </CardContent>
    </Card>
  )
}

function AdmissionTaskReviewNotice() {
  return (
    <p className="text-sm text-muted-foreground">
      Admission task clearance and intake completion are not available for this deployment yet.
    </p>
  )
}

function getTaskActionState({ admissionTaskMutationsAvailable, task, userType }) {
  const isAssignedUser = task.assigned_role === userType || userType === 'admin'
  const isProtectedPreActivationBlocker =
    task.phase === 'pre_activation' &&
    task.blocking &&
    ['medical_admission_order', 'placement'].includes(task.task_type)

  return {
    canAcknowledge: admissionTaskMutationsAvailable && task.status === 'pending' && !task.blocking && isAssignedUser,
    canComplete: admissionTaskMutationsAvailable && task.status === 'pending' && isAssignedUser && !isProtectedPreActivationBlocker,
  }
}

function AdmissionTaskItem({
  acknowledgeTask,
  admissionTaskMutationsAvailable,
  clearFinancial,
  clearRegistration,
  completeTask,
  onTaskComplete,
  task,
  userType,
}) {
  const { canAcknowledge, canComplete } = getTaskActionState({
    admissionTaskMutationsAvailable,
    task,
    userType,
  })

  return (
    <div className="rounded-lg border border-border p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium capitalize">{titleizeTask(task.task_type)}</p>
            {task.blocking && <Badge variant="outline">Blocking</Badge>}
            <AdmissionTaskStatusBadge status={task.status} blocking={task.blocking} />
          </div>
          <p className="text-sm text-muted-foreground">
            {task.assigned_role ? `Assigned to ${task.assigned_role.replaceAll('_', ' ')}` : 'Unassigned'}
          </p>
          {admissionTaskMutationsAvailable && task.notes && <p className="text-sm">{task.notes}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {canComplete && (
            <Button size="sm" onClick={() => onTaskComplete(task)} disabled={completeTask.isPending || clearRegistration.isPending || clearFinancial.isPending}>
              <CheckCircle2 className="mr-2 size-4" />
              {task.task_type === 'registration_completion'
                ? 'Clear Registration'
                : task.task_type === 'financial_clearance'
                  ? 'Clear Finance'
                  : 'Complete'}
            </Button>
          )}
          {canAcknowledge && (
            <Button size="sm" variant="outline" onClick={() => acknowledgeTask.mutateAsync({ taskId: task.id, notes: '' })} disabled={acknowledgeTask.isPending}>
              <XCircle className="mr-2 size-4" />
              Acknowledge
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function AdmissionTasksCard({
  acknowledgeTask,
  admissionCase,
  admissionTaskMutationsAvailable,
  clearFinancial,
  clearRegistration,
  completeTask,
  onTaskComplete,
  userType,
}) {
  if (!admissionTaskMutationsAvailable && !admissionCase.tasks?.length) {
    if (['discharged', 'cancelled'].includes(admissionCase.status)) return null
    return <AdmissionTaskReviewNotice />
  }
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2">
          <ClipboardList className="size-5" />
          Tasks
        </CardTitle>
        <CardDescription>{admissionTaskMutationsAvailable ? 'Blocking tasks must clear before activation or intake completion. Advisory tasks stay visible but do not block.' : 'Review clearance and intake status before activation.'}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 px-4">
        {!admissionTaskMutationsAvailable && <AdmissionTaskReviewNotice />}
        {(admissionCase.tasks || []).map((task) => (
          <AdmissionTaskItem
            acknowledgeTask={acknowledgeTask}
            admissionTaskMutationsAvailable={admissionTaskMutationsAvailable}
            clearFinancial={clearFinancial}
            clearRegistration={clearRegistration}
            completeTask={completeTask}
            key={task.id}
            onTaskComplete={onTaskComplete}
            task={task}
            userType={userType}
          />
        ))}
      </CardContent>
    </Card>
  )
}

export default function AdmissionCaseDetailPage() {
  const { caseId } = useParams()
  const { user } = useAuth()
  const scope = useAuthScope(user)
  return <AdmissionCaseDetail key={`${scope}:${caseId}`} caseId={caseId} user={user} />
}

function AdmissionCaseDetail({ caseId, user }) {
  const navigate = useNavigate()
  const { data: admissionCase, isLoading, error, refetch } = useAdmissionCase(caseId)
  const clearRegistration = useClearRegistration()
  const clearFinancial = useClearFinancial()
  const reserveBed = useReserveAdmissionBed()
  const activateCase = useActivateAdmissionCase()
  const completeIntake = useCompleteAdmissionIntake()
  const cancelCase = useCancelAdmissionCase()
  const completeTask = useCompleteAdmissionTask()
  const acknowledgeTask = useAcknowledgeAdmissionTask()
  const [selectedBed, setSelectedBed] = useState(null)
  const admissionTaskMutationsAvailable = !isRustV2ApiMode()

  const userType = user?.user_type || user?.role
  const userCapabilities = getUserCapabilities(user)
  const isNursingRole = ['admin', 'nurse', 'head_nurse', 'nurse_practitioner'].includes(userType)
  const canManageAdmissions = userCapabilities.has('admission.manage')
  const canManageWardBeds = userCapabilities.has('ward.manage_beds')
  // The V2 reserve, cancel and activate commands all require this exact state.
  const canChangeCase = !admissionCase?.admission_id && (admissionTaskMutationsAvailable
    || (canManageAdmissions && admissionCase?.status === 'ready_for_activation'))
  const canReserveBed = canChangeCase && (isNursingRole || canManageAdmissions || canManageWardBeds)
  const canActivateAdmission = canChangeCase && (isNursingRole || canManageAdmissions)
  const { data: patient } = usePatient(admissionCase?.patient, {
    enabled: Boolean(!isRustV2ApiMode() && canReserveBed && !admissionCase?.active_reservation && admissionCase?.patient),
  })
  const pendingBlockers = useMemo(
    () => (admissionCase?.tasks || []).filter((task) => task.blocking && task.status === 'pending'),
    [admissionCase]
  )

  const pageMeta = usePageMeta({
    title: 'Admission Case | Hospital Management System',
    breadcrumbs: [
      { label: 'Admissions', path: '/admissions/requests' },
      { label: 'Admission Case' },
    ],
  })

  if (isLoading) {
    return (
      <PageState variant="loading">
        {pageMeta}
      </PageState>
    )
  }

  if (error) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="error"
          title="Unable to load admission case"
          description={error.message || 'Please try again.'}
          action={<Button variant="outline" onClick={() => refetch()}>Retry</Button>}
        />
      </>
    )
  }

  if (!admissionCase) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="empty"
          title="Admission case not found"
          description="The requested admission case could not be found."
          action={<Button variant="outline" onClick={() => navigate('/admissions/requests')}>Back to Admissions</Button>}
        />
      </>
    )
  }

  // V2 only filters available beds by ward. Do not imply a compatibility check.
  const canChart = isRustV2ApiMode() && canAccessPath(user, '/patients/:id/chronicle')
  const canOpenCase = canChart && uuid(admissionCase.id) && uuid(admissionCase.patient)
  const patientGender = isRustV2ApiMode() ? null : patient?.gender || patient?.user?.gender || patient?.user_details?.gender || null

  async function handleTaskComplete(task) {
    if (task.task_type === 'registration_completion') {
      await clearRegistration.mutateAsync({ caseId: admissionCase.id, notes: '' })
      return
    }
    if (task.task_type === 'financial_clearance') {
      await clearFinancial.mutateAsync({ caseId: admissionCase.id, notes: '' })
      return
    }
    await completeTask.mutateAsync({ taskId: task.id, notes: '' })
  }

  async function handleReserveBed() {
    if (!canReserveBed || !selectedBed?.id) {
      return
    }
    await reserveBed.mutateAsync({
      caseId: admissionCase.id,
      data: { bed_id: selectedBed.id },
    })
    setSelectedBed(null)
  }

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title={admissionCase.patient_name || 'Admission Case'}
        actions={(
          <AdmissionCaseHeaderActions
            admissionCase={admissionCase}
            canOpenProfile={isRustV2ApiMode() && !canChart && uuid(admissionCase.patient) && canAccessPath(user, '/patients/:id/profile')}
            canFollowUp={canOpenCase && canUseAdmissionAdvisories(user, canChart)}
            canMove={canOpenCase && canUseAdmissionMoves(user, canChart)}
            canCancel={canChangeCase}
            cancelCase={cancelCase}
            onNavigate={navigate}
          />
        )}
      >
        <AdmissionCaseHeaderBadges admissionCase={admissionCase} />
      </PageHeader>

      <div className="space-y-4 p-3 sm:p-4">
        <AdmissionCaseSummaryCard admissionCase={admissionCase} />

        {canChangeCase && (
          <AdmissionPlacementCard
            admissionCase={admissionCase}
            canReserveBed={canReserveBed}
            onReserveBed={handleReserveBed}
            onSelectedBedChange={setSelectedBed}
            patientGender={patientGender}
            reserveBed={reserveBed}
            selectedBed={selectedBed}
          />
        )}

        <AdmissionActivationCard
          activateCase={activateCase}
          admissionCase={admissionCase}
          canActivateAdmission={canActivateAdmission}
          awaitingReservation={Boolean(selectedBed || reserveBed.isPending)}
        />

        <AdmissionIntakeCard
          admissionCase={admissionCase}
          admissionTaskMutationsAvailable={admissionTaskMutationsAvailable}
          completeIntake={completeIntake}
          isNursingRole={isNursingRole}
          pendingBlockers={pendingBlockers}
        />

        <AdmissionTasksCard
          acknowledgeTask={acknowledgeTask}
          admissionCase={admissionCase}
          admissionTaskMutationsAvailable={admissionTaskMutationsAvailable}
          clearFinancial={clearFinancial}
          clearRegistration={clearRegistration}
          completeTask={completeTask}
          onTaskComplete={handleTaskComplete}
          userType={userType}
        />
      </div>
    </PageShell>
  )
}
