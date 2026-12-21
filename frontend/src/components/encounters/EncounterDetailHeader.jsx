import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import Edit from 'lucide-react/dist/esm/icons/square-pen.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getEncounterPatientId } from './encounterDetailUtils';

function EncounterDetailActions({ actionState, encounterId, onCancel, onDischarge, onNavigate }) {
  return (
    <div className="flex flex-wrap gap-2">
      {actionState.canEdit && (
        <Button variant="outline" size="sm" onClick={() => onNavigate(`/encounters/${encounterId}/edit`)}>
          <Edit className="size-4" />
          Edit Encounter
        </Button>
      )}
      {actionState.canDischarge && (
        <Button variant="outline" size="sm" onClick={onDischarge}>
          <CheckCircle className="size-4" />
          Discharge
        </Button>
      )}
      {actionState.canCancel && (
        <Button
          variant="outline"
          size="sm"
          onClick={onCancel}
          className="text-destructive hover:text-destructive hover:bg-destructive/10"
        >
          <XCircle className="size-4" />
          Cancel
        </Button>
      )}
    </div>
  );
}

export function EncounterDetailHeader({
  actionState,
  encounter,
  encounterId,
  onCancel,
  onDischarge,
  onNavigate,
  statusConfig,
  typeConfig,
}) {
  const StatusIcon = statusConfig.icon;
  const patientId = getEncounterPatientId(encounter);

  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto max-w-5xl space-y-3 px-4 pb-5 pt-2 sm:px-6">
        <Button variant="ghost" size="sm" onClick={() => onNavigate('/encounters')} className="-ml-2">
          <ChevronLeft className="size-4" />
          Encounters
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl tracking-tight sm:text-3xl">{typeConfig.label}</h1>
              <span className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
                statusConfig.badgeClass
              )}>
                <StatusIcon className="size-3" />
                {statusConfig.label}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
              {patientId && encounter.patient_name ? (
                <Link to={`/patients/${patientId}`} className="inline-flex items-center gap-2 font-medium text-primary hover:underline">
                  <User className="size-4 shrink-0" />
                  {encounter.patient_name}
                </Link>
              ) : (
                <span>{encounter.patient_name || 'Patient name unavailable'}</span>
              )}
              {encounter.patient_mrn && <span className="font-mono text-sm text-muted-foreground">MRN {encounter.patient_mrn}</span>}
            </div>
          </div>
          <EncounterDetailActions
            actionState={actionState}
            encounterId={encounterId}
            onCancel={onCancel}
            onDischarge={onDischarge}
            onNavigate={onNavigate}
          />
        </div>
        {actionState.dischargeHandledByAdmissionWorkflow && (
          <p className="rounded-lg border bg-muted/50 px-3 py-2 text-sm">
            Manage inpatient care and discharge through the admission.
          </p>
        )}
      </div>
    </header>
  );
}
