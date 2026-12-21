import { useObservationScope, observationAdmitted, readObservation } from '@/features/laboratory/ordered-definition/readScope';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { orderedDefinition, isObservationUnconfirmed } from '@/features/laboratory/ordered-definition/model';
import { OrderedDefinitionDetails } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { ResultEntrySpecimenSelect } from '@/features/laboratory/specimens/ResultEntrySpecimenSelect';
import { resultEntrySpecimens, specimenSelectionCurrent } from '@/features/laboratory/specimens/resultEntrySpecimens';
import { laboratoryApi } from '@/lib/api/laboratory';
import X from 'lucide-react/dist/esm/icons/x.js';
import TestTube2 from 'lucide-react/dist/esm/icons/test-tube-diagonal.js';
import Save from 'lucide-react/dist/esm/icons/save.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ArrowDown from 'lucide-react/dist/esm/icons/arrow-down.js';
import ArrowUp from 'lucide-react/dist/esm/icons/arrow-up.js';
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";

import { toast } from "sonner";
import { useBulkCreateLabResults } from "@/features/laboratory/hooks";

const FLAG_CONFIGS = {
  normal: { label: "Normal", className: "bg-emerald-100 text-emerald-700 border-emerald-300" },
  low: { label: "Low", className: "bg-amber-100 text-amber-700 border-amber-300", icon: ArrowDown },
  high: { label: "High", className: "bg-amber-100 text-amber-700 border-amber-300", icon: ArrowUp },
  critical_low: { label: "Critical Low", className: "bg-rose-100 text-rose-700 border-rose-300", icon: ArrowDown },
  critical_high: { label: "Critical High", className: "bg-rose-100 text-rose-700 border-rose-300", icon: ArrowUp },
};

const calculateFlag = (value, refLow, refHigh) => {
  if (!value || value.trim() === "") return null;

  const numValue = parseFloat(value);
  if (isNaN(numValue)) return null;

  // Critical thresholds (50% outside range)
  if (refLow !== null && numValue < refLow * 0.5) return "critical_low";
  if (refHigh !== null && numValue > refHigh * 1.5) return "critical_high";

  // Abnormal thresholds
  if (refLow !== null && numValue < refLow) return "low";
  if (refHigh !== null && numValue > refHigh) return "high";

  return "normal";
};

const createInitialResults = (order, rust) => {
  if (!order?.order_tests) return [];

  return order.order_tests.reduce((pendingResults, orderTest) => {
    const definition = rust ? orderedDefinition(orderTest.test?.ordered_definition) : null;
    const refRanges = rust ? {} : orderTest.test?.reference_ranges || {};
    const defaultPopulation = refRanges.adult_male || refRanges.adult || Object.values(refRanges)[0] || {};

    const result = {
      order_test_id: orderTest.id,
      test_name: rust && definition.state === 'captured' ? definition.name : orderTest.test?.name || orderTest.test?.short_name || "Unknown",
      test_code: orderTest.test?.code || "",
      value: "",
      unit: rust ? (definition.state === 'captured' ? definition.result_unit : null) : defaultPopulation.unit || orderTest.test?.unit || "",
      ordered_definition: definition,
      rust,
      unitConfirmed: !rust,
      reference_low: defaultPopulation.low || defaultPopulation.min || null,
      reference_high: defaultPopulation.high || defaultPopulation.max || null,
      flag: null,
      hasExistingResult: orderTest.result != null,
    };

    if (!result.hasExistingResult) {
      pendingResults.push(result);
    }

    return pendingResults;
  }, []);
};

const getResultEntryKey = (order) => {
  if (!order) return "no-order";

  const testsKey = (order.order_tests || [])
    .map((orderTest) => [
      orderTest.id,
      orderTest.result != null,
      orderTest.test?.unit || "",
      JSON.stringify(orderTest.test?.reference_ranges || {}),
    ].join(":"))
    .join("|");

  return `${order.id}:${testsKey}`;
};

function ResultEntryHeader({ order, onClose }) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 px-4 py-3 border-b border-border bg-card">
      <div className="flex min-w-0 items-center gap-3">
        <div className="hidden sm:block p-2 rounded-lg bg-sky-100 dark:bg-sky-900/30">
          <TestTube2 className="size-5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 id="result-entry-title" className="font-display text-xl text-foreground">
            Enter Lab Results
          </h2>
          {order && (
            <>
              <p className="text-sm font-medium">
                {order.patient_name && order.patient_name !== order.patient_mrn && <span>{order.patient_name} · </span>}
                <span className="font-mono">MRN: {order.patient_mrn || "Unavailable"}</span>
              </p>
              <p className="font-mono text-xs text-muted-foreground mt-0.5">Order {order.order_number}</p>
            </>
          )}
        </div>
      </div>

      <Button
        variant="outline"
        size="sm"
        onClick={onClose}
        className="font-mono text-xs"
      >
        <X className="size-4 mr-1.5" aria-hidden="true" />
        Close
      </Button>
    </header>
  );
}

