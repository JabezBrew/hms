import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import MapPin from 'lucide-react/dist/esm/icons/map-pin.js';
import Phone from 'lucide-react/dist/esm/icons/phone.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import Pill from 'lucide-react/dist/esm/icons/pill.js';
import MoreHorizontal from 'lucide-react/dist/esm/icons/ellipsis.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import Droplets from 'lucide-react/dist/esm/icons/droplets.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Download from 'lucide-react/dist/esm/icons/download.js';
import LogOut from 'lucide-react/dist/esm/icons/log-out.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import Sparkles from 'lucide-react/dist/esm/icons/sparkles.js';
import FlaskConical from 'lucide-react/dist/esm/icons/flask-conical.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import Printer from 'lucide-react/dist/esm/icons/printer.js';
import Bed from 'lucide-react/dist/esm/icons/bed.js';
import ArrowLeftRight from 'lucide-react/dist/esm/icons/arrow-left-right.js';
import ClipboardCheck from 'lucide-react/dist/esm/icons/clipboard-check.js';

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { VisitStatusBadge } from "@/components/visits/VisitStatusBadge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function getAllergyLabel(allergy) {
  if (typeof allergy === 'string') {
    return allergy;
  }
  return allergy.name || allergy.allergen_name || allergy.substance || allergy.allergen;
}

function PatientStatusHeading({ displayName, status, compact, children }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {status === 'critical' && (
        <span className="badge-chronicle-rose gap-1">
          <AlertTriangle className="size-4" aria-hidden="true" />
          CRITICAL
        </span>
      )}
      <h1 className={cn("min-w-0 [overflow-wrap:anywhere] font-display text-foreground tracking-tight", compact ? "text-2xl sm:text-3xl" : "text-4xl md:text-5xl")}>
        {displayName}
      </h1>
      {children}
    </div>
  );
}

function PatientDemographics({
  compact,
  activeAdmission,
  activeVisit,
  age,
  dob,
  gender,
  insurance,
  location,
  mrn,
  referenceOnly,
  onManageInsurance,
  onStartDischarge,
  phone,
}) {
  const demographics = [Number.isFinite(age) && age >= 0 && `${age} yrs`, gender].filter(Boolean).join(' · ');
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center text-muted-foreground", compact ? "gap-x-3 gap-y-1" : "gap-x-6 gap-y-2")}>
      <span className="min-w-0 [overflow-wrap:anywhere] font-mono text-sm">
        MRN: <span className="text-foreground">{mrn}</span>
      </span>

      {demographics && <span className="font-mono text-sm">{demographics}</span>}

      {dob && (
        <span className="flex items-center gap-1.5 font-mono text-sm">
          <Calendar className="size-3.5" aria-hidden="true" />
          DOB: {dob}
        </span>
      )}

      {phone && (
        <span className="flex min-w-0 items-center gap-1.5 font-mono text-sm [overflow-wrap:anywhere]">
          <Phone className="size-3.5" aria-hidden="true" />
          {phone}
        </span>
      )}

      {location && (
        <span className="flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere] font-mono text-sm">
          <MapPin className="size-3.5" aria-hidden="true" />
          {location}
        </span>
      )}

      {activeAdmission && onStartDischarge && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onStartDischarge}
          className="text-destructive hover:text-destructive pointer-coarse:h-10"
        >
          <LogOut className="size-4" aria-hidden="true" />
          Discharge
        </Button>
      )}

      {activeVisit && (
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 font-mono text-sm text-muted-foreground">
            <Users className="size-3.5" aria-hidden="true" />
            #{activeVisit.queue_number}
          </span>
          <VisitStatusBadge status={activeVisit.visit_status} size="sm" />
        </div>
      )}

      {onManageInsurance && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={referenceOnly}
          onClick={onManageInsurance}
          className="h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere] pointer-coarse:min-h-10"
        >
          <Shield className="size-3.5" aria-hidden="true" />
          {insurance.length > 0 ? (
            <span>
              {insurance[0]?.plan_name || 'Insured'}
              {insurance.length > 1 && ` +${insurance.length - 1}`}
            </span>
          ) : (
            <span>{compact ? 'Insurance' : 'No Insurance'}</span>
          )}
        </Button>
      )}
    </div>
  );
}

