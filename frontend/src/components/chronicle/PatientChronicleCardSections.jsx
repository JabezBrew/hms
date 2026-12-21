import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Star from 'lucide-react/dist/esm/icons/star.js';
import StarOff from 'lucide-react/dist/esm/icons/star-off.js';
import UserPlus from 'lucide-react/dist/esm/icons/user-plus.js';
import UserMinus from 'lucide-react/dist/esm/icons/user-minus.js';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

export function PatientChronicleStatusRibbon({ status }) {
  return (
    <div className={cn(
      'status-ribbon',
      status === 'critical' && 'status-ribbon-critical',
      status === 'warning' && 'status-ribbon-warning',
      status === 'stable' && 'status-ribbon-stable'
    )} />
  );
}

export function PatientChronicleHeader({ displayName, demographics, status, allergies }) {
  return (
    <header className="mb-3 flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">
        <h3 className="font-display text-xl text-foreground sm:text-2xl">
          {displayName}
        </h3>
        <p className="mt-1 font-mono text-xs text-muted-foreground">
          {demographics}
        </p>
      </div>

      {(status === 'critical' || allergies.length > 0) && (
        <div className="flex flex-wrap gap-1">
          {status === 'critical' && (
            <span className="badge-chronicle-rose gap-1">
              <AlertTriangle className="size-4" aria-hidden="true" />
              CRITICAL
            </span>
          )}
          {allergies.length > 0 && (
            <span className="badge-chronicle-rose gap-1">
              <AlertTriangle className="size-4" aria-hidden="true" />
              Allergies
            </span>
          )}
        </div>
      )}
    </header>
  );
}

export function PatientChronicleSynopsis({ primaryDx, admissionDays, ward, attending }) {
  return (
    <dl className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2 [overflow-wrap:anywhere]">
      <div className="min-w-0">
        <dt className="mb-0.5 text-xs text-muted-foreground">
          Primary Dx
        </dt>
        <dd className="text-sm font-medium text-foreground">
          {primaryDx || <span className="text-muted-foreground">Not recorded</span>}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="mb-0.5 text-xs text-muted-foreground">
          Admitted
        </dt>
        <dd className="text-sm font-medium text-foreground">
          {admissionDays ? (
            `Day ${admissionDays}`
          ) : ward === 'Waiting List' ? (
            'Waiting List'
          ) : ward ? (
            'Inpatient'
          ) : (
            <span className="text-muted-foreground">Not Admitted</span>
          )}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="mb-0.5 text-xs text-muted-foreground">
          Attending
        </dt>
        <dd className="text-sm font-medium text-foreground">
          {attending || <span className="text-muted-foreground">Not assigned</span>}
        </dd>
      </div>
    </dl>
  );
}

const vitalFlags = new Map([
  ['critical', { text: 'Critical', tone: 'text-destructive' }],
  ['high', { text: 'High', tone: 'text-destructive' }],
  ['low', { text: 'Low', tone: 'text-[var(--chronicle-sky-foreground)]' }],
  ['warning', { text: 'Warning', tone: 'text-[var(--chronicle-amber-foreground)]' }],
]);

function VitalDisplay({ label, value, unit = '', trend, status }) {
  const trendIcon = trend === 'up' ? '↑' : trend === 'down' ? '↓' : '';
  const hasValue = value != null && value !== '';
  const flag = vitalFlags.get(status);

  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-mono text-sm tabular-nums text-foreground">
        {hasValue ? <>{value}{unit}</> : '—'} {trendIcon}
      </div>
      {flag && (
        <span className={cn('flex items-center gap-1 text-xs font-medium', flag.tone)}>
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          {flag.text}
        </span>
      )}
    </div>
  );
}

export function PatientChronicleVitals({ vitals }) {
  if (!vitals) return null;

  return (
    <div className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] gap-2 border-t border-border pt-3">
      <VitalDisplay
        label="TEMP"
        value={vitals.temperature}
        unit="°C"
        trend={vitals.temperature_trend}
        status={vitals.temperature_status}
      />
      <VitalDisplay
        label="BP"
        value={vitals.blood_pressure}
        trend={vitals.bp_trend}
        status={vitals.bp_status}
      />
      <VitalDisplay
        label="SpO2"
        value={vitals.spo2}
        unit="%"
        trend={vitals.spo2_trend}
        status={vitals.spo2_status}
      />
      <VitalDisplay
        label="HR"
        value={vitals.heart_rate}
        unit=" bpm"
        trend={vitals.hr_trend}
        status={vitals.hr_status}
      />
    </div>
  );
}

export function PatientChronicleFooter({ card, actions }) {
  const {
    isPinned,
    pendingOrders,
    isAdmitted,
  } = card;
  const {
    showMyPatientsActions,
    isInMyPatients,
    addToMyPatients,
    removeFromMyPatients,
    togglePin,
    viewRecord,
    startConsultation,
  } = actions;

  return (
    <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
      <div className="flex items-center gap-2 text-muted-foreground">
        {isPinned && (
          <span className="flex items-center gap-1 text-primary">
            <Star className="size-3 fill-current" aria-hidden="true" />
            <span className="text-xs">Pinned</span>
          </span>
        )}
        {!isPinned && pendingOrders > 0 && (
          <span className="text-xs tabular-nums">{pendingOrders} pending</span>
        )}
        {!isPinned && pendingOrders === 0 && (
          <span className="text-xs flex items-center gap-1">
            <Clock className="size-3" aria-hidden="true" />
            No pending items
          </span>
        )}
      </div>

      <div className="pointer-events-auto flex flex-wrap gap-2">
        {showMyPatientsActions && !isInMyPatients && addToMyPatients && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="pointer-coarse:h-10"
            onClick={addToMyPatients}
          >
            <UserPlus className="size-4" aria-hidden="true" />
            Add to List
          </Button>
        )}
        {showMyPatientsActions && isInMyPatients && (
          <>
            {togglePin && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={isPinned ? 'Unpin patient' : 'Pin patient'}
                className={cn('pointer-coarse:size-10', isPinned && 'text-primary')}
                onClick={togglePin}
              >
                {isPinned ? (
                  <StarOff className="size-4" aria-hidden="true" />
                ) : (
                  <Star className="size-4" aria-hidden="true" />
                )}
              </Button>
            )}
            {removeFromMyPatients && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove from My Patients"
                className="text-destructive hover:text-destructive pointer-coarse:size-10"
                onClick={removeFromMyPatients}
              >
                <UserMinus className="size-4" aria-hidden="true" />
              </Button>
            )}
          </>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-10"
          onClick={viewRecord}
        >
          View Record
        </Button>
        {startConsultation && !isAdmitted && (
          <Button
            type="button"
            size="sm"
            className="h-10"
            onClick={startConsultation}
          >
            Consult
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        )}
      </div>
    </footer>
  );
}