function ResultEntryProgress({ enteredCount, totalCount, criticalCount, progressPercent }) {
  return (
    <div className="px-4 py-2 border-b border-border bg-card/50">
      <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
        <span className="font-mono text-xs text-muted-foreground">
          Progress: {enteredCount} of {totalCount} entered
        </span>
        {criticalCount > 0 && (
          <Badge variant="outline" className="bg-rose-100 text-rose-700 border-rose-300 text-xs">
            <AlertTriangle className="size-3 mr-1" />
            {criticalCount} critical
          </Badge>
        )}
      </div>
      <Progress value={progressPercent} className="h-2" />
    </div>
  );
}

function ResultEntryBody({
  focusedIndex,
  inputRefs,
  results,
  onFocusIndex,
  onKeyDown,
  onValueChange,
  onUnitChange,
  onUnitConfirmation,
}) {
  return (
    <div className="@container min-w-0">
      {results.length === 0 ? (
        <ResultEntryEmptyState />
      ) : (
        <ResultEntryTable
          focusedIndex={focusedIndex}
          inputRefs={inputRefs}
          results={results}
          onFocusIndex={onFocusIndex}
          onKeyDown={onKeyDown}
          onValueChange={onValueChange}
          onUnitChange={onUnitChange}
          onUnitConfirmation={onUnitConfirmation}
        />
      )}
    </div>
  );
}

function ResultEntryEmptyState() {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
      <CheckCircle2 className="size-12 mb-4 text-emerald-500" aria-hidden="true" />
      <p className="font-medium">All results already entered</p>
      <p className="text-sm">No pending tests for this order</p>
    </div>
  );
}

function ResultEntryTable({
  focusedIndex,
  inputRefs,
  results,
  onFocusIndex,
  onKeyDown,
  onValueChange,
  onUnitChange,
  onUnitConfirmation,
}) {
  return (
    <div className="min-w-0">
      <ResultEntryTableHeader rust={results[0]?.rust} />
      <div className="divide-y divide-border">
        {results.map((result, index) => (
          <ResultEntryRow
            key={result.order_test_id}
            index={index}
            inputRefs={inputRefs}
            isActive={focusedIndex === index}
            result={result}
            onFocusIndex={onFocusIndex}
            onKeyDown={onKeyDown}
            onValueChange={onValueChange}
            onUnitChange={onUnitChange}
            onUnitConfirmation={onUnitConfirmation}
          />
        ))}
      </div>
    </div>
  );
}

function ResultEntryTableHeader({ rust }) {
  return (
    <div className="sticky top-0 z-10 hidden border-b border-border bg-card @xl:block">
      <div className="grid grid-cols-12 gap-3 px-4 py-2 text-xs font-mono uppercase text-muted-foreground">
        <div className="col-span-4">Test</div>
        <div className={rust ? "col-span-3" : "col-span-2"}>Value</div>
        <div className={rust ? "col-span-5" : "col-span-2"}>{rust ? "Entered unit" : "Unit"}</div>
        {!rust && <><div className="col-span-2">Ref Range</div><div className="col-span-2">Flag</div></>}
      </div>
    </div>
  );
}

