import Clock from 'lucide-react/dist/esm/icons/clock.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import formatDistanceToNow from 'date-fns/formatDistanceToNow';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canManageAppointments } from '@/features/appointments/access';
import { patientAliasOpensChronicle } from '@/features/patients/chronicleAccess';
import { userHasCapability } from '@/shared/lib/access';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { useWaitingRoom, useVisitActions } from '@/hooks/useVisitQueries';
import { waitingRoomGroups } from '@/features/clinics/waitingRoomGroups';
import { Skeleton } from '@/components/ui/skeleton';
import { useChronicleIntent } from '@/features/patients/hooks/useChronicleIntent';
import CheckoutDialog from './CheckoutDialog';

function getVisitPatientId(visit) {
  return visit?.patient_id || visit?.patientId || null;
}

function VisitPatientButton({ visit, onPatientClick, canOpenChart, canOpenProfile }) {
  const navigate = useNavigate();
  const target = getVisitPatientId(visit) || visit.patient;
  const patientId = typeof target === 'string' && target ? target : null;
  const intent = useChronicleIntent(patientId, Boolean(patientId && canOpenChart && !onPatientClick), { patientAlias: true });
  const label = <>{visit.queue_number != null ? `#${visit.queue_number} ` : ''}{visit.patient_name}</>;
  if (!onPatientClick && (!patientId || (!canOpenChart && !canOpenProfile))) {
    return <span className="font-medium [overflow-wrap:anywhere]">{label}</span>;
  }
  const open = () => {
    if (onPatientClick) return onPatientClick(visit);
    if (!canOpenChart) return navigate(`/patients/${encodeURIComponent(patientId)}/profile`);
    const query = visit.encounter_id ? `?${new URLSearchParams({ visit: visit.encounter_id })}` : '';
    navigate(`/patients/${encodeURIComponent(patientId)}${query}`);
  };

  return (
    <button
      type="button"
      className="rounded-sm text-left font-medium [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      onClick={open}
      {...intent}
    >
      {label}
    </button>
  );
}

function getVisitActionId(visit) {
  return visit?.visit_id || visit?.id || visit?.encounter_id || null;
}

function patientChronicleActionPath(visit, action) {
  const patientId = getVisitPatientId(visit);
  if (!patientId) return null;

  const params = new URLSearchParams({ action });
  if (visit?.encounter_id) params.set('visit', visit.encounter_id);

  return `/patients/${encodeURIComponent(patientId)}?${params.toString()}`;
}

/**
 * WaitingRoomQueue - Displays clinic waiting room with patient queue
 *
 * @param {Object} props
 * @param {string} props.clinicId - Clinic UUID to show queue for
 * @param {boolean} props.showActions - Show action buttons (default: true)
 * @param {Function} props.onPatientClick - Callback when patient name clicked
 * @param {string} props.targetVisitId - Visit UUID to highlight from route targets
 */
export function WaitingRoomQueue({
  clinicId,
  ...props
}) {
  const { data, isLoading, error } = useWaitingRoom(clinicId);
  const groups = useMemo(() => waitingRoomGroups(data), [data]);
  return <WaitingRoomQueueContent {...props} groups={groups} isLoading={isLoading} error={error} />;
}

