import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import ExternalLink from 'lucide-react/dist/esm/icons/external-link.js';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { useChronicleIntent } from '@/features/patients/hooks/useChronicleIntent';
import { cn } from '@/lib/utils';
import {
  URGENCY_STYLES,
  formatTime,
  formatTimestamp,
  getPatientBed,
  getPatientDischargeCount,
  getPatientDueMedicationCount,
  getPatientMrn,
  getPatientName,
  getPatientOverdueTaskCount,
  getPatientPendingLabOrderCount,
  getPatientResultCount,
  getPatientStatus,
  getPatientTaskCount,
  getPatientUrgency,
  getPatientWardName,
  patientChronicleHref,
} from './wardBoardUtils';

const DISCHARGE_STATUS_STYLES = {
  requested: URGENCY_STYLES.moderate,
  completed: URGENCY_STYLES.stable,
  cancelled: 'border-border bg-muted text-muted-foreground',
};

function SafetyCell({ patient }) {
  const active = Number(patient?.active_alert_count ?? 0);
  const critical = Number(patient?.critical_alert_count ?? 0);
  const fluidCount = Number(patient?.fluid_condition_count ?? 0);
  const fluidCritical = Number(patient?.fluid_critical_count ?? 0);
  if (active === 0 && critical === 0 && fluidCount === 0 && fluidCritical === 0) {
    return <span className="font-mono text-[11px] text-muted-foreground">-</span>;
  }
  return (
    <div className="space-y-0.5">
      {fluidCount > 0 || fluidCritical > 0 ? (
        <Badge variant={fluidCritical > 0 ? 'destructive' : 'outline'} className="max-w-full whitespace-normal rounded-md px-1.5 text-[11px]">
          {fluidCritical > 0 && <AlertTriangle aria-hidden="true" />}
          {fluidCount > 0 ? `${fluidCount} fluid ${fluidCount === 1 ? 'condition' : 'conditions'}` : ''}
          {fluidCritical > 0 ? (fluidCount ? ' · critical balance' : 'Critical fluid balance') : ''}
        </Badge>
      ) : null}
      {critical > 0 ? (
        <Badge variant="outline" className={cn('max-w-full whitespace-normal px-1.5 text-[11px]', URGENCY_STYLES.critical)}>
          <AlertTriangle aria-hidden="true" />
          {critical} critical
        </Badge>
      ) : null}
      {active > critical ? (
        <p className="text-xs text-[var(--chronicle-amber-foreground)]">{active - critical} active</p>
      ) : null}
    </div>
  );
}

function DischargeCell({ patient }) {
  const count = getPatientDischargeCount(patient);
  const status = String(patient?.discharge_status ?? '').toLowerCase();

  if (!status && count === 0) {
    return <span className="font-mono text-[11px] text-muted-foreground">-</span>;
  }

  const styleClass = DISCHARGE_STATUS_STYLES[status] ?? 'border-border bg-muted text-foreground';
  return (
    <div className="space-y-0.5">
      <Badge variant="outline" className={cn('max-w-full whitespace-normal rounded-md px-1.5 text-[11px] capitalize', styleClass)}>
        {status || 'pending'}
      </Badge>
      {count > 0 ? (
        <p className="text-[11px] text-muted-foreground">{count} {count === 1 ? 'blocker' : 'blockers'}</p>
      ) : null}
    </div>
  );
}

function TaskCell({ patient }) {
  const total = getPatientTaskCount(patient);
  const overdue = getPatientOverdueTaskCount(patient);
  return (
    <div>
      <span className="font-mono text-sm text-foreground">{total}</span>
      {Number(overdue) > 0 ? (
        <p className="text-xs text-[var(--chronicle-rose-foreground)]">{overdue} overdue</p>
      ) : patient?.next_nursing_task_due_at ? (
        <p className="font-mono text-[11px] text-muted-foreground">{formatTime(patient.next_nursing_task_due_at)}</p>
      ) : null}
    </div>
  );
}

function MedicationCell({ patient }) {
  const due = getPatientDueMedicationCount(patient);
  if (due === 0) {
    return <span className="font-mono text-[11px] text-muted-foreground">-</span>;
  }
  return (
    <div>
      <span className="font-mono text-sm text-foreground">{due}</span>
      {patient?.next_due_medication_at ? (
        <p className="font-mono text-[11px] text-[var(--chronicle-amber-foreground)]">{formatTime(patient.next_due_medication_at)}</p>
      ) : null}
    </div>
  );
}

function StatusCell({ patient }) {
  const status = getPatientStatus(patient);
  const normalized = String(status).toLowerCase();
  const className = normalized.includes('discharge')
    ? URGENCY_STYLES.moderate
    : URGENCY_STYLES.stable;

  return (
    <Badge variant="outline" className={cn('max-w-full whitespace-normal rounded-md px-1.5 text-[11px] capitalize', className)}>
      {status}
    </Badge>
  );
}

function ResultCell({ patient }) {
  const count = getPatientResultCount(patient);
  const critical = Number(patient?.critical_unverified_result_count ?? 0);
  const pendingOrders = getPatientPendingLabOrderCount(patient);
  if (count === 0 && pendingOrders === 0 && critical === 0) {
    return <span className="font-mono text-[11px] text-muted-foreground">-</span>;
  }
  return (
    <div className="space-y-0.5">
      {count > 0 || critical > 0 ? (
        <Badge
          variant="outline"
          className={cn(
            'max-w-full whitespace-normal px-1.5 text-[11px]',
            critical > 0
              ? URGENCY_STYLES.critical
              : URGENCY_STYLES.info
          )}
        >
          {critical > 0 && <AlertTriangle aria-hidden="true" />}
          {critical > 0 ? `${critical} critical` : `${count} review`}
        </Badge>
      ) : null}
      {pendingOrders > 0 ? (
        <p className="text-[11px] text-muted-foreground">{pendingOrders} ordered</p>
      ) : null}
    </div>
  );
}