function ResultEntryRow({
  index,
  inputRefs,
  isActive,
  result,
  onFocusIndex,
  onKeyDown,
  onValueChange,
  onUnitChange,
  onUnitConfirmation,
}) {
  const flagConfig = FLAG_CONFIGS[result.flag] || null;
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-3 px-4 py-3 transition-colors @xl:grid-cols-12 [overflow-wrap:anywhere]",
        isActive && "bg-sky-50/50 dark:bg-sky-900/10",
        result.flag?.includes("critical") && "bg-rose-50/50 dark:bg-rose-900/10"
      )}
    >
      <div className="min-w-0 space-y-1 @xl:col-span-4">
        <p className="font-medium text-sm break-words [overflow-wrap:anywhere]">{result.test_name === '' ? 'Blank text' : result.test_name}</p>
        <OrderedDefinitionDetails definition={result.ordered_definition} currentLabel={result.test_name} />
        {result.test_code && (
          <p className="font-mono text-xs text-muted-foreground">
            {result.test_code}
          </p>
        )}
      </div>

      <div className={cn("min-w-0", result.rust ? "@xl:col-span-3" : "@xl:col-span-2")}>
        <span className="mb-1 block text-xs font-medium @xl:hidden">Result value</span>
        <Input
          ref={(element) => (inputRefs.current[index] = element)}
          type="text"
          inputMode="decimal"
          aria-label={`Result value for ${result.test_name}`}
          value={result.value}
          onChange={(event) => onValueChange(index, event.target.value)}
          onKeyDown={(event) => onKeyDown(event, index)}
          onFocus={() => onFocusIndex(index)}
          placeholder="--"
          className={cn(
            "font-mono text-sm h-9 text-center",
            result.flag?.includes("critical") && "border-rose-300 focus:ring-rose-500"
          )}
          autoFocus={index === 0}
        />
      </div>

      {result.rust ? <div className="min-w-0 space-y-2 text-xs @xl:col-span-5">
        <label className="flex items-center gap-2"><input type="checkbox" checked={result.unit !== null} onChange={event => onUnitChange(index, event.target.checked ? '' : null)} />Record a unit</label>
        {result.unit !== null && <Input aria-label={`Entered unit for ${result.test_name}`} value={result.unit} onChange={event => onUnitChange(index, event.target.value)} />}
        {result.ordered_definition.state === 'captured' && <p className="text-muted-foreground">Catalog suggestion is editable.</p>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={result.unitConfirmed} onChange={event => onUnitConfirmation(index, event.target.checked)} />Entered unit reviewed</label>
        <p className="text-muted-foreground">Assessment: Not assessed</p>
      </div> : <>
        <div className="@xl:col-span-2"><span className="text-xs @xl:hidden">Unit · </span><span className="font-mono text-xs text-muted-foreground">{result.unit || '-'}</span></div>
        <div className="@xl:col-span-2"><span className="text-xs @xl:hidden">Ref Range · </span><ReferenceRangeText result={result} /></div>
        <div className="@xl:col-span-2"><span className="text-xs @xl:hidden">Flag · </span>{flagConfig ? <ResultFlagBadge flagConfig={flagConfig} /> : <span className="text-xs text-muted-foreground">-</span>}</div>
      </>}
    </div>
  );
}

function ReferenceRangeText({ result }) {
  let label = "-";
  if (result.reference_low !== null && result.reference_high !== null) {
    label = `${result.reference_low} - ${result.reference_high}`;
  } else if (result.reference_low !== null) {
    label = `> ${result.reference_low}`;
  } else if (result.reference_high !== null) {
    label = `< ${result.reference_high}`;
  }

  return <span className="font-mono text-xs text-muted-foreground">{label}</span>;
}

function ResultFlagBadge({ flagConfig }) {
  const FlagIcon = flagConfig.icon;
  return (
    <Badge variant="outline" className={cn("text-xs", flagConfig.className)}>
      {FlagIcon && <FlagIcon className="size-3 mr-1" />}
      {flagConfig.label}
    </Badge>
  );
}

function ResultEntryFooter({ enteredCount, isSubmitting, canSave = true, onClose, onSave }) {
  return (
    <footer className="px-4 py-3 border-t border-border bg-card">
      <div className="flex items-center justify-between gap-3">
        <div className="hidden text-xs text-muted-foreground sm:block">
          <span className="hidden sm:inline">Tab/Enter: next &middot; </span>
          <span className="hidden sm:inline">Arrows: navigate &middot; </span>
          <span className="hidden sm:inline">Esc: close</span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isSubmitting}
            className="font-mono text-xs"
          >
            Cancel
          </Button>
          <Button
            onClick={onSave}
            disabled={isSubmitting || !canSave || enteredCount === 0}
            className="text-sm"
          >
            {isSubmitting ? (
              <>
                <LoadingSpinner className="size-4 mr-2" />
                Saving…
              </>
            ) : (
              <>
                <Save className="size-4 mr-2" />
                Save {enteredCount > 0 ? `${enteredCount} Result${enteredCount > 1 ? "s" : ""}` : "Results"}
              </>
            )}
          </Button>
        </div>
      </div>
    </footer>
  );
}

/**
 * LabResultEntrySlideOver - Chronicle-styled slide-over for bulk lab result entry
 *
 * Features:
 * - Inline table entry for all tests in an order
 * - Pre-populated units and reference ranges from test catalog
 * - Auto-flag calculation based on reference ranges
 * - Tab/Enter navigation between value cells
 * - Progress indicator showing completion status
 * - Keyboard shortcuts for efficient data entry
 */
