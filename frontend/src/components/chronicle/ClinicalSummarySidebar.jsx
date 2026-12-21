import { ActiveRegimens, CompactProblemsList, LatestInvestigations, ObservationFlag, SummarySection } from './ChartSummaryLists';
import { OrderedDefinitionStatus } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { useChronicleClinicalPermissions } from '@/features/patients/chronicle/clinicalPermissions';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Pill from 'lucide-react/dist/esm/icons/pill.js';
import BarChart3 from 'lucide-react/dist/esm/icons/chart-column.js';
import { cn } from "@/lib/utils";

import { Button } from "@/components/ui/button";
import { useTodayFluidBalance } from "@/features/nursing/hooks";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { InvoiceChronicleCard } from "@/components/billing";
import { PatientCareTeamCompact } from "@/components/chronicle/PatientCareTeamCard";

const EMPTY_ARRAY = Object.freeze([]);

/**
 * ClinicalSummarySidebar - Always-visible patient context panel
 *
 * Displays critical patient information:
 * - Recent vitals snapshot
 * - Active problems (with severity indicators)
 * - Current medications
 * - Fluid balance (admitted patients)
 */
const ClinicalSummarySidebar = ({
  patient,
  allergies = EMPTY_ARRAY,
  problems = EMPTY_ARRAY,
  medications = EMPTY_ARRAY,
  onProblemHistory,
  onMedicationHistory,
  onLabHistory,
  onAddMedication,
  onOrderLabs,
  onRecordFluids,
  vitals = EMPTY_ARRAY,
  labResults = EMPTY_ARRAY,
  encounter,
  onViewVitalsTrends,
  onViewFluidTrends,
  showFluidBalance = true,
  compact = false,
  className,
  style
}) => {
  const clinicalPermissions = useChronicleClinicalPermissions();
  const normalizedAllergies = Array.isArray(allergies) ? allergies : [];
  // Check if patient is admitted (has active admission)
  // Check multiple fields for backward compatibility
  const isAdmitted = patient?.local_data?.current_admission_id ||
    patient?.current_admission_id ||
    patient?.local_data?.admission_status === 'admitted' ||
    patient?.admission_status === 'admitted' ||
    // Fallback: check if current_ward_id exists (means patient has a bed)
    patient?.local_data?.current_ward_id ||
    patient?.current_ward_id;

  const patientId = patient?.local_data?.id || patient?.id;
  const admissionId = patient?.local_data?.current_admission_id || patient?.current_admission_id;

  if (compact) {
    const normalizedProblems = normalizeProblems(problems);
    return (
      <aside
        aria-label="Clinical summary"
        style={style}
        className={cn(
          "chronicle-summary chronicle-scrollbar min-h-0 flex-1 w-full overflow-y-auto overscroll-contain px-3.5 pb-6 [overflow-wrap:anywhere]",
          className,
        )}
      >
        <CompactProblemsList problems={normalizedProblems} onHistory={onProblemHistory} />
        <ActiveRegimens medications={medications} onHistory={onMedicationHistory} onAdd={onAddMedication} />
        <LatestInvestigations results={labResults} onHistory={onLabHistory} onAdd={onOrderLabs} />
        {clinicalPermissions.can_view_full_clinical && showFluidBalance && isAdmitted && patientId && (
          <FluidBalanceSection
            compact
            patientId={patientId}
            admissionId={admissionId}
            onViewTrends={onViewFluidTrends}
            onRecordFluids={onRecordFluids}
          />
        )}
        {encounter && <PatientCareTeamCompact compact encounter={encounter} />}
        {patientId && <InvoiceChronicleCard patientId={patientId} className="chart-billing" />}
      </aside>
    );
  }

  return (
    <aside
      className={cn(
        "w-80 min-h-0 overflow-y-auto bg-[var(--surface-sidebar)] border-r border-border p-6 space-y-6",
        "chronicle-scrollbar",
        className
      )}
      style={style}
    >
      {/* Section: Care Team */}
      {encounter && (
        <>
          <PatientCareTeamCompact encounter={encounter} />
          <div className="divider-gradient" />
        </>
      )}

      {/* Section: Allergies */}
      <AllergiesSection allergies={normalizedAllergies} />

      {/* Divider */}
      <div className="divider-gradient" />

      {/* Section: Recent Vitals */}
      <VitalsSection vitals={vitals} onViewTrends={onViewVitalsTrends} />

      {/* Divider */}
      <div className="divider-gradient" />

      {/* Section: Active Problems */}
      <ProblemsSection problems={problems} />

      {/* Divider */}
      <div className="divider-gradient" />

      {/* Section: Current Medications */}
      <MedicationsSection medications={medications} />

      {/* Section: Fluid Balance - Only for admitted patients */}
      {clinicalPermissions.can_view_full_clinical && showFluidBalance && isAdmitted && patientId && (
        <>
          <div className="divider-gradient" />
          <FluidBalanceSection patientId={patientId} admissionId={admissionId} onViewTrends={onViewFluidTrends} />
        </>
      )}

      {/* Section: Recent Labs */}
      <div className="divider-gradient" />
      <LabResultsSection results={labResults} />

      {/* Section: Billing Summary */}
      {patientId && (
        <>
          <div className="divider-gradient" />
          <InvoiceChronicleCard patientId={patientId} />
        </>
      )}
    </aside>
  );
};

function hasDisplayValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function getProblemName(problem) {
  if (typeof problem === 'string') {
    return problem;
  }

  return problem?.name
    || problem?.label
    || problem?.title
    || problem?.description
    || problem?.diagnosis
    || problem?.condition
    || null;
}

function normalizeProblems(problems = EMPTY_ARRAY) {
  if (!Array.isArray(problems)) {
    return [];
  }

  return problems
    .flatMap((problem) => {
      const name = getProblemName(problem);
      if (!hasDisplayValue(name)) {
        return [];
      }

      const normalizedProblem = typeof problem === 'string'
        ? { id: problem, name }
        : { ...problem, name };

      return [normalizedProblem];
    });
}

function getMedicationName(medication) {
  return medication?.name
    || medication?.medication
    || medication?.medication_name
    || medication?.medication_display
    || null;
}

function getAllergyName(allergy) {
  if (typeof allergy === 'string') {
    return allergy;
  }

  return allergy?.name
    || allergy?.allergen_name
    || allergy?.substance
    || allergy?.allergen
    || null;
}

function getAllergySeverity(allergy) {
  return typeof allergy === 'object' && allergy !== null ? allergy.severity : null;
}

function getStableClinicalItemKey(prefix, item, index, fallbackParts = EMPTY_ARRAY) {
  if (typeof item === 'object' && item !== null) {
    const stableId = item.id
      || item.uuid
      || item.allergy_id
      || item.patient_allergy_id
      || item.problem_id;

    if (hasDisplayValue(stableId)) {
      return `${prefix}-${stableId}`;
    }
  }

  const fallbackSegments = [];
  for (const part of fallbackParts) {
    if (hasDisplayValue(part)) {
      fallbackSegments.push(String(part).trim());
    }
  }
  const fallback = fallbackSegments.join('-');

  return `${prefix}-${fallback || 'item'}-${index}`;
}

/**
 * ProblemsSection - Active problems list with severity indicators
 */
