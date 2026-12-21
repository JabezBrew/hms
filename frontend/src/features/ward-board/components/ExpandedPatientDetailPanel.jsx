import { taskRoutingKnown } from '@/features/nursing/records/taskRouting';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ExternalLink from 'lucide-react/dist/esm/icons/external-link.js';
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AuthContext } from '@/lib/auth/AuthContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { userHasCapability } from '@/shared/lib/access';
import { useChronicleClinicalPermissions } from '@/features/patients/chronicle/clinicalPermissions';
import { useChronicleIntent } from '@/features/patients/hooks/useChronicleIntent';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { TableViewport } from '@/components/ui/TableViewport';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useWardBoardPatient } from '@/features/ward-board/hooks';
import { canReviewDischargeCancellation } from '@/features/discharge/cancellationAccess';
import { canReviewNursingRelease } from '@/features/discharge/nursingReleaseAccess';
import { TaskActionControls } from './TaskActionControls';
import {
  TASK_STATUS_STYLES,
  URGENCY_STYLES,
  formatTime,
  formatTimestamp,
  getPatientDischargeCount,
  getPatientDueMedicationCount,
  getPatientId,
  getPatientOverdueTaskCount,
  getPatientPendingLabOrderCount,
  getPatientResultCount,
  getPatientTasks,
  getTaskCategory,
  getTaskOwner,
  getTaskPriority,
  getTaskStatus,
  getTaskTitle,
  isAcknowledged,
  isTerminalTask,
  patientChronicleHref,
} from './wardBoardUtils';

const ACK_STYLES = {
  acked: 'font-mono text-xs text-[var(--chronicle-sky-foreground)]',
  unacked: 'font-mono text-xs text-[var(--chronicle-rose-foreground)]',
  seen: 'font-mono text-xs text-muted-foreground',
};

const PATIENT_CHRONICLE_QUICK_ACTIONS = [
  { label: 'Vitals', action: 'vitals' },
  { label: 'Fluids', action: 'fluids' },
  { label: 'Treatment Sheet', action: 'treatment_sheet' },
  { label: 'Medication History', action: 'medication_history' },
];

function patientChronicleActionHref(patient, action) {
  const href = patientChronicleHref(patient);
  if (!href || href === '/patients') {
    return href;
  }

  const [pathname, search = ''] = href.split('?');
  const params = new URLSearchParams(search);
  params.set('action', action);
  const admissionId = patient?.admission_id || patient?.admission_case_id || patient?.current_admission_id;
  if (admissionId) {
    params.set('admission', String(admissionId));
  }
  return `${pathname}?${params.toString()}`;
}