const LabResultEntrySlideOver = ({
  open,
  onClose,
  order,
  specimen,
  onSuccess,
  onReviewChanged,
}) => {
  const bulkCreateMutation = useBulkCreateLabResults();
  const scope = useObservationScope(open);
  if (!open && scope.rust) return null;
  if (open && scope.rust && !observationAdmitted(order)) return <ObservationUnavailable />;

  return (
    <LabResultEntrySlideOverContent
      key={`${scope.rust ? scope.lifetimeScope : 'legacy'}:${getResultEntryKey(order)}`}
      open={open}
      onClose={onClose}
      order={order}
      specimen={specimen}
      onSuccess={onSuccess}
      onReviewChanged={onReviewChanged}
      bulkCreateMutation={bulkCreateMutation}
      scope={scope}
    />
  );
};

const LabResultEntrySlideOverContent = ({
  open,
  onClose,
  order,
  specimen: legacySpecimen,
  onSuccess,
  onReviewChanged,
  bulkCreateMutation,
  scope,
}) => {
  // State for test results
  const rust = isRustV2ApiMode();
  const capture = useScopedNotifications('laboratory-result-entry');
  const [unknown, setUnknown] = useState(false);
  const [results, setResults] = useState(() => createInitialResults(order, rust));
  const [focusedIndex, setFocusedIndex] = useState(0);
  const specimens = useMemo(() => rust ? resultEntrySpecimens(order) : [], [order, rust]);
  const [initialSpecimenId] = useState(() => specimens.length === 1 ? specimens[0].id : null);
  const [selectedSpecimenId, setSelectedSpecimenId] = useState(null);
  const automaticSpecimenId = specimens.length === 1 ? initialSpecimenId : null;
  const specimen = rust
    ? specimens.find(candidate => candidate.id === (selectedSpecimenId ?? automaticSpecimenId))
    : legacySpecimen;
  const [checkingSpecimen, setCheckingSpecimen] = useState(false);
  const [specimenReviewChanged, setSpecimenReviewChanged] = useState(false);
  const specimenCheck = useRef(null);
  const inputRefs = useRef([]);
  useEffect(() => () => specimenCheck.current?.abort(), []);

  // Update a result value
  const handleValueChange = (index, value) => {
    setResults((prev) =>
      prev.map((result, resultIndex) =>
        resultIndex === index
          ? {
              ...result,
              value,
              flag: rust ? null : calculateFlag(value, result.reference_low, result.reference_high),
            }
          : result
      )
    );
  };

  const handleUnitChange = (index, unit) => setResults(previous => previous.map((row, rowIndex) => rowIndex === index ? { ...row, unit, unitConfirmed: false } : row));
  const handleUnitConfirmation = (index, unitConfirmed) => setResults(previous => previous.map((row, rowIndex) => rowIndex === index ? { ...row, unitConfirmed } : row));

  // Handle Enter key - move to next row
  const handleKeyDown = (e, index) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const nextIndex = index + 1;
      if (nextIndex < results.length) {
        setFocusedIndex(nextIndex);
        inputRefs.current[nextIndex]?.focus();
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIndex = Math.min(index + 1, results.length - 1);
      setFocusedIndex(nextIndex);
      inputRefs.current[nextIndex]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIndex = Math.max(index - 1, 0);
      setFocusedIndex(prevIndex);
      inputRefs.current[prevIndex]?.focus();
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  const validResults = useMemo(
    () => results.filter((r) => r.value && r.value.trim() !== ""),
    [results]
  );
  const criticalResults = useMemo(
    () => results.filter((r) => r.flag === "critical_low" || r.flag === "critical_high"),
    [results]
  );

  // Calculate progress
  const enteredCount = validResults.length;
  const totalCount = results.length;
  const progressPercent = totalCount > 0 ? (enteredCount / totalCount) * 100 : 0;

  // Handle save
  const handleSave = async () => {
    if (!specimen || unknown || specimenReviewChanged || specimenCheck.current || bulkCreateMutation.isPending
      || (rust && validResults.some(result => !result.unitConfirmed))) return;
    if (validResults.length === 0) {
      toast.error("No results to save", {
        description: "Enter at least one result value before saving",
      });
      return;
    }

    // Warn about critical values
    if (criticalResults.length > 0) {
      const proceed = window.confirm(
        `${criticalResults.length} critical value(s) detected. Are you sure you want to save?`
      );
      if (!proceed) return;
    }

    const publisher = capture();
    if (rust) {
      const check = new AbortController();
      specimenCheck.current = check;
      setCheckingSpecimen(true);
      try {
        const currentOrder = await readObservation(scope, signal => laboratoryApi.getLabOrder(order.id, { signal }), check.signal);
        if (!publisher.isCurrent() || check.signal.aborted) return;
        if (!specimenSelectionCurrent(order, currentOrder, specimen.id, selectedSpecimenId !== null)
          || getResultEntryKey(currentOrder) !== getResultEntryKey(order)) {
          setSpecimenReviewChanged(true);
          void onReviewChanged?.({ cancelRefetch: false });
          return;
        }
      } catch (error) {
        if (error?.name !== 'AbortError' && publisher.isCurrent()) toast.error('The current specimen could not be confirmed. Try again.');
        return;
      } finally {
        specimenCheck.current = null;
        if (!check.signal.aborted) setCheckingSpecimen(false);
      }
    }

    try {
      await bulkCreateMutation.mutateAsync({
        order_id: order.id,
        specimen_id: specimen.id,
        ...(!rust ? { performed_at: new Date().toISOString() } : {}),
        results: validResults.map((r) => ({
          order_test_id: r.order_test_id,
          value: r.value,
          unit: r.unit,
          ...(!rust ? { reference_low: r.reference_low, reference_high: r.reference_high, flag: r.flag || "normal" } : {}),
        })),
      });

      if (!publisher.isCurrent()) return;
      toast.success("Results saved successfully", {
        description: `Recorded ${validResults.length} result(s)`,
      });

      onSuccess?.();
      onClose();
    } catch (error) {
      if (!publisher.isCurrent()) return;
      if (isObservationUnconfirmed(error)) setUnknown(true);
      toast.error(isObservationUnconfirmed(error) ? "Results may already be saved" : "Failed to save results", {
        description: isObservationUnconfirmed(error) ? "Keep this entry unchanged. Review the saved records before making another change." : error.message || "Please try again",
      });
    }
  };

  const isSubmitting = checkingSpecimen || bulkCreateMutation.isPending;
  const canEnterResults = !rust || Boolean(specimen);
  const hasDraft = results.some(row => row.value !== '');

  return (
    <dialog
      open
      aria-modal="true"
      aria-hidden={!open}
      aria-labelledby="result-entry-title"
      className={cn(
        "fixed inset-y-0 left-auto right-0 z-[100] w-full lg:w-2/3 xl:w-1/2 bg-background border-l border-border",
        "m-0 h-dvh max-h-none max-w-none overflow-y-auto p-0 text-foreground",
        "transform transition-transform duration-300 ease-in-out",
        "flex flex-col",
        open ? "translate-x-0 shadow-2xl" : "translate-x-full"
      )}
    >
      <ResultEntryHeader order={order} onClose={onClose} />
      {rust && <div className="border-b border-border px-4 py-2">
        <ResultEntrySpecimenSelect
          specimens={specimens}
          specimen={specimen}
          showSelect={specimens.length > 1 || !specimen}
          onSelect={setSelectedSpecimenId}
          disabled={isSubmitting || unknown || specimenReviewChanged || hasDraft}
        />
        {!specimen && hasDraft && <p role="alert" className="mt-2 text-sm">The selected specimen is unavailable. Reopen result entry to review the current record.</p>}
      </div>}
      <ResultEntryProgress
        enteredCount={enteredCount}
        totalCount={totalCount}
        criticalCount={criticalResults.length}
        progressPercent={progressPercent}
      />
      {unknown && <p role="alert" className="border-b border-border p-4 text-sm">Results may already be saved. Review the saved records before making another change.</p>}
      {specimenReviewChanged && <p role="alert" className="border-b border-border p-4 text-sm">The order or its specimens changed. Reopen result entry to review the current record.</p>}
      <fieldset disabled={unknown || specimenReviewChanged || isSubmitting} className="min-h-32 min-w-0 flex-1 overflow-y-auto chronicle-scrollbar">
      {canEnterResults && <ResultEntryBody
        focusedIndex={focusedIndex}
        inputRefs={inputRefs}
        results={results}
        onFocusIndex={setFocusedIndex}
        onKeyDown={handleKeyDown}
        onValueChange={handleValueChange}
        onUnitChange={handleUnitChange}
        onUnitConfirmation={handleUnitConfirmation}
      />}
      </fieldset>
      <ResultEntryFooter
        enteredCount={enteredCount}
        isSubmitting={isSubmitting}
        canSave={Boolean(specimen) && !unknown && !specimenReviewChanged && (!rust || validResults.every(result => result.unitConfirmed))}
        onClose={onClose}
        onSave={handleSave}
      />
    </dialog>
  );
};

export { LabResultEntrySlideOver };