export function PatientRow({ patient, selected, onOpenDetail, isPreviousPage = false, rowIndex, measureRow }) {
  // The row opens a task drawer. Only its dedicated link goes to Chronicle.
  const chronicleIntent = useChronicleIntent(patient?.patient_id, !isPreviousPage, { patientAlias: true });
  const name = getPatientName(patient);
  const mrn = getPatientMrn(patient);
  const bed = getPatientBed(patient);
  const wardName = getPatientWardName(patient);
  const urgency = getPatientUrgency(patient);
  const lastEvent = patient?.last_event_at ?? patient?.updated_at ?? patient?.last_updated;
  const lastObs = patient?.last_vitals_recorded_at ?? patient?.last_obs_at;
  const isCritical = urgency === 'critical';
  const handleKeyDown = (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenDetail?.();
    }
  };

  return (
    <tr
      ref={measureRow}
      data-index={rowIndex}
      aria-rowindex={rowIndex == null ? undefined : rowIndex + 2}
      className={cn(
        'group cursor-pointer bg-card transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
        selected && 'bg-secondary'
      )}
      onClick={onOpenDetail}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      aria-label={`Open ward-board details for ${name}`}
    >
      <th
        scope="row"
        className={cn(
          'sticky left-0 z-[1] border-r border-b border-border bg-card px-2.5 py-1.5 text-left align-middle font-normal',
          isCritical && 'border-l-[3px] border-l-chronicle-rose pl-2',
          (urgency === 'urgent' || urgency === 'high') && 'border-l-[3px] border-l-chronicle-amber pl-2',
          selected && 'bg-secondary',
        )}
      >
        <p title={name} className="truncate font-display text-base leading-tight text-foreground">{name}</p>
        <p title={mrn} className="truncate font-mono text-[11px] text-muted-foreground">{mrn}</p>
        <div className="flex gap-1.5 font-mono text-[11px]">
          <span className="max-w-full shrink-0 truncate font-medium text-foreground">{bed ?? '—'}</span>
          {wardName && <span title={wardName} className="truncate text-muted-foreground">{wardName}</span>}
        </div>
      </th>

      <td className="px-2 py-1.5 align-middle">
        <StatusCell patient={patient} />
      </td>

      <td className="px-2 py-1.5 align-middle">
        <SafetyCell patient={patient} />
      </td>

      <td className="px-2 py-1.5 align-middle">
        <TaskCell patient={patient} />
      </td>

      <td className="px-2 py-1.5 align-middle">
        <MedicationCell patient={patient} />
      </td>

      <td className="px-2 py-1.5 align-middle">
        <ResultCell patient={patient} />
      </td>

      <td className="px-2 py-1.5 align-middle">
        <DischargeCell patient={patient} />
      </td>

      <td className="px-2 py-1.5 align-middle">
        <span className={cn('font-mono text-[11px]', lastObs ? 'text-foreground' : 'text-muted-foreground')}>
          {lastObs ? formatTimestamp(lastObs) : '—'}
        </span>
      </td>

      <td className="px-2 py-1.5 align-middle">
        <div className="flex items-center justify-between gap-1">
          <span className="font-mono text-[11px] text-muted-foreground">
            {lastEvent ? formatTimestamp(lastEvent) : '—'}
          </span>
          <Link
            {...chronicleIntent}
            to={patientChronicleHref(patient)}
            onClick={(e) => e.stopPropagation()}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-10"
            aria-label={`Open Chronicle for ${name}`}
          >
            <ExternalLink className="size-4" aria-hidden="true" />
          </Link>
          <ChevronRight
            className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', selected && 'text-[var(--chronicle-amber-foreground)]')}
            aria-hidden="true"
          />
        </div>
      </td>
    </tr>
  );
}

function RowSpacer({ height }) {
  if (!(height > 0)) return null;
  return (
    <tr aria-hidden="true">
      <td colSpan={9} className="p-0" style={{ height }} />
    </tr>
  );
}

export function PatientTable({ children, rowCount, paddingTop, paddingBottom }) {
  return (
    <table
      aria-label="Ward patients"
      aria-rowcount={rowCount + 1}
      className="w-full min-w-[calc(48rem+clamp(9rem,38cqw,12rem))] shrink-0 table-fixed border-separate border-spacing-0 text-left [&_td]:border-b [&_td]:border-border"
    >
      <colgroup>
        <col className="w-[clamp(9rem,38cqw,12rem)]" />
        <col className="w-24" />
        <col className="w-24" />
        <col className="w-20" />
        <col className="w-20" />
        <col className="w-24" />
        <col className="w-23" />
        <col className="w-24" />
        <col />
      </colgroup>
      <thead className="sticky top-0 z-10">
        <tr className="bg-muted">
          <th scope="col" className="sticky left-0 border-r border-border bg-muted px-3 py-2 text-xs font-medium text-muted-foreground">
            Patient / Bed
            <span className="ml-1 @[60rem]/rows:hidden" title="Scroll horizontally for more columns">↔</span>
          </th>
          {['Status', 'Safety', 'Tasks', 'Meds', 'Results', 'Discharge', 'Last Obs', 'Updated'].map((col) => (
            <th
              key={col}
              scope="col"
              className="px-2 py-2 text-xs font-medium text-muted-foreground"
            >
              {col}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <RowSpacer height={paddingTop} />
        {children}
        <RowSpacer height={paddingBottom} />
      </tbody>
    </table>
  );
}