export function WaitingRoomQueueContent({
  groups,
  isLoading,
  error,
  showActions = true,
  onPatientClick,
  targetVisitId = null,
}) {
  const navigate = useNavigate();
  const { callPatient, startConsultation, markNoShow } = useVisitActions();
  const [checkoutEncounterId, setCheckoutEncounterId] = useState(null);

  const { user } = useAuth();
  const rust = isRustV2ApiMode();
  const canManageQueue = !rust || canManageAppointments(user);
  const canChart = !rust || patientAliasOpensChronicle(user);
  const canOpenProfile = rust && canAccessPath(user, '/patients/:id/profile');
  const canStartConsultation = !rust || (canChart && userHasCapability(user, 'encounter.manage'));
  const canRecordVitals = !rust || (canChart && user?.accessContext?.features?.includes('nursing') && userHasCapability(user, 'nursing.task.manage'));
  const canAddNote = !rust || (canChart && user?.accessContext?.features?.includes('encounters') && userHasCapability(user, 'clinical_documentation.manage'));
  const { waiting, called, readyCheckout } = groups;

  const getClinicalActions = (visit) => {
    const vitalsPath = patientChronicleActionPath(visit, 'vitals');
    const notePath = patientChronicleActionPath(visit, 'add_note');

    return [
      canRecordVitals && {
        label: 'Record Vitals',
        variant: 'outline',
        onClick: () => vitalsPath && navigate(vitalsPath),
        disabled: !vitalsPath,
      },
      canAddNote && {
        label: 'Add Note',
        variant: 'outline',
        onClick: () => notePath && navigate(notePath),
        disabled: !notePath,
      },
    ];
  };

  const getActions = (visit) => {
    if (!showActions) return [];

    if (visit.visit_status === 'waiting') {
      return [
        ...getClinicalActions(visit),
        canManageQueue && {
          label: 'Room Patient',
          variant: 'default',
          onClick: () => callPatient.mutate(getVisitActionId(visit)),
          disabled: callPatient.isPending || !getVisitActionId(visit),
        },
        canManageQueue && {
          label: 'No Show',
          variant: 'outline',
          onClick: () => markNoShow.mutate(getVisitActionId(visit)),
          disabled: markNoShow.isPending || !getVisitActionId(visit),
        },
      ];
    }

    if (visit.visit_status === 'called') {
      return [
        ...getClinicalActions(visit),
        canStartConsultation && {
          label: 'Start Consultation',
          variant: 'default',
          onClick: () => startConsultation.mutate(getVisitActionId(visit)),
          disabled: startConsultation.isPending || !getVisitActionId(visit),
        },
        canManageQueue && {
          label: 'No Show',
          variant: 'outline',
          onClick: () => markNoShow.mutate(getVisitActionId(visit)),
          disabled: markNoShow.isPending || !getVisitActionId(visit),
        },
      ];
    }

    if (visit.visit_status === 'ready_checkout') {
      return [
        ...getClinicalActions(visit),
        canManageQueue && {
          label: 'Checkout',
          variant: 'default',
          onClick: () => setCheckoutEncounterId(getVisitActionId(visit)),
          disabled: !getVisitActionId(visit),
        },
      ];
    }

    return [];
  };

  const isTargetVisit = (visit) => {
    if (!targetVisitId) return false;
    return [visit?.id, visit?.visit_id, visit?.encounter_id].some((candidate) => candidate === targetVisitId);
  };

  const targetVisitClassName = (visit) => (
    isTargetVisit(visit)
      ? 'ring-2 ring-primary/50 border-primary/50 bg-primary/5'
      : undefined
  );

  if (isLoading) {
    return (
      <div className="space-y-4">
        {[...Array(3)].map((_, i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4">
        <p className="text-sm text-rose-800 dark:text-rose-200">Failed to load waiting room: {error.message}</p>
      </div>
    );
  }

  if (groups.total === 0) {
    return (
      <div className="text-center py-12 rounded-xl border border-border bg-card/50">
        <User className="size-12 text-muted-foreground mx-auto mb-3" />
        <p className="text-muted-foreground">No patients in waiting room</p>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-4">
        {[
          { label: 'Ready for checkout', visits: readyCheckout, timestamp: 'consultation_ended_at', event: 'Finished' },
          { label: 'Called', visits: called, timestamp: 'called_at', event: 'Called' },
          { label: 'Waiting', visits: waiting },
        ].map(({ label, visits, timestamp, event }) => visits.length > 0 && (
          <section key={label} className="rounded-lg border bg-card">
            <h2 className="border-b bg-muted/30 px-3 py-2 font-heading text-sm font-semibold">
              {label} ({visits.length})
            </h2>
            <div className="divide-y">
              {visits.map((visit) => {
                const code = visit.patient_mrn || visit.patient_code || visit.patient_identifier;
                const actions = getActions(visit).filter(Boolean);
                return (
                  <article
                    key={getVisitActionId(visit)}
                    aria-label={visit.patient_name}
                    className={cn('flex flex-wrap items-center justify-between gap-3 p-3', targetVisitClassName(visit))}
                    data-omni-target={isTargetVisit(visit) ? 'true' : undefined}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <VisitPatientButton visit={visit} onPatientClick={onPatientClick} canOpenChart={canChart} canOpenProfile={canOpenProfile} />
                        {code && <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{code}</span>}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {visit.checked_in_at && (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="size-3.5" aria-hidden="true" />
                            Checked in {formatDistanceToNow(new Date(visit.checked_in_at), { addSuffix: true })}
                          </span>
                        )}
                        {timestamp && visit[timestamp] && (
                          <span>{event} {formatDistanceToNow(new Date(visit[timestamp]), { addSuffix: true })}</span>
                        )}
                      </div>
                    </div>
                    {actions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        {actions.map(({ label: name, ...props }) => (
                          <Button key={name} type="button" size="sm" {...props}>{name}</Button>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <CheckoutDialog
        open={Boolean(checkoutEncounterId)}
        onClose={() => setCheckoutEncounterId(null)}
        encounterId={checkoutEncounterId}
        onSuccess={() => setCheckoutEncounterId(null)}
      />
    </>
  );
}