const ProblemsSection = ({ problems }) => {
  const normalizedProblems = normalizeProblems(problems);
  const describeProblem = (problem) => [
    problem.status && problem.status !== 'active' && problem.status,
    problem.is_primary && 'Primary',
    problem.is_chronic && 'Chronic',
    problem.severity && `${problem.severity} severity`,
    problem.duration,
    problem.onset_date && `Onset ${problem.onset_date}`,
  ].filter(Boolean).join(' · ');

  return (
    <section>
      <header className="chart-summary-heading flex items-center justify-between mb-4">
        <h3 className="font-heading text-sm font-semibold text-foreground">
          {normalizedProblems.some(problem => problem.status && problem.status !== 'active') ? 'Problems' : 'Active Problems'}
        </h3>
        <span className="font-mono text-xs text-primary">
          {normalizedProblems.length}
        </span>
      </header>

      {normalizedProblems.length === 0 ? (
        <p className="text-sm text-muted-foreground">No active problems</p>
      ) : (
        <ul className="space-y-2">
          {normalizedProblems.map((problem) => {
            const description = describeProblem(problem);
            return <li
              key={problem.id || problem.name}
              className="flex items-start gap-2 py-1"
            >
              {['critical', 'high'].includes(problem.severity) && (
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-foreground text-sm font-medium [overflow-wrap:anywhere]">
                  {problem.name}
                </p>
                {description && (
                  <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {description}
                  </p>
                )}
              </div>
            </li>;
          })}
        </ul>
      )}
    </section>
  );
};

/**
 * MedicationsSection - Current medications list
 */
const MedicationsSection = ({ medications, maxVisible = 5 }) => {
  const normalizedMedications = Array.isArray(medications)
    ? medications.filter((medication) => hasDisplayValue(getMedicationName(medication)))
    : [];
  const visibleMeds = normalizedMedications.slice(0, maxVisible);
  const remainingCount = normalizedMedications.length - maxVisible;

  return (
    <section>
      <header className="flex items-center justify-between mb-4">
        <h3 className="font-heading text-sm font-semibold text-foreground">
          Active Medications
        </h3>
        <span className="font-mono text-xs text-primary">
          {normalizedMedications.length}
        </span>
      </header>

      {normalizedMedications.length === 0 ? (
        <p className="text-sm text-muted-foreground">No active medications</p>
      ) : (
        <ul className="space-y-1">
          {visibleMeds.map((med) => {
            const medicationName = getMedicationName(med);
            const dose = med.dose || med.dosage;
            const frequency = med.frequency || med.frequency_display;

            return (
              <li
                key={med.id || medicationName}
                className={cn(
                  "px-3 py-2 rounded-lg text-sm",
                  "text-foreground",
                  "transition-colors",
                  "flex items-center gap-2"
                )}
              >
                <Pill className="size-3 text-muted-foreground shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {medicationName}
                  {dose && ` ${dose}`}
                  {frequency && ` ${frequency}`}
                </span>
              </li>
            );
          })}
          {remainingCount > 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">
              +{remainingCount} more
            </li>
          )}
        </ul>
      )}
    </section>
  );
};

/**
 * AllergiesSection - High visibility allergies display
 */
const AllergiesSection = ({ allergies }) => {
  if (!allergies || allergies.length === 0) {
    return (
      <section>
        <h3 className="font-heading text-sm font-semibold text-foreground">Allergies</h3>
        <p className="mt-1 text-sm text-muted-foreground">No allergies listed</p>
      </section>
    );
  }

  return (
    <section>
      <header className="flex items-center gap-2 mb-2">
        <AlertTriangle className="size-4 text-destructive" aria-hidden="true" />
        <h3 className="font-heading text-sm font-semibold text-destructive">
          Allergies
        </h3>
      </header>

      <div className="flex flex-wrap gap-2">
        {allergies.map((allergy, index) => {
          const allergyName = getAllergyName(allergy);
          const severity = getAllergySeverity(allergy);

          return (
            <span
              key={getStableClinicalItemKey('allergy', allergy, index, [allergyName, severity || 'allergy'])}
              className="badge-chronicle-rose [overflow-wrap:anywhere]"
            >
              {allergyName}
              {severity === 'severe' && ' · Severe'}
            </span>
          );
        })}
      </div>
    </section>
  );
};

function formatSidebarTimestamp(timestamp, fallback = 'Recent') {
  if (!timestamp) {
    return fallback;
  }

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return fallback;
  }

  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * VitalsSection - Recent vital signs with abnormal highlighting
 */
const VitalsSection = ({ vitals = EMPTY_ARRAY, maxVisible = 6, onViewTrends }) => {
  const visibleVitals = Array.isArray(vitals) ? vitals.slice(0, maxVisible) : [];

  return (
    <section>
      <header className="mb-4 space-y-1">
        <div className="flex items-center justify-between">
          <h3 className="font-heading text-sm font-semibold text-foreground">
            Recent Vitals
          </h3>
          {onViewTrends ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onViewTrends}
              className="px-2 text-xs pointer-coarse:h-10"
            >
              <BarChart3 className="mr-1 size-3" />
              Trends
            </Button>
          ) : null}
        </div>
        <time className="block font-mono text-xs text-muted-foreground">
          {visibleVitals.length ? formatSidebarTimestamp(visibleVitals[0]?.timestamp) : 'No vitals'}
        </time>
      </header>

      {visibleVitals.length > 0 ? (
        <div className="grid grid-cols-2 gap-2">
          {visibleVitals.map((vital) => (
            <div
              key={vital.id || `${vital.name}-${vital.value}-${vital.timestamp || 'vital'}`}
              className="min-w-0 py-1 [overflow-wrap:anywhere]"
            >
              <div className="font-mono text-lg text-foreground">{vital.value}</div>
              <div className="font-mono text-xs text-muted-foreground">
                {vital.name} {vital.unit && `(${vital.unit})`}
              </div>
              <ObservationFlag result={vital} />
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No vitals recorded yet.</p>
      )}

    </section>
  );
};

/**
 * LabResultsSection - Recent lab results with abnormal highlighting
 */
const LabResultsSection = ({ results = EMPTY_ARRAY, maxVisible = 4 }) => {
  const visibleResults = Array.isArray(results) ? results.slice(0, maxVisible) : [];

  return (
    <section>
      <header className="mb-4 space-y-1">
        <div className="flex items-center justify-between">
          <h3 className="font-heading text-sm font-semibold text-foreground">
            Recent Labs
          </h3>
          <span className="font-mono text-xs text-primary">
            {Array.isArray(results) ? results.length : 0}
          </span>
        </div>
        {visibleResults.length > 0 && !visibleResults[0].status && (
          <time className="block font-mono text-xs text-muted-foreground">
            {formatSidebarTimestamp(visibleResults[0].timestamp)}
          </time>
        )}
      </header>

      {visibleResults.length > 0 ? (
        <ul className="divide-y divide-border">
          {visibleResults.map((result) => (
            <li
              key={result.id || `${result.name}-${result.value}-${result.timestamp || 'lab'}`}
              className="flex items-center justify-between gap-3 py-2"
            >
              <div className="min-w-0 text-sm text-foreground">
                <p className="break-words [overflow-wrap:anywhere]">{result.name === '' ? 'Blank text' : result.name}</p>
                {result.status && <p className="text-xs font-medium">
                  {result.verified_at && result.status === 'corrected' ? 'Corrected'
                    : result.verified_at && result.status === 'verified' ? 'Verified' : 'Unverified'} · {formatSidebarTimestamp(result.timestamp)}
                </p>}
                <OrderedDefinitionStatus definition={result.ordered_definition} currentLabel={result.name} />
              </div>
              <div className="min-w-0 max-w-[50%] text-right [overflow-wrap:anywhere]">
                <span className="block font-mono text-xs text-foreground">
                  {result.value ?? 'Resulted'}
                  {result.unit ? ` ${result.unit}` : ''}
                </span>
                <ObservationFlag result={result} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No recent labs recorded.</p>
      )}
    </section>
  );
};

/**
 * FluidBalanceSection - Today's fluid balance for admitted patients
 */
const FluidBalanceSection = ({ patientId, admissionId, onViewTrends, onRecordFluids, compact = false }) => {
  const { data: fluidData, isLoading, error } = useTodayFluidBalance(patientId,
    isRustV2ApiMode() && admissionId ? { admission_case_id: admissionId } : {});

  if (error) return <section role="alert" className={compact ? "chart-section" : undefined}><p className="text-sm text-destructive">Today’s fluid balance is unavailable.</p></section>;

  const title = isRustV2ApiMode() ? 'Fluid Balance (Today, UTC)' : 'Fluid Balance (Today)';

  if (compact) {
    const trendsButton = onViewTrends ? (
      <button type="button" className="chart-history" onClick={onViewTrends} aria-label="Fluid balance trends">
        <BarChart3 size={13} aria-hidden="true" />
        <span className="chart-history-label">Trends</span>
      </button>
    ) : null;

    if (isLoading) {
      return (
        <SummarySection
          title={title}
          onAdd={onRecordFluids}
          addLabel="Record fluid balance"
          extraAction={trendsButton}
        >
          <div className="animate-pulse">
            <div className="h-12 rounded-lg bg-muted" />
          </div>
        </SummarySection>
      );
    }

    const intake = fluidData?.total_intake || 0;
    const output = fluidData?.total_output || 0;
    const balance = fluidData?.balance || (intake - output);
    const hasEntries = intake !== 0 || output !== 0;

    return (
      <SummarySection
        title={title}
        onAdd={onRecordFluids}
        addLabel="Record fluid balance"
        extraAction={trendsButton}
      >
        <dl className="chart-fluid-strip">
          <div className="chart-fluid-cell">
            <dt>Intake</dt>
            <dd>{intake}<small> ml</small></dd>
          </div>
          <div className="chart-fluid-cell">
            <dt>Output</dt>
            <dd>{output}<small> ml</small></dd>
          </div>
          <div className="chart-fluid-cell" data-balance={balance > 0 ? 'positive' : balance < 0 ? 'negative' : 'neutral'}>
            <dt>Net</dt>
            <dd>{balance > 0 ? '+' : ''}{balance}<small> ml</small></dd>
          </div>
        </dl>
        {!hasEntries && (
          <p className="chart-empty-text mt-1.5">No fluid entries recorded today</p>
        )}
      </SummarySection>
    );
  }

  if (isLoading) {
    return (
      <section>
        <header className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <h3 className="font-heading text-sm font-semibold text-foreground">
              Fluid Balance
            </h3>
            {onViewTrends ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={onViewTrends}
                className="px-2 text-xs pointer-coarse:h-10"
              >
                <BarChart3 className="mr-1 size-3" />
                Trends
              </Button>
            ) : null}
          </div>
        </header>
        <div className="animate-pulse space-y-2">
          <div className="h-16 bg-muted rounded-lg" />
        </div>
      </section>
    );
  }

  const intake = fluidData?.total_intake || 0;
  const output = fluidData?.total_output || 0;
  const balance = fluidData?.balance || (intake - output);

  return (
    <section>
      <header className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <h3 className="font-heading text-sm font-semibold text-foreground">
            {isRustV2ApiMode() ? 'Fluid Balance (Today, UTC)' : 'Fluid Balance (Today)'}
          </h3>
          {onViewTrends ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onViewTrends}
              className="px-2 text-xs pointer-coarse:h-10"
            >
              <BarChart3 className="mr-1 size-3" />
              Trends
            </Button>
          ) : null}
        </div>
      </header>

      <dl className="grid grid-cols-3 divide-x divide-border text-sm [overflow-wrap:anywhere]">
        <div className="px-1.5">
          <dt className="text-muted-foreground">Intake</dt>
          <dd className="font-mono">{intake} ml</dd>
        </div>
        <div className="px-1.5">
          <dt className="text-muted-foreground">Output</dt>
          <dd className="font-mono">{output} ml</dd>
        </div>
        <div className="px-1.5">
          <dt className="text-muted-foreground">Net</dt>
          <dd className={cn(
            "font-mono",
            balance > 0 && "text-[var(--chronicle-emerald-foreground)]",
            balance < 0 && "text-destructive"
          )}>
            {balance > 0 ? '+' : ''}{balance} ml
          </dd>
        </div>
      </dl>

      {/* No data message */}
      {intake === 0 && output === 0 && (
        <p className="text-xs text-muted-foreground mt-2 text-center">
          No fluid entries recorded today
        </p>
      )}
    </section>
  );
};

/**
 * MiniClinicalSummary - Compact version for inline use
 */
const MiniClinicalSummary = ({ allergies = EMPTY_ARRAY, problems = EMPTY_ARRAY }) => {
  const topProblems = problems.slice(0, 3);

  return (
    <div className="space-y-3 p-4 rounded-xl bg-card/30 border border-border">
      {/* Allergies - Always visible */}
      {allergies.length > 0 ? (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1 text-sm font-semibold text-destructive">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Allergies
          </span>
          {allergies.map((allergy, index) => {
            const allergyName = getAllergyName(allergy);

            return (
              <span
                key={getStableClinicalItemKey('allergy-mini', allergy, index, [allergyName])}
                className="badge-chronicle-rose [overflow-wrap:anywhere]"
              >
                {allergyName}
              </span>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No allergies listed</p>
      )}

      {/* Top Problems */}
      {topProblems.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground">
            Dx:
          </span>
          {topProblems.map((problem, index) => (
            <span
              key={typeof problem === 'string' ? problem : problem.id || problem.name}
              className="text-xs text-foreground"
            >
              {typeof problem === 'string' ? problem : problem.name}
              {index < topProblems.length - 1 && ','}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export default ClinicalSummarySidebar;
export {
  ClinicalSummarySidebar,
  ProblemsSection,
  MedicationsSection,
  AllergiesSection,
  VitalsSection,
  LabResultsSection,
  FluidBalanceSection,
  MiniClinicalSummary
};