function TaskTable({ tasks, patientId, currentWardId, onTaskAction, pendingAction }) {
  const [requestedPage, setPage] = useState(1);
  const rust = isRustV2ApiMode();
  const pages = Math.max(1, Math.ceil(tasks.length / 8));
  const page = Math.min(requestedPage, pages);
  if (tasks.length === 0) {
    return (
      <p className="px-1 py-3 text-sm text-muted-foreground">{rust ? 'No nursing tasks in your authorized admission scope' : 'No active operational tasks'}</p>
    );
  }
  return (
    <div className="space-y-3"><TableViewport stickyColumn={2} className="overflow-x-auto">
      <table aria-label="Nursing tasks" className="w-full min-w-[600px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/30">
            {(rust ? ['Category', 'Task / Action', 'Owner', 'Due', 'Status', 'Actions'] : ['Category', 'Task / Action', 'Priority', 'Owner', 'Due', 'Status', 'Ack', 'Actions']).map((h) => (
              <th key={h} className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {tasks.slice((page - 1) * 8, page * 8).map((task, index) => {
            const status = getTaskStatus(task);
            const priority = getTaskPriority(task);
            const acked = isAcknowledged(task);
            const terminal = isTerminalTask(task);
            const isOverdue = status === 'overdue' || Boolean(task?.is_overdue);
            const routingKnown = !rust || taskRoutingKnown(task);
            const earlierWard = rust && currentWardId && routingKnown && task.service_ward_id !== currentWardId;
            const movedFromOrigin = rust && routingKnown && task.ward_id !== task.service_ward_id;
            return (
              <tr
                key={task?.id ?? task?.task_id ?? index}
                className={cn(
                  'border-b border-border/50 transition-colors last:border-0',
                  isOverdue ? 'bg-destructive/5' : 'hover:bg-muted/30'
                )}
              >
                <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                  {getTaskCategory(task) ?? '—'}
                </td>
                <th scope="row" className="px-3 py-2 font-normal">
                  <span className="text-sm font-medium text-foreground">{getTaskTitle(task)}</span>
                  {!routingKnown && <p className="mt-1 text-xs text-muted-foreground">Task routing could not be confirmed. Refresh before a decision.</p>}
                  {movedFromOrigin && <p className="mt-1 text-xs text-muted-foreground">{earlierWard ? 'Origin and responsibility wards differ.' : 'Created in another ward. Responsibility is now in this ward.'}</p>}
                  {earlierWard && <p className="mt-1 text-xs text-muted-foreground">Responsibility is in another ward</p>}
                </th>
                {!rust && <td className="px-3 py-2">
                  <Badge
                    variant="outline"
                    className={cn('font-mono text-xs capitalize', URGENCY_STYLES[priority] ?? URGENCY_STYLES.pending)}
                  >
                    {priority}
                  </Badge>
                </td>}
                <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                  {getTaskOwner(task) ?? '—'}
                </td>
                <td className="px-3 py-2">
                  <span className={cn('font-mono text-[11px]', isOverdue ? 'text-[var(--chronicle-rose-foreground)]' : 'text-muted-foreground')}>
                    {formatTime(task?.due_at ?? task?.due_time ?? task?.target_time) ?? '—'}
                    {isOverdue ? <span className="ml-1 block text-xs font-medium">Overdue</span> : null}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <Badge
                    variant="outline"
                    className={cn('font-mono text-xs capitalize', TASK_STATUS_STYLES[status] ?? TASK_STATUS_STYLES.pending)}
                  >
                    {status}
                  </Badge>
                </td>
                {!rust && <td className="px-3 py-2">
                  {terminal ? null : (
                    <span className={cn(acked ? ACK_STYLES.acked : ACK_STYLES.unacked)}>
                      {acked ? '● Acked' : '● Unacked'}
                    </span>
                  )}
                </td>}
                <td className="px-3 py-2">
                  <TaskActionControls
                    task={task}
                    patientId={patientId}
                    onAction={onTaskAction}
                    pendingAction={pendingAction}
                    canComplete={routingKnown && !earlierWard}
                    canCancel={routingKnown}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableViewport>{pages > 1 && <nav aria-label="Nursing task pages" className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-muted-foreground">{(page - 1) * 8 + 1}–{Math.min(page * 8, tasks.length)} of {tasks.length} visible tasks</p><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous tasks</Button><Button variant="outline" size="sm" disabled={page === pages} onClick={() => setPage(page + 1)}>Next tasks</Button></div></nav>}</div>
  );
}

function SignalCard({ label, value, meta, tone = 'info' }) {
  const toneClassName = URGENCY_STYLES[tone] ?? URGENCY_STYLES.info;
  return (
    <div className="min-w-0 bg-card px-3 py-2">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">{value}</p>
      {meta ? (
        <Badge variant="outline" className={cn('mt-1 max-w-full whitespace-normal rounded-md px-1.5 text-[11px]', toneClassName)}>
          {tone === 'critical' && <AlertTriangle aria-hidden="true" />}
          {meta}
        </Badge>
      ) : null}
    </div>
  );
}

function BoardSignals({ patient }) {
  const criticalAlerts = Number(patient?.critical_alert_count ?? 0);
  const activeAlerts = Number(patient?.active_alert_count ?? 0);
  const overdueTasks = getPatientOverdueTaskCount(patient);
  const dueMeds = getPatientDueMedicationCount(patient);
  const results = getPatientResultCount(patient);
  const criticalResults = Number(patient?.critical_unverified_result_count ?? 0);
  const labOrders = getPatientPendingLabOrderCount(patient);
  const dischargeBlockers = getPatientDischargeCount(patient);
  const lastObs = patient?.last_vitals_recorded_at ?? patient?.last_obs_at;

  return (
    <div className="grid grid-cols-2 gap-px border-y border-border bg-border @[38rem]/signals:grid-cols-4 [&>div:last-child]:col-span-2">
      <SignalCard
        label="Nursing alerts"
        value={activeAlerts}
        meta={criticalAlerts > 0 ? `${criticalAlerts} critical` : null}
        tone={criticalAlerts > 0 ? 'critical' : 'moderate'}
      />
      <SignalCard label="Fluid conditions" value={Number(patient?.fluid_condition_count ?? 0)} meta={Number(patient?.fluid_critical_count ?? 0) > 0 ? 'Critical daily balance' : 'Effective UTC day'} tone={Number(patient?.fluid_critical_count ?? 0) > 0 ? 'critical' : 'moderate'} />
      <SignalCard
        label="Due Meds"
        value={dueMeds}
        meta={patient?.next_due_medication_at ? formatTime(patient.next_due_medication_at) : null}
        tone={dueMeds > 0 ? 'high' : 'stable'}
      />
      <SignalCard
        label="Results"
        value={results}
        meta={criticalResults > 0 ? `${criticalResults} critical` : labOrders > 0 ? `${labOrders} orders` : null}
        tone={criticalResults > 0 ? 'critical' : 'info'}
      />
      <SignalCard
        label="Discharge"
        value={dischargeBlockers}
        meta={patient?.discharge_status || null}
        tone={dischargeBlockers > 0 ? 'moderate' : 'stable'}
      />
      <SignalCard
        label="Overdue Tasks"
        value={overdueTasks}
        meta={patient?.next_nursing_task_due_at ? formatTime(patient.next_nursing_task_due_at) : null}
        tone={overdueTasks > 0 ? 'critical' : 'stable'}
      />
      <SignalCard
        label="Last Obs"
        value={lastObs ? formatTimestamp(lastObs) : '—'}
      />
    </div>
  );
}

export function ExpandedPatientDetailPanel({ patient, onTaskAction, pendingAction }) {
  const patientId = getPatientId(patient);
  const admissionId = patient?.admission_id || patient?.admission_case_id || patient?.current_admission_id;
  const user = useContext(AuthContext)?.user;
  const permissions = useChronicleClinicalPermissions();
  const access = useReadOnlyMode({ optional: true });
  const canReadTasks = !isRustV2ApiMode() || Boolean(permissions.can_view_full_clinical
    && userHasCapability(user, 'nursing.task.manage') && user?.accessContext?.features?.includes('nursing') === true);
  const canDecideTasks = !isRustV2ApiMode() || (canReadTasks && access?.canWrite() === true);
  const dischargePending = patient?.discharge_status === 'requested' || getPatientDischargeCount(patient) > 0;
  const canReviewClearance = admissionId && patientId && access?.canRead === true && canReviewDischargeCancellation(user);
  const nursingRelease = patient?.discharge_status === 'requested' && patient?.discharge_case_id
    && patient?.ward_id && admissionId && patientId && access?.canRead === true
    && isRustV2ApiMode() && canReviewNursingRelease(user)
    ? { admissionId, wardId: patient.ward_id, caseId: patient.discharge_case_id }
    : null;
  const { data, isLoading, isError: readFailed, error } = useWardBoardPatient(patientId, { admissionId, enabled: canReadTasks });
  // A late response from the adjacent row must never supply shortcuts or tasks.
  const detailAdmission = data?.admission_case_id ?? data?.admission_id;
  const isError = canReadTasks && (readFailed ||
    (data?.patient_id != null && data.patient_id !== patientId)
    || (detailAdmission != null && admissionId != null && detailAdmission !== admissionId)
  );
  const detail = canReadTasks && !isError && data && typeof data === 'object' ? { ...patient, ...data } : patient;
  const canWarm = !isError && !isLoading && detail?.patient_id === patient?.patient_id;
  const chronicleIntent = useChronicleIntent(patient?.patient_id, canWarm, { patientAlias: true });
  const releaseIntent = useChronicleIntent(patient?.patient_id, canWarm && Boolean(nursingRelease));
  const tasks = canReadTasks && !isError ? getPatientTasks(detail) : [];

  return (
    <div className="bg-card">
      {isLoading ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-8 w-full rounded" />
          <Skeleton className="h-8 w-full rounded" />
          <Skeleton className="h-8 w-3/4 rounded" />
        </div>
      ) : null}

      {isError ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {readFailed && error?.message ? error.message : 'Unable to confirm tasks for this patient. Refresh the board and try again.'}
        </p>
      ) : null}

      {!isLoading ? (
        <div className="grid gap-0">
          <div className="min-w-0 space-y-4 p-4">
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-heading text-sm font-semibold text-foreground">
                  Patient Work
                </h3>
                <Link
                  {...chronicleIntent}
                  to={patientChronicleHref(detail)}
                  className="flex min-h-8 pointer-coarse:min-h-10 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  Patient Chronicle
                  <ExternalLink className="size-3" aria-hidden="true" />
                </Link>
              </div>
              <div className="mb-3 flex flex-wrap gap-2">
                {nursingRelease && <Button asChild size="sm" variant="outline">
                  <Link {...releaseIntent} to={`/patients/${encodeURIComponent(patientId)}/chronicle#nursing-release`} state={{ nursingRelease }}>
                    Review nursing release
                  </Link>
                </Button>}
                {PATIENT_CHRONICLE_QUICK_ACTIONS.map((item) => (
                  <Link
                    key={item.action}
                    {...chronicleIntent}
                    to={patientChronicleActionHref(detail, item.action)}
                    className="inline-flex min-h-8 pointer-coarse:min-h-10 items-center rounded-md border border-input bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary"
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
              {!canReadTasks ? <p className="text-sm text-muted-foreground">Task details require full clinical access and nursing permission.</p> : !isError && <TaskTable
                key={`${patientId}:${admissionId}`}
                tasks={tasks}
                patientId={patientId}
                currentWardId={patient?.ward_id}
                onTaskAction={canDecideTasks ? onTaskAction : undefined}
                pendingAction={pendingAction}
              />}
            </div>

            <div className="@container/signals">
              <h3 className="mb-2 font-heading text-sm font-semibold text-foreground">Board Signals</h3>
              <BoardSignals patient={detail} />
              {isRustV2ApiMode() && dischargePending && (
                <div className="mt-3 text-sm">
                  {canReviewClearance ? (
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/admissions/${encodeURIComponent(admissionId)}`}>Review discharge clearance</Link>
                    </Button>
                  ) : (
                    <p className="text-muted-foreground">Ask an admissions team member to review discharge clearance for this stay.</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