function AllergyWarnings({ allergies, compact }) {
  if (allergies.length === 0) {
    return compact ? <span className="text-sm text-muted-foreground">No allergies listed</span> : null;
  }

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-lg bg-destructive/5 px-2.5 py-1.5 text-sm font-medium text-destructive">
      <AlertTriangle className="size-4 text-destructive shrink-0" aria-hidden="true" />
      <span className="text-sm font-medium text-destructive">
        Allergies:
      </span>
      <ul className="flex min-w-0 max-w-full flex-wrap gap-x-3 gap-y-1">
        {allergies.map((allergy) => {
          const label = getAllergyLabel(allergy);
          const key = typeof allergy === 'string'
            ? allergy
            : allergy.id || allergy.uuid || allergy.code || label;

          return (
            <li key={key} className="min-w-0 [overflow-wrap:anywhere]">
              {label || 'Unspecified allergen'}
              {typeof allergy === 'object' && allergy.severity && <span> ({allergy.severity})</span>}
              {compact && allergy.reaction && <span> · {allergy.reaction}</span>}
              {compact && allergy.status && allergy.status !== 'active' && <span> · {allergy.status}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// The parent supplies only authorized callbacks. Ordering never grants an action.
const chartActions = {
  note: { label: 'Add Note', icon: FileText, handler: 'onAddNote', onboarding: 'chronicle-add-note' },
  prescription: { label: 'Prescribe', icon: Pill, handler: 'onPrescribe', onboarding: 'chronicle-prescribe' },
  labs: { label: 'Order Labs', icon: FlaskConical, handler: 'onOrderLabs' },
  configuredCharts: { label: 'Monitoring charts', handler: 'onOpenCharts' },
  vitals: { label: 'Record Vitals', icon: Activity, handler: 'onRecordVitals' },
  treatmentSheet: { label: 'MAR / Treatment Sheet', icon: ClipboardList, handler: 'onViewTreatmentSheet' },
  fluids: { label: 'Fluids', icon: Droplets, handler: 'onRecordFluids' },
  handover: { label: 'Patient handover', icon: ArrowLeftRight, handler: 'onViewPatientHandover' },
};
const clinicianActions = {
  primary: ['note', 'prescription', 'labs', 'configuredCharts'],
  secondary: ['vitals', 'treatmentSheet', 'fluids', 'handover'],
};
const nursingActions = {
  primary: ['vitals', 'treatmentSheet', 'note', 'fluids'],
  secondary: ['handover', 'configuredCharts', 'prescription', 'labs'],
};

function ChartActions({ ids, actions, prefetchAction, menu = false }) {
  return ids.map((id, index) => {
    const { label, icon: Icon, handler, onboarding } = chartActions[id];
    const props = {
      onClick: actions[handler],
      onPointerEnter: () => prefetchAction(id),
      onFocus: () => prefetchAction(id),
      'data-onboarding': onboarding,
    };
    return menu ? (
      <DropdownMenuItem key={id} {...props}>
        {Icon && <Icon className="size-4 text-muted-foreground" aria-hidden="true" />}
        {label}
      </DropdownMenuItem>
    ) : (
      <Button key={id} {...props} type="button" variant={index === 0 ? 'default' : 'outline'} size="sm" className="h-10">
        {Icon && <Icon className="size-3.5" aria-hidden="true" />}
        {label}
      </Button>
    );
  });
}

function TemplatePreviewMenuAction({ onClick }) {
  if (!onClick) return null;
  return (
    <DropdownMenuItem onClick={onClick}>
      <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
      Preview note template
    </DropdownMenuItem>
  );
}

function AdmissionMenuActions({ actions }) {
  return <>
        {actions.onViewAdmissionFollowUp && (
          <DropdownMenuItem onClick={actions.onViewAdmissionFollowUp}>
            <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden="true" />
            Admission follow-up
          </DropdownMenuItem>
        )}
        {actions.onMoveAdmission && (
          <DropdownMenuItem onClick={actions.onMoveAdmission}>
            <Bed className="size-4 text-muted-foreground" aria-hidden="true" />
            Move admission bed
          </DropdownMenuItem>
        )}
        {actions.onViewMedicationCourses && (
          <DropdownMenuItem onClick={actions.onViewMedicationCourses}>
            <Pill className="size-4 text-muted-foreground" aria-hidden="true" />
            Medication courses
          </DropdownMenuItem>
        )}
  </>;
}

function MoreActionsMenu({ actions, prefetchAction, secondary }) {
  const printSummary = actions.onPrintSummary;
  const hasClinicalActions = secondary.length > 0 || actions.onAskChronicle || actions.onRequestConsult
    || actions.onViewMedicationHistory || actions.onScheduleFollowUp
    || actions.onOpenBoard || actions.onPreviewNoteTemplate || actions.onViewAdmissionFollowUp
    || actions.onMoveAdmission || actions.onViewMedicationCourses;
  const hasRecordActions = printSummary || actions.onPatientConsent || actions.onShareRecord || actions.onReceiveRecord;
  if (!hasClinicalActions && !hasRecordActions) return null;

  function prefetchMenuActions() {
    if (actions.onRequestConsult) prefetchAction('referral');
    if (actions.onViewMedicationHistory) prefetchAction('medicationHistory');
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-10"
          aria-label="More actions"
          data-onboarding="chronicle-more-actions"
          onPointerEnter={prefetchMenuActions}
          onFocus={prefetchMenuActions}
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="pointer-coarse:[&_[role=menuitem]]:min-h-10">
        <ChartActions menu ids={secondary} actions={actions} prefetchAction={prefetchAction} />
        {actions.onAskChronicle && (
          <DropdownMenuItem
            onClick={actions.onAskChronicle}
            onPointerEnter={() => prefetchAction('copilot')}
            onFocus={() => prefetchAction('copilot')}
            className="text-primary focus:bg-secondary/70"
          >
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            Ask Chronicle
          </DropdownMenuItem>
        )}
        {actions.onRequestConsult && (<DropdownMenuItem
          onClick={actions.onRequestConsult}
          onPointerEnter={() => prefetchAction('referral')}
          onFocus={() => prefetchAction('referral')}
        >
          <Stethoscope className="size-4 text-muted-foreground" aria-hidden="true" />
          Request Consult
        </DropdownMenuItem>)}
        {actions.onViewMedicationHistory && (
          <DropdownMenuItem
            onClick={actions.onViewMedicationHistory}
            onPointerEnter={() => prefetchAction('medicationHistory')}
            onFocus={() => prefetchAction('medicationHistory')}
          >
            <Pill className="size-4 text-muted-foreground" aria-hidden="true" />
            Medication History
          </DropdownMenuItem>
        )}
        {actions.onScheduleFollowUp && (
          <DropdownMenuItem onClick={actions.onScheduleFollowUp}>
            <Calendar className="size-4 text-muted-foreground" aria-hidden="true" />
            Schedule Follow-up
          </DropdownMenuItem>
        )}
        {actions.onOpenBoard && (
          <DropdownMenuItem onClick={actions.onOpenBoard}>
            <ClipboardList className="size-4 text-muted-foreground" aria-hidden="true" />
            Open Ward Board
          </DropdownMenuItem>
        )}
        <TemplatePreviewMenuAction onClick={actions.onPreviewNoteTemplate} />
        <AdmissionMenuActions actions={actions} />
        {hasClinicalActions && hasRecordActions && <DropdownMenuSeparator />}
        {printSummary && (
          <DropdownMenuItem onClick={printSummary}>
            <Printer className="size-4 text-muted-foreground" aria-hidden="true" />
            Print Summary
          </DropdownMenuItem>
        )}
        {actions.onPatientConsent && (
          <DropdownMenuItem onClick={actions.onPatientConsent}>
            <Shield className="size-4 text-muted-foreground" aria-hidden="true" />
            Patient consent
          </DropdownMenuItem>
        )}
        {actions.onShareRecord && (
          <DropdownMenuItem
            onClick={actions.onShareRecord}
            onPointerEnter={() => prefetchAction('crossFacility')}
            onFocus={() => prefetchAction('crossFacility')}
          >
            <Shield className="size-4 text-muted-foreground" aria-hidden="true" />
            Share Record
          </DropdownMenuItem>
        )}
        {actions.onReceiveRecord && (
          <DropdownMenuItem
            onClick={actions.onReceiveRecord}
            onPointerEnter={() => prefetchAction('receiveRecord')}
            onFocus={() => prefetchAction('receiveRecord')}
          >
            <Download className="size-4 text-muted-foreground" aria-hidden="true" />
            Receive Record
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PatientActions({ actions, activeAdmission, prefetchAction, compact, referenceOnly, nursingFirst }) {
  const order = nursingFirst ? nursingActions : clinicianActions;
  const available = id => typeof actions[chartActions[id].handler] === 'function'
    && (id !== 'treatmentSheet' || Boolean(activeAdmission));
  return (
    <div hidden={referenceOnly} className={cn("flex min-w-0 flex-wrap items-center gap-1.5", referenceOnly && "hidden", !compact && "xl:max-w-[32rem] xl:justify-end")}>
      <ChartActions ids={order.primary.filter(available)} actions={actions} prefetchAction={prefetchAction} />
      <MoreActionsMenu secondary={order.secondary.filter(available)} actions={actions} prefetchAction={prefetchAction} />
    </div>
  );
}

export function PatientIdentityHeroLayout({
  nursingFirst,
  referenceOnly,
  accessControls,
  actions,
  className,
  compact,
  clinicalContext,
  patientSummary,
  prefetchAction,
}) {
  if (compact) {
    return (
      <header className={cn('min-w-0 space-y-2 border-b bg-card px-3 py-2.5 sm:px-4', className)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <PatientStatusHeading compact {...patientSummary}>{accessControls}</PatientStatusHeading>
          <AllergyWarnings compact allergies={patientSummary.allergies} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <PatientDemographics compact referenceOnly={referenceOnly} {...patientSummary} {...clinicalContext} onManageInsurance={actions.onManageInsurance} />
          <PatientActions compact nursingFirst={nursingFirst} referenceOnly={referenceOnly} actions={actions} activeAdmission={clinicalContext.activeAdmission} prefetchAction={prefetchAction} />
        </div>
      </header>
    );
  }
  return (
    <header className={cn(
      "relative max-w-full overflow-hidden bg-card border-b border-border",
      "px-4 py-6 mb-6 sm:px-6 sm:py-8",
      className
    )}>
      <div className="relative flex min-w-0 flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0 space-y-4">
          <PatientStatusHeading
            displayName={patientSummary.displayName}
            status={patientSummary.status}
          />

          <PatientDemographics
            activeAdmission={clinicalContext.activeAdmission}
            activeVisit={clinicalContext.activeVisit}
            age={patientSummary.age}
            dob={patientSummary.dob}
            gender={patientSummary.gender}
            insurance={clinicalContext.insurance}
            location={patientSummary.location}
            mrn={patientSummary.mrn}
            onManageInsurance={actions.onManageInsurance}
            onStartDischarge={actions.onStartDischarge}
            phone={patientSummary.phone}
          />

          <AllergyWarnings allergies={patientSummary.allergies} />
        </div>

        <PatientActions
          nursingFirst={nursingFirst}
          referenceOnly={referenceOnly}
          actions={actions}
          activeAdmission={clinicalContext.activeAdmission}
          prefetchAction={prefetchAction}
        />
      </div>
    </header>
  );
}
