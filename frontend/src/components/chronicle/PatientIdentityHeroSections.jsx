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
    <div className="flex min-w-0 flex-wrap items-center gap-4">
      {status === 'critical' && (
        <span className="badge-chronicle-rose flex items-center gap-1">
          <AlertTriangle className="size-3" />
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
          <Calendar className="size-3.5" />
          DOB: {dob}
        </span>
      )}

      {phone && (
        <span className="flex min-w-0 items-center gap-1.5 font-mono text-sm [overflow-wrap:anywhere]">
          <Phone className="size-3.5" />
          {phone}
        </span>
      )}

      {location && (
        <span className="flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere] font-mono text-sm">
          <MapPin className="size-3.5" />
          {location}
        </span>
      )}

      {activeAdmission && onStartDischarge && (
        <button
          type="button"
          onClick={onStartDischarge}
          className="flex items-center gap-1.5 font-mono text-sm px-2 py-0.5 rounded-md transition-colors hover:bg-muted cursor-pointer border text-rose-600 border-rose-300 bg-rose-50 dark:text-rose-400 dark:border-rose-700 dark:bg-rose-950"
        >
          <LogOut className="size-3.5" />
          Discharge
        </button>
      )}

      {activeVisit && (
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 font-mono text-sm text-muted-foreground">
            <Users className="size-3.5" />
            #{activeVisit.queue_number}
          </span>
          <VisitStatusBadge status={activeVisit.visit_status} size="sm" />
        </div>
      )}

      {onManageInsurance && (
        <button
          type="button"
          onClick={onManageInsurance}
          className={cn(
            "inline-flex min-w-0 items-center gap-1.5 text-xs font-medium [overflow-wrap:anywhere] px-2.5 py-0.5 rounded-full transition-colors",
            "hover:bg-accent cursor-pointer border",
            compact ? "border-border bg-card text-foreground" : insurance.length > 0
              ? "text-[var(--chronicle-sky-foreground)] border-[var(--chronicle-sky-border)] bg-[var(--chronicle-sky-bg)]"
              : "text-[var(--chronicle-amber-foreground)] border-[var(--chronicle-amber-border)] bg-[var(--chronicle-amber-bg)]"
          )}
        >
          <Shield className="size-3.5" />
          {insurance.length > 0 ? (
            <span>
              {insurance[0]?.plan_name || 'Insured'}
              {insurance.length > 1 && ` +${insurance.length - 1}`}
            </span>
          ) : (
            <span>{compact ? 'Insurance' : 'No Insurance'}</span>
          )}
        </button>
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
      <AlertTriangle className="size-4 text-destructive shrink-0" />
      <span className="text-sm font-medium text-destructive">
        Allergies:
      </span>
      <div className="flex flex-wrap gap-2">
        {allergies.map((allergy) => {
          const label = getAllergyLabel(allergy);
          const key = typeof allergy === 'string'
            ? allergy
            : allergy.id || allergy.uuid || allergy.code || label;

          return (
            <span
              key={key}
              className="[overflow-wrap:anywhere]"
            >
              {label || 'Unspecified allergen'}
              {typeof allergy === 'object' && allergy.severity && <span> ({allergy.severity})</span>}
              {compact && allergy.reaction && <span> · {allergy.reaction}</span>}
              {compact && allergy.status && allergy.status !== 'active' && <span> · {allergy.status}</span>}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function PrimaryActions({ actions, activeAdmission, prefetchAction, compact }) {
  return (
    <>
      {actions.onAddNote && (
      <Button
        variant={compact ? 'default' : 'outline'}
        size="sm"
        className="text-[13px]"
        data-onboarding="chronicle-add-note"
        onClick={actions.onAddNote}
        onPointerEnter={() => prefetchAction('note')}
        onFocus={() => prefetchAction('note')}
      >
        <FileText className="size-3.5" />
        Add Note
      </Button>
      )}

      {actions.onRecordVitals && (
      <Button
        variant="outline"
        size="sm"
        className="text-[13px]"
        onClick={actions.onRecordVitals}
        onPointerEnter={() => prefetchAction('vitals')}
        onFocus={() => prefetchAction('vitals')}
      >
        <Activity className="size-3.5" />
        Vitals
      </Button>
      )}

      {actions.onPrescribe && (
      <Button
        variant="outline"
        size="sm"
        className="text-[13px]"
        data-onboarding="chronicle-prescribe"
        onClick={actions.onPrescribe}
        onPointerEnter={() => prefetchAction('prescription')}
        onFocus={() => prefetchAction('prescription')}
      >
        <Pill className="size-3.5" />
        Prescribe
      </Button>
      )}

      {actions.onOrderLabs && (
        <Button
          variant="outline"
          size="sm"
          className="text-[13px]"
          onClick={actions.onOrderLabs}
          onPointerEnter={() => prefetchAction('labs')}
          onFocus={() => prefetchAction('labs')}
        >
          <FlaskConical className="size-3.5" />
          Order Labs
        </Button>
      )}

      {compact && actions.onOpenCharts && (
        <Button type="button" variant="outline" size="sm" onClick={actions.onOpenCharts}>
          Monitoring charts
        </Button>
      )}
      {activeAdmission && actions.onViewTreatmentSheet && (
        <Button
          variant="outline"
          size="sm"
          className="text-[13px]"
          onClick={actions.onViewTreatmentSheet}
        >
          <ClipboardList className="size-3.5" />
          Treatment Sheet
        </Button>
      )}
    </>
  );
}

function TemplatePreviewMenuAction({ onClick }) {
  if (!onClick) return null;
  return (
    <DropdownMenuItem onClick={onClick}>
      <FileText className="size-4 mr-2 text-muted-foreground" />
      Preview note template
    </DropdownMenuItem>
  );
}

function AdmissionMenuActions({ actions }) {
  return <>
        {actions.onViewAdmissionFollowUp && (
          <DropdownMenuItem onClick={actions.onViewAdmissionFollowUp}>
            <ClipboardCheck className="size-4 mr-2 text-muted-foreground" />
            Admission follow-up
          </DropdownMenuItem>
        )}
        {actions.onMoveAdmission && (
          <DropdownMenuItem onClick={actions.onMoveAdmission}>
            <Bed className="size-4 mr-2 text-muted-foreground" />
            Move admission bed
          </DropdownMenuItem>
        )}
        {actions.onViewMedicationCourses && (
          <DropdownMenuItem onClick={actions.onViewMedicationCourses}>
            <Pill className="size-4 mr-2 text-muted-foreground" />
            Medication courses
          </DropdownMenuItem>
        )}
        {actions.onViewPatientHandover && (
          <DropdownMenuItem onClick={actions.onViewPatientHandover}>
            <ArrowLeftRight className="size-4 mr-2 text-muted-foreground" />
            Patient handover
          </DropdownMenuItem>
        )}
  </>;
}

function MoreActionsMenu({ actions, prefetchAction }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label="More actions"
          data-onboarding="chronicle-more-actions"
          onPointerEnter={() => {
            prefetchAction('labs');
            prefetchAction('referral');
            prefetchAction('medicationHistory');
          }}
          onFocus={() => {
            prefetchAction('labs');
            prefetchAction('referral');
            prefetchAction('medicationHistory');
          }}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.onAskChronicle && (
          <DropdownMenuItem
            onClick={actions.onAskChronicle}
            onPointerEnter={() => prefetchAction('copilot')}
            onFocus={() => prefetchAction('copilot')}
            className="text-primary focus:bg-secondary/70"
          >
            <Sparkles className="size-4 mr-2 text-primary" />
            Ask Chronicle
          </DropdownMenuItem>
        )}
        {actions.onOrderLabs && (<DropdownMenuItem
          onClick={actions.onOrderLabs}
          onPointerEnter={() => prefetchAction('labs')}
          onFocus={() => prefetchAction('labs')}
        >
          <FlaskConical className="size-4 mr-2 text-muted-foreground" />
          Order Labs
        </DropdownMenuItem>)}
        {actions.onRequestConsult && (<DropdownMenuItem
          onClick={actions.onRequestConsult}
          onPointerEnter={() => prefetchAction('referral')}
          onFocus={() => prefetchAction('referral')}
        >
          <Stethoscope className="size-4 mr-2 text-muted-foreground" />
          Request Consult
        </DropdownMenuItem>)}
        {actions.onViewMedicationHistory && (
          <DropdownMenuItem
            onClick={actions.onViewMedicationHistory}
            onPointerEnter={() => prefetchAction('medicationHistory')}
            onFocus={() => prefetchAction('medicationHistory')}
          >
            <Pill className="size-4 mr-2 text-muted-foreground" />
            Medication History
          </DropdownMenuItem>
        )}
        {actions.onScheduleFollowUp && (
          <DropdownMenuItem onClick={actions.onScheduleFollowUp}>
            <Calendar className="size-4 mr-2 text-muted-foreground" />
            Schedule Follow-up
          </DropdownMenuItem>
        )}
        {actions.onRecordFluids && (
          <DropdownMenuItem
            onClick={actions.onRecordFluids}
            onPointerEnter={() => prefetchAction('fluids')}
            onFocus={() => prefetchAction('fluids')}
          >
            <Droplets className="size-4 mr-2 text-muted-foreground" />
            Fluid Balance
          </DropdownMenuItem>
        )}
        {actions.onOpenBoard && (
          <DropdownMenuItem onClick={actions.onOpenBoard}>
            <ClipboardList className="size-4 mr-2 text-muted-foreground" />
            Open Ward Board
          </DropdownMenuItem>
        )}
        <TemplatePreviewMenuAction onClick={actions.onPreviewNoteTemplate} />
        <AdmissionMenuActions actions={actions} />
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={actions.onPrintSummary || (() => window.print())}>
          <Printer className="size-4 mr-2 text-muted-foreground" />
          Print Summary
        </DropdownMenuItem>
        {actions.onPatientConsent && (
          <DropdownMenuItem onClick={actions.onPatientConsent}>
            <Shield className="size-4 mr-2 text-muted-foreground" />
            Patient consent
          </DropdownMenuItem>
        )}
        {actions.onShareRecord && (
          <DropdownMenuItem
            onClick={actions.onShareRecord}
            onPointerEnter={() => prefetchAction('crossFacility')}
            onFocus={() => prefetchAction('crossFacility')}
          >
            <Shield className="size-4 mr-2 text-muted-foreground" />
            Share Record
          </DropdownMenuItem>
        )}
        {actions.onReceiveRecord && (
          <DropdownMenuItem
            onClick={actions.onReceiveRecord}
            onPointerEnter={() => prefetchAction('receiveRecord')}
            onFocus={() => prefetchAction('receiveRecord')}
          >
            <Download className="size-4 mr-2 text-muted-foreground" />
            Receive Record
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PatientActions({ actions, activeAdmission, prefetchAction, compact }) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", !compact && "xl:max-w-[32rem] xl:justify-end")}>
      <PrimaryActions
        compact={compact}
        actions={actions}
        activeAdmission={activeAdmission}
        prefetchAction={prefetchAction}
      />

      <MoreActionsMenu
        actions={actions}
        prefetchAction={prefetchAction}
      />
    </div>
  );
}

export function PatientIdentityHeroLayout({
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
          <PatientDemographics compact {...patientSummary} {...clinicalContext} onManageInsurance={actions.onManageInsurance} />
          <PatientActions compact actions={actions} activeAdmission={clinicalContext.activeAdmission} prefetchAction={prefetchAction} />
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
      <div className="absolute inset-0 bg-gradient-to-r from-primary/5 via-transparent to-transparent" />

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
          actions={actions}
          activeAdmission={clinicalContext.activeAdmission}
          prefetchAction={prefetchAction}
        />
      </div>
    </header>
  );
}
