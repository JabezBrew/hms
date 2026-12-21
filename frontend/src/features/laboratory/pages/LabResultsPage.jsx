import { DeltaChecks, LabPatientContext, PriorTestResult, SelectedOrderDetail } from '@/features/laboratory/components/LabPatientContext';
import { useObservationScope } from '@/features/laboratory/ordered-definition/readScope';
import { OrderedDefinitionDetails, OrderedDefinitionStatus } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import TestTube2 from 'lucide-react/dist/esm/icons/test-tube-diagonal.js';
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import TrendingUp from 'lucide-react/dist/esm/icons/trending-up.js';
import TrendingDown from 'lucide-react/dist/esm/icons/trending-down.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import User from 'lucide-react/dist/esm/icons/user.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import Package from 'lucide-react/dist/esm/icons/package.js';
import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.js';
import Sparkles from 'lucide-react/dist/esm/icons/sparkles.js';
import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { TablePagination } from '@/components/ui/table-pagination';
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { Table } from '@/components/ui/table';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { useRouteTableState } from '@/shared/hooks/useRouteTableState';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import {
  LabEmptyState,
  LabSearchField,
  LabTableSkeleton,
  LabToolbar,
  labTableClassName,
  labTableHeaderClassName,
} from '@/features/laboratory/components';
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

import format from "date-fns/format";
import { useAuth } from "@/lib/auth";
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { validId } from '@/features/laboratory/administration/model';
import { orderVerificationHint } from '@/features/laboratory/verification/hints';
import { OrderVerificationAction, ResultVerificationAction, VerificationFlowProvider } from '@/features/laboratory/verification/VerificationFlow';
import {
  usePaginatedLabResults,
  useLabResult,
  useLabInterpretation,
  useVerifyLabResult,
  useBulkVerifyLabResults,
} from "@/features/laboratory/hooks";
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { toast } from "sonner";

const RESULTS_PAGE_SIZE = 100;
const LAB_RESULT_TABS = ['all', 'critical'];

const RESULT_VERIFICATION_OPTIONS = [
  { value: "all", label: "Any verification" },
  { value: "verified", label: "Verified" },
  { value: "pending", label: "Pending Verification" },
];

function isCriticalLabFlag(flag) {
  return ["critical", "critical_low", "critical_high"].includes(flag);
}

function formatLabResultDate(dateString) {
  if (!dateString) return "-";
  try {
    return format(new Date(dateString), "MMM d, yyyy h:mm a");
  } catch {
    return "-";
  }
}

function getLabResultFlagConfig(flag) {
  const configs = {
    unassessed: { label: "Not assessed", className: "text-muted-foreground", icon: null },
    critical: { label: "Critical", className: "text-destructive font-semibold", icon: AlertTriangle },
    normal: { label: "Normal", className: "text-chronicle-emerald", icon: null },
    low: { label: "Low", className: "text-[var(--chronicle-amber-foreground)]", icon: TrendingDown },
    high: { label: "High", className: "text-[var(--chronicle-amber-foreground)]", icon: TrendingUp },
    critical_low: {
      label: "Critical Low",
      className: "text-destructive font-semibold",
      icon: AlertTriangle,
    },
    critical_high: {
      label: "Critical High",
      className: "text-destructive font-semibold",
      icon: AlertTriangle,
    },
    abnormal: {
      label: "Abnormal",
      className: "text-[var(--chronicle-amber-foreground)]",
      icon: AlertTriangle,
    },
  };
  return configs[flag] || configs.normal;
}

function getInterpretationConfidenceConfig(band) {
  const configs = {
    normal: {
      label: "Normal",
      className: "badge-chronicle-emerald",
    },
    advisory: {
      label: "Advisory",
      className: "badge-chronicle-amber",
    },
    needs_review: {
      label: "Needs Review",
      className: "badge-chronicle-rose",
    },
    fallback: {
      label: "Fallback",
      className: "badge-chronicle-rose",
    },
  };
  return configs[band] || configs.needs_review;
}

function useGroupedLabResults(results) {
  return useMemo(() => {
    const groups = {};

    for (const result of results) {
      const groupKey = result.order_id || result.order_number;
      if (!groups[groupKey]) {
        groups[groupKey] = {
          order_id: result.order_id,
          order_number: result.order_number,
          patient_name: result.patient_name,
          patient_mrn: result.patient_mrn,
          patient_id: result.patient_id,
          ordering_provider: result.ordering_provider,
          results: [],
          panels: new Set(),
          performed_at: result.performed_at || result.entered_at,
          pendingCount: 0,
          hasUnverified: false,
          hasCritical: false,
          _key: result.order_id || result.order_number,
        };
      }

      groups[groupKey].results.push(result);

      if (result.panel_name) {
        groups[groupKey].panels.add(result.panel_name);
      }

      if (!result.is_verified) {
        groups[groupKey].pendingCount += 1;
        groups[groupKey].hasUnverified = true;
      }

      if (isCriticalLabFlag(result.flag)) {
        groups[groupKey].hasCritical = true;
      }
    }

    return Object.values(groups).sort(
      (a, b) => new Date(b.performed_at) - new Date(a.performed_at)
    );
  }, [results]);
}

function useLabResultsStats(results, groupedResults) {
  return useMemo(() => {
    const visible = results.length;
    const verified = results.filter((result) => result.is_verified).length;
    const pending = visible - verified;
    const critical = results.filter((result) => isCriticalLabFlag(result.flag)).length;
    const orders = groupedResults.length;

    return { visible, pending, critical, orders };
  }, [results, groupedResults]);
}

function useInterpretationDetails(activeInterpretation) {
  const interpretationPayload = activeInterpretation.data?.result || null;
  const interpretationConfidenceBand =
    activeInterpretation.data?.confidence_band || "needs_review";
  const interpretationConfidence =
    typeof activeInterpretation.data?.confidence === "number"
      ? Math.round(activeInterpretation.data.confidence * 100)
      : null;

  const interpretationResultItems = useMemo(() => {
    if (!interpretationPayload) return [];
    if (interpretationPayload.mode === "order") {
      return interpretationPayload.results || [];
    }
    if (interpretationPayload.result) {
      return [interpretationPayload.result];
    }
    return [];
  }, [interpretationPayload]);

  const interpretationSuggestedChecks = useMemo(() => {
    if (!interpretationPayload) return [];
    if (Array.isArray(interpretationPayload.suggested_next_checks)) {
      return interpretationPayload.suggested_next_checks;
    }
    if (Array.isArray(interpretationPayload.result?.suggested_next_checks)) {
      return interpretationPayload.result.suggested_next_checks;
    }
    return [];
  }, [interpretationPayload]);

  return {
    interpretationConfidence,
    interpretationConfidenceBand,
    interpretationPayload,
    interpretationResultItems,
    interpretationSuggestedChecks,
  };
}

function useLabResultVerification({ bulkVerifyMutation, verifyMutation }) {
  const [verifyDialogOpen, setVerifyDialogOpen] = useState(false);
  const [verifyMode, setVerifyMode] = useState("single");
  const [selectedResult, setSelectedResult] = useState(null);
  const selectedOrderIdRef = useRef(null);
  const selectedResultIdsRef = useRef([]);
  const [verificationNotes, setVerificationNotes] = useState("");

  const handleVerifyClick = useCallback((result) => {
    setVerifyMode("single");
    setSelectedResult(result);
    selectedOrderIdRef.current = null;
    setVerificationNotes("");
    setVerifyDialogOpen(true);
  }, []);

  const handleBatchVerifyClick = useCallback((group) => {
    setVerifyMode("order");
    setSelectedResult(null);
    selectedOrderIdRef.current = group.order_id;
    selectedResultIdsRef.current = group.results.reduce((resultIds, result) => {
      if (!result.is_verified) {
        resultIds.push(result.id);
      }
      return resultIds;
    }, []);
    setVerificationNotes("");
    setVerifyDialogOpen(true);
  }, []);

  const handleVerifySubmit = useCallback(async () => {
    try {
      if (verifyMode === "single" && selectedResult) {
        await verifyMutation.mutateAsync({
          id: selectedResult.id,
          verificationNotes: verificationNotes.trim() || undefined,
        });
        toast.success("Result verified successfully");
      } else if (verifyMode === "order") {
        const selectedOrderId = selectedOrderIdRef.current;
        const payload = selectedOrderId
          ? { order_id: selectedOrderId }
          : { result_ids: selectedResultIdsRef.current };

        if (verificationNotes.trim()) {
          payload.verification_notes = verificationNotes.trim();
        }

        const response = await bulkVerifyMutation.mutateAsync(payload);
        toast.success(response.message || "Results verified successfully");
      }

      setVerifyDialogOpen(false);
      setSelectedResult(null);
      selectedOrderIdRef.current = null;
      selectedResultIdsRef.current = [];
      setVerificationNotes("");
    } catch (err) {
      toast.error(err.message || "Failed to verify result");
    }
  }, [bulkVerifyMutation, selectedResult, verificationNotes, verifyMode, verifyMutation]);

  return {
    handleBatchVerifyClick,
    handleVerifyClick,
    handleVerifySubmit,
    isSubmitting: verifyMutation.isPending || bulkVerifyMutation.isPending,
    selectedResult,
    setVerificationNotes,
    setVerifyDialogOpen,
    verificationNotes,
    verifyDialogOpen,
    verifyMode,
  };
}

function createResultGroupColumns({
  aiInterpretationAvailable,
  canVerify,
  expandedOrders,
  onBatchVerify,
  onOrderInterpretation,
  onToggleOrderExpansion,
}) {
  return [
    {
      key: "patient",
      header: "Patient",
      width: "132px",
      render: (group) => (
        <div className="min-w-0 [overflow-wrap:anywhere]">
          {group.patient_name && group.patient_name !== group.patient_mrn && (
            <p className="font-medium text-foreground">{group.patient_name}</p>
          )}
          <p className={group.patient_name === group.patient_mrn ? "font-mono text-sm font-medium" : "font-mono text-xs text-muted-foreground"}>MRN: {group.patient_mrn || "No MRN"}</p>
        </div>
      ),
    },
    {
      key: "summary",
      header: "Tests on page",
      width: "142px",
      render: (group) => (
        <div className="space-y-1 [overflow-wrap:anywhere]">
          <p className="font-medium">
            {(group.results.find(row => isCriticalLabFlag(row.flag)) || group.results[0]).test_name || "Unnamed test"}
          </p>
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {group.results.length > 1 && <span>+{group.results.length - 1} more</span>}
            <LabResultGroupStatus group={group} />
            {group.hasCritical && <span>{group.hasUnverified ? `${group.pendingCount} pending` : "Verified"}</span>}
          </div>
          {group.panels.size > 0 && <LabResultPanelBadges panels={group.panels} />}
        </div>
      ),
    },
    {
      key: "order",
      header: "Order",
      width: "178px",
      render: (group) => (
        <div className="space-y-1 [overflow-wrap:anywhere]">
          <span className="font-mono text-xs text-primary">{group.order_number}</span>
          <p className="text-xs text-muted-foreground">{formatLabResultDate(group.performed_at)}</p>
          {group.ordering_provider && <p className="text-xs text-muted-foreground">{group.ordering_provider}</p>}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      width: aiInterpretationAvailable ? "254px" : "162px",
      render: (group) => (
        <LabResultGroupActions
          aiInterpretationAvailable={aiInterpretationAvailable}
          canVerify={canVerify}
          expandedOrders={expandedOrders}
          group={group}
          onBatchVerify={onBatchVerify}
          onOrderInterpretation={onOrderInterpretation}
          onToggleOrderExpansion={onToggleOrderExpansion}
        />
      ),
    },
  ];
}

function LabResultPanelBadges({ panels }) {
  const panelNames = Array.from(panels);

  return (
    <div className="flex flex-wrap gap-1">
      {panelNames.slice(0, 2).map((panel) => (
        <Badge key={panel} variant="outline" className="badge-chronicle-sky">
          {panel}
        </Badge>
      ))}
      {panelNames.length > 2 ? (
        <Badge variant="outline" className="text-xs">
          +{panelNames.length - 2}
        </Badge>
      ) : null}
    </div>
  );
}

function LabResultGroupStatus({ group }) {
  const unverifiedCount = group.pendingCount;
  const pendingLabel = group.results.length > 1 ? `${unverifiedCount} pending` : "Pending";
  if (group.hasCritical) {
    return (
      <Badge variant="outline" className="badge-chronicle-rose">
        <AlertTriangle className="size-4" aria-hidden="true" /> Critical
      </Badge>
    );
  }

  return (
    <Badge
      variant="outline"
      className={unverifiedCount === 0
        ? "badge-chronicle-emerald"
        : "badge-chronicle-amber"}
    >
      {unverifiedCount === 0 ? "Verified" : pendingLabel}
    </Badge>
  );
}

function LabResultGroupActions({
  aiInterpretationAvailable,
  canVerify,
  expandedOrders,
  group,
  onBatchVerify,
  onOrderInterpretation,
  onToggleOrderExpansion,
}) {
  // A page may show only verified rows while this order has pending results
  // elsewhere. Only the current whole-order rule can omit the redundant action.
  const nothingPending = isRustV2ApiMode() && !group.hasUnverified
    && orderVerificationHint(group.order_id, group.results).rule === 'no_pending_results';

  return (
    <div className="flex flex-wrap items-center gap-1">
      {aiInterpretationAvailable ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-xs"
          onClick={(event) => {
            event.stopPropagation();
            onOrderInterpretation(group);
          }}
        >
          <Sparkles className="mr-1 size-3" />
          Interpret
        </Button>
      ) : null}
      {isRustV2ApiMode() ? (
        !nothingPending && <OrderVerificationAction orderId={group.order_id} results={group.results} />
      ) : canVerify && group.hasUnverified ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-xs"
          onClick={(event) => {
            event.stopPropagation();
            onBatchVerify(group);
          }}
        >
          Verify All
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={expandedOrders.has(group._key)}
        className="h-8 px-2 text-xs"
        onClick={(event) => {
          event.stopPropagation();
          onToggleOrderExpansion(group._key);
        }}
      >
        {expandedOrders.has(group._key) ? "Hide" : "Details"}
      </Button>
    </div>
  );
}

function LabResultsHeader({ isFetching, isLoading, onRefresh, stats, countExact, totalCount }) {
  return (
    <PageHeader
      title="Lab Results"
      className="py-3"
      description={isLoading ? "Loading results…" : (
        <span>
          {countExact ? totalCount : `At least ${totalCount}`} matching {totalCount === 1 ? "result" : "results"}
          <span className="block text-muted-foreground">
            This page · {stats.visible} {stats.visible === 1 ? "result" : "results"} across {stats.orders} {stats.orders === 1 ? "order" : "orders"} · {stats.pending} pending ·{" "}
            <span className={cn("whitespace-nowrap", stats.critical > 0 && "text-destructive font-semibold")}>
              {stats.critical} critical
            </span>
          </span>
        </span>
      )}
      actions={(
        <Button
          variant="outline"
          size="sm"
          onClick={onRefresh}
          className="flex items-center gap-2"
          disabled={isFetching}
        >
          {isFetching ? (
            <LoadingSpinner className="h-4 w-8" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Refresh
        </Button>
      )}
    />
  );
}

function LabResultsTabs({ activeTab, onTabChange, stats }) {
  return (
    <LabToolbar className="py-2">
      <Tabs value={activeTab} onValueChange={onTabChange}>
        <TabsList className="h-auto flex-wrap bg-muted/50 p-1">
          <TabsTrigger value="all" className="min-h-10 px-2 text-sm">
            All Results
          </TabsTrigger>
          <TabsTrigger value="critical" className="min-h-10 px-2 text-sm">
            <AlertTriangle className="size-4" />
            Critical / Needs Review
            {stats.critical > 0 ? (
              <Badge variant="destructive" className="ml-2 h-5 px-1.5">
                {stats.critical}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </LabToolbar>
  );
}

function LabResultsFilters({
  hasActiveFilters,
  onClearFilters,
  onSearchChange,
  onVerificationFilterChange,
  searchQuery,
  verificationFilter,
}) {
  return (
    <LabToolbar className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="lab-results-search">Search lab results</label>
        <LabSearchField
          id="lab-results-search"
          placeholder="Patient, MRN, order or test"
          className="basis-60"
          value={searchQuery}
          onChange={onSearchChange}
        />

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <Select
            value={verificationFilter}
            onValueChange={onVerificationFilterChange}
          >
            <SelectTrigger aria-label="Verification status" className="w-[188px] text-sm">
              <SelectValue placeholder="Verification" />
            </SelectTrigger>
            <SelectContent>
              {RESULT_VERIFICATION_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {hasActiveFilters ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onClearFilters}
              className="ml-auto font-mono text-xs text-muted-foreground"
            >
              <X className="size-4 mr-1" />
              Clear
            </Button>
          ) : null}
        </div>
      </div>
    </LabToolbar>
  );
}

function LabResultsContent({
  activeTab,
  aiInterpretationAvailable,
  canVerify,
  columns,
  expandedOrders,
  filteredGroups,
  hasActiveFilters,
  isLoading,
  onBatchVerify,
  onClearFilters,
  onOrderInterpretation,
  onResultInterpretation,
  onToggleOrderExpansion,
  onVerifyResult,
  searchQuery,
  targetResult,
  targetResultId,
  targetResultLoading,
  verificationFilter,
}) {
  return (
    <div className="space-y-4 px-4 py-3 sm:px-6">
      {targetResultId ? (
        <TargetLabResultPanel isLoading={targetResultLoading} result={targetResult} />
      ) : null}

      {isLoading ? (
        <LabTableSkeleton rows={6} />
      ) : filteredGroups.length === 0 ? (
        <LabResultsEmptyState
          activeTab={activeTab}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={onClearFilters}
          searchQuery={searchQuery}
          verificationFilter={verificationFilter}
        />
      ) : (
        <VirtualizedTable
          aria-label="Lab results"
          rows={filteredGroups}
          rowKey={(group) => group._key}
          rowHeight={68}
          columns={columns}
          stickyColumn={1}
          onRowClick={(group) => onToggleOrderExpansion(group._key)}
          rowClassName="hover:bg-muted/30"
          className={cn(labTableClassName, "min-w-0")}
          headerClassName={labTableHeaderClassName}
          renderRowDetails={(group) => expandedOrders.has(group._key) ? (
            <ExpandedResultGroupCard
              aiInterpretationAvailable={aiInterpretationAvailable}
              canVerify={canVerify}
              group={group}
              onBatchVerify={onBatchVerify}
              onOrderInterpretation={onOrderInterpretation}
              onResultInterpretation={onResultInterpretation}
              onToggleOrderExpansion={onToggleOrderExpansion}
              onVerifyResult={onVerifyResult}
              targetResultId={targetResultId}
            />
          ) : null}
        />
      )}
    </div>
  );
}

function LabResultsEmptyState({
  activeTab,
  hasActiveFilters,
  onClearFilters,
  searchQuery,
  verificationFilter,
}) {
  return (
    <LabEmptyState
      icon={TestTube2}
      title="No results found"
      description={
        searchQuery || verificationFilter !== "all"
          ? "Try adjusting your filters to see more results."
          : activeTab === "critical"
            ? "No results are flagged as critical in this view."
            : "No lab results are available in this view."
      }
      action={hasActiveFilters ? (
        <Button
          variant="outline"
          size="sm"
          onClick={onClearFilters}
          className="font-mono text-xs"
        >
          Clear Filters
        </Button>
      ) : null}
    />
  );
}

function TargetLabResultPanel({ isLoading, result }) {
  if (isLoading) {
    return (
      <Card data-omni-target="loading" className="border-primary/30 bg-primary/5 py-0">
        <CardContent className="space-y-3 p-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-5 w-64" />
          <Skeleton className="h-4 w-48" />
        </CardContent>
      </Card>
    );
  }

  if (!result) {
    return (
      <Card data-omni-target="missing" className="bg-muted py-0">
        <CardContent className="p-4">
          <p className="text-sm font-medium text-foreground">Selected result is not available</p>
          <p className="mt-1 text-xs text-muted-foreground">
            It may have been removed or your current access may not include it.
          </p>
        </CardContent>
      </Card>
    );
  }

  const flag = isRustV2ApiMode() ? (result.is_critical ? "critical" : "unassessed") : result.flag || (result.is_critical ? "critical_high" : "normal");
  const flagConfig = getLabResultFlagConfig(flag);
  const FlagIcon = flagConfig.icon;

  return (
    <Card data-omni-target="true" className="border-primary/30 bg-primary/5 py-0">
      <CardContent className="grid gap-3 p-4 md:grid-cols-2 md:items-center">
        <div className="min-w-0">
          <p className="font-mono text-[11px] uppercase text-muted-foreground">Selected result</p>
          <h3 className="mt-1 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
            {result.test_name === '' ? 'Blank text' : result.test_name || "Lab result"}
          </h3>
          <OrderedDefinitionDetails definition={result.ordered_definition} currentLabel={result.test_name} />
          <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {result.patient_name === result.patient_mrn && result.patient_mrn ? `MRN: ${result.patient_mrn}` : result.patient_name || "Unknown patient"} · Order {result.order_number || result.order_id || "unknown"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          <Badge variant="outline" className={cn("text-xs", flagConfig.className)}>
            {FlagIcon && <FlagIcon className="size-4" aria-hidden="true" />}
            {flagConfig.label}
          </Badge>
          <span className={cn("font-mono text-sm [overflow-wrap:anywhere]", flagConfig.className)}>
            {result.value || "-"} {result.unit || ""}
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            {formatLabResultDate(result.entered_at || result.performed_at)}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function ExpandedResultGroupCard(props) {
  const { group } = props;
  if (!isRustV2ApiMode() || !validId(group.order_id) || !validId(group.patient_id)) {
    return <ExpandedResultDetails {...props} />;
  }
  return (
    <SelectedOrderDetail orderId={group.order_id} patientId={group.patient_id}>
      {order => {
        const selectedTests = new Map(order?.order_tests.map(row => [row.result?.id, row.test_id]));
        const exact = order && group.results.every(result => result.patient_id === group.patient_id
          && result.test_id && selectedTests.get(result.id) === result.test_id);
        return <ExpandedResultDetails {...props} detail={exact ? order : null} />;
      }}
    </SelectedOrderDetail>
  );
}

function ExpandedResultDetails({
  detail,
  aiInterpretationAvailable,
  canVerify,
  group,
  onBatchVerify,
  onOrderInterpretation,
  onResultInterpretation,
  onToggleOrderExpansion,
  onVerifyResult,
  targetResultId,
}) {
  const unverifiedCount = group.pendingCount;
  const panelNames = Array.from(group.panels);

  return (
    <div
      className={cn(
        "min-w-0 border-y border-border",
        group.hasCritical && "border-destructive bg-destructive/5"
      )}
    >
      <div className="px-3 py-3">
        <ExpandedResultGroupHeader
          aiInterpretationAvailable={aiInterpretationAvailable}
          canVerify={canVerify}
          group={group}
          onBatchVerify={onBatchVerify}
          onOrderInterpretation={onOrderInterpretation}
          onToggleOrderExpansion={onToggleOrderExpansion}
          panelNames={panelNames}
          unverifiedCount={unverifiedCount}
        />
      </div>

      <div className="px-3 pb-3 pt-0">
        <DeltaChecks order={detail}>
          {detail && <div className="pb-3"><LabPatientContext order={detail} showName showSpecimens /></div>}
          <ExpandedResultTable
            aiInterpretationAvailable={aiInterpretationAvailable}
            canVerify={canVerify}
            group={group}
            onResultInterpretation={onResultInterpretation}
            onVerifyResult={onVerifyResult}
            targetResultId={targetResultId}
          />
        </DeltaChecks>
        <div className="mt-2 flex justify-end text-xs text-muted-foreground">
          {formatLabResultDate(group.performed_at)}
        </div>
      </div>
    </div>
  );
}

function ExpandedResultGroupHeader({
  aiInterpretationAvailable,
  canVerify,
  group,
  onBatchVerify,
  onOrderInterpretation,
  onToggleOrderExpansion,
  panelNames,
  unverifiedCount,
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="min-w-0 flex-1 basis-64">
        <ExpandedResultPatientSummary group={group} panelNames={panelNames} unverifiedCount={unverifiedCount} />
      </div>

      {/* Repeat pending V2 actions only when the row controls can scroll out of view. */}
      <div className={cn(
        "flex min-w-0 flex-wrap items-center gap-2",
        isRustV2ApiMode() && unverifiedCount > 0 && "[.hms-table-viewport:not([data-overflow])_&]:hidden",
      )}>
        {aiInterpretationAvailable ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOrderInterpretation(group)}
            disabled={!group.order_id}
            className="text-xs"
          >
            <Sparkles className="mr-1 size-3" />
            Interpret Order
          </Button>
        ) : null}
        {isRustV2ApiMode() ? <OrderVerificationAction orderId={group.order_id} results={group.results} /> : canVerify && unverifiedCount > 0 ? (
          <Button
            size="sm"
            onClick={() => onBatchVerify(group)}
            className="text-sm"
          >
            <CheckCircle2 className="mr-1 size-3" />
            Verify All ({unverifiedCount})
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onToggleOrderExpansion(group._key)}
          className="text-muted-foreground"
        >
          <ChevronUp className="size-4" />
          <span className="ml-1 text-xs">Hide</span>
        </Button>
      </div>
    </div>
  );
}

function ExpandedResultPatientSummary({ group, panelNames, unverifiedCount }) {
  const { user } = useAuth();
  const canOpenChart = isRustV2ApiMode() && validId(group.patient_id) && canAccessPath(user, '/patients/:id/chronicle');
  const patientLabel = group.patient_name === group.patient_mrn && group.patient_mrn
    ? `MRN: ${group.patient_mrn}` : group.patient_name || 'Unknown Patient';
  return (
    <>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="font-display text-lg text-foreground [overflow-wrap:anywhere]">
          {canOpenChart ? (
            <Link to={`/patients/${group.patient_id}/chronicle`} className="transition-colors hover:text-primary">
              {patientLabel}
            </Link>
          ) : patientLabel}
        </span>
        {group.hasCritical ? (
          <Badge variant="outline" className="badge-chronicle-rose">
            <AlertTriangle className="mr-1 size-3" />
            Critical
          </Badge>
        ) : null}
        {unverifiedCount === 0 && group.results.length > 0 ? (
          <Badge variant="outline" className="badge-chronicle-emerald">
            <CheckCircle2 className="mr-1 size-3" />
            Verified
          </Badge>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {group.patient_name !== group.patient_mrn && (
          <span className="flex items-center gap-1 font-mono">
            <User className="size-3" />
            {group.patient_mrn || "No MRN"}
          </span>
        )}
        <span className="font-mono text-xs [overflow-wrap:anywhere]">Order: {group.order_number}</span>
        {group.ordering_provider ? (
          <span className="flex items-center gap-1">
            <Stethoscope className="size-3" />
            {group.ordering_provider}
          </span>
        ) : null}
      </div>
      {panelNames.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {panelNames.map((panel) => (
            <Badge
              key={panel}
              variant="outline"
              className="badge-chronicle-sky"
            >
              <Package className="mr-1 size-3" />
              {panel}
            </Badge>
          ))}
        </div>
      ) : null}
    </>
  );
}

function ExpandedResultTable({
  aiInterpretationAvailable,
  canVerify,
  group,
  onResultInterpretation,
  onVerifyResult,
  targetResultId,
}) {
  const showReference = group.results.some(result => result.reference_low != null || result.reference_high != null);
  return (
    <div className="rounded-lg border border-border">
      <Table stickyColumn={1} className={showReference ? "min-w-[760px]" : "min-w-[650px]"}>
        <thead className="bg-muted/50">
          <tr className="text-xs uppercase text-muted-foreground font-mono">
            <th className="px-4 py-2 text-left">Test</th>
            <th className="px-4 py-2 text-left">Result</th>
            {showReference && <th className="px-4 py-2 text-left">Reference</th>}
            <th className="px-4 py-2 text-left">Flag</th>
            <th className="px-4 py-2 text-left">Status</th>
            <th className="px-4 py-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {group.results.map((result) => (
            <ExpandedResultRow
              aiInterpretationAvailable={aiInterpretationAvailable}
              canVerify={canVerify}
              group={group}
              key={result.id}
              onResultInterpretation={onResultInterpretation}
              onVerifyResult={onVerifyResult}
              result={result}
              showReference={showReference}
              targetResultId={targetResultId}
            />
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function ExpandedResultRow({
  aiInterpretationAvailable,
  canVerify,
  group,
  onResultInterpretation,
  onVerifyResult,
  result,
  showReference,
  targetResultId,
}) {
  const flagConfig = getLabResultFlagConfig(result.flag);
  const FlagIcon = flagConfig.icon;
  const isTargetResult = Boolean(targetResultId) && String(result.id) === String(targetResultId);

  return (
    <tr
      data-omni-target={isTargetResult ? 'true' : undefined}
      className={cn(
        "text-sm",
        isCriticalLabFlag(result.flag) && "bg-destructive/5",
        isTargetResult && "bg-primary/5"
      )}
    >
      <td className="w-52 px-4 py-2.5 [overflow-wrap:anywhere]">
        <span className="font-medium">{result.test_name === '' ? 'Blank text' : result.test_name}</span>
        <OrderedDefinitionDetails definition={result.ordered_definition} currentLabel={result.test_name} />
        {result.test_code ? (
          <span className="ml-2 text-xs text-muted-foreground">
            ({result.test_code})
          </span>
        ) : null}
      </td>
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-1.5">
          {FlagIcon ? <FlagIcon className={cn("size-4", flagConfig.className)} /> : null}
          <span className={cn("font-mono whitespace-pre-wrap [overflow-wrap:anywhere]", flagConfig.className)}>
            {result.value} {result.unit}
          </span>
        </div>
        <PriorTestResult testId={result.test_id} />
      </td>
      {showReference && (
        <td className="px-4 py-2.5">
          <span className="font-mono text-xs text-muted-foreground">
            {result.reference_low ?? "—"} – {result.reference_high ?? "—"}
          </span>
        </td>
      )}
      <td className="px-4 py-2.5">
        <span className={cn("text-xs", flagConfig.className)}>{flagConfig.label}</span>
      </td>
      <td className="px-4 py-2.5">
        <LabResultVerificationBadge isVerified={result.is_verified} />
      </td>
      <td className="px-4 py-2.5 text-right">
        <div className="flex items-center justify-end gap-1">
          {aiInterpretationAvailable ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onResultInterpretation(result, group)}
              className="h-7 text-xs"
            >
              <Sparkles className="mr-1 size-3" />
              Interpret
            </Button>
          ) : null}
          {isRustV2ApiMode() ? <ResultVerificationAction result={result} /> : canVerify && !result.is_verified ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onVerifyResult(result)}
              className="h-7 text-xs"
            >
              <CheckCircle2 className="mr-1 size-3" />
              Verify
            </Button>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

function LabResultVerificationBadge({ isVerified }) {
  if (isVerified) {
    return (
      <Badge variant="outline" className="badge-chronicle-emerald">
        <CheckCircle2 className="mr-1 size-3" />
        Verified
      </Badge>
    );
  }

  return (
    <Badge variant="outline" className="badge-chronicle-amber">
      <Clock className="mr-1 size-3" />
      Pending
    </Badge>
  );
}

function LabResultsPagination({ countExact, hasNextPage, onPageChange, page, totalCount }) {
  if (totalCount <= RESULTS_PAGE_SIZE && !hasNextPage) return null;

  return (
    <div className="px-4 sm:px-6 pb-6">
      <TablePagination
        currentPage={page}
        totalCount={totalCount}
        pageSize={RESULTS_PAGE_SIZE}
        onPageChange={onPageChange}
        countExact={countExact}
        hasNextPage={hasNextPage}
        hasPrevPage={page > 1}
        itemLabel="results"
      />
    </div>
  );
}

function LabInterpretationDialog({
  activeInterpretation,
  interpretationConfidence,
  interpretationConfidenceBand,
  interpretationPayload,
  interpretationResultItems,
  interpretationSuggestedChecks,
  interpretAudience,
  interpretContext,
  interpretDialogOpen,
  onAudienceChange,
  onClose,
  onOpenChange,
}) {
  return (
    <Dialog open={interpretDialogOpen} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="font-display text-xl flex items-center gap-2">
            <Sparkles className="size-5 text-[var(--chronicle-amber-foreground)]" />
            AI Lab Interpretation
          </DialogTitle>
          <DialogDescription>
            Advisory output only. Clinical review is required before treatment
            or ordering decisions.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto [overflow-wrap:anywhere]">
          <InterpretationContextBadges interpretContext={interpretContext} />

          <Tabs value={interpretAudience} onValueChange={onAudienceChange}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="clinician">Clinician View</TabsTrigger>
              <TabsTrigger value="patient">Patient View</TabsTrigger>
            </TabsList>
          </Tabs>

          <InterpretationBody
            activeInterpretation={activeInterpretation}
            interpretationConfidence={interpretationConfidence}
            interpretationConfidenceBand={interpretationConfidenceBand}
            interpretationPayload={interpretationPayload}
            interpretationResultItems={interpretationResultItems}
            interpretationSuggestedChecks={interpretationSuggestedChecks}
          />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InterpretationContextBadges({ interpretContext }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {interpretContext?.patientName ? (
        <Badge variant="outline" className="text-xs">
          {interpretContext.patientName}
        </Badge>
      ) : null}
      {interpretContext?.orderNumber ? (
        <Badge variant="outline" className="text-xs font-mono">
          {interpretContext.orderNumber}
        </Badge>
      ) : null}
      {interpretContext?.testName ? (
        <Badge variant="outline" className="text-xs">
          {interpretContext.testName}
        </Badge>
      ) : null}
    </div>
  );
}

function InterpretationBody({
  activeInterpretation,
  interpretationConfidence,
  interpretationConfidenceBand,
  interpretationPayload,
  interpretationResultItems,
  interpretationSuggestedChecks,
}) {
  if (activeInterpretation.isLoading) {
    return (
      <div className="space-y-2 pt-2">
        <Skeleton className="h-5 w-56" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (activeInterpretation.isError) {
    return (
      <div className="rounded-lg bg-destructive/5 p-3">
        <p className="text-sm text-destructive">
          {activeInterpretation.error?.message || "Failed to load interpretation."}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => activeInterpretation.refetch()}
          className="mt-2"
        >
          Retry
        </Button>
      </div>
    );
  }

  if (!interpretationPayload) return null;

  return (
    <div className="space-y-3 pt-1">
      <InterpretationSummary
        activeInterpretation={activeInterpretation}
        interpretationConfidence={interpretationConfidence}
        interpretationConfidenceBand={interpretationConfidenceBand}
        interpretationPayload={interpretationPayload}
      />
      <InterpretationSuggestedChecks checks={interpretationSuggestedChecks} />
      <InterpretationResultBreakdown items={interpretationResultItems} />
      <InterpretationEvidence citations={activeInterpretation.data?.citations || []} />
    </div>
  );
}

function InterpretationSummary({
  activeInterpretation,
  interpretationConfidence,
  interpretationConfidenceBand,
  interpretationPayload,
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant="outline"
          className={cn("text-xs", getInterpretationConfidenceConfig(interpretationConfidenceBand).className)}
        >
          {getInterpretationConfidenceConfig(interpretationConfidenceBand).label}
        </Badge>
        {interpretationConfidence !== null ? (
          <Badge variant="outline" className="text-xs font-mono">
            Confidence {interpretationConfidence}%
          </Badge>
        ) : null}
        {activeInterpretation.data?.requires_human_review ? (
          <Badge variant="outline" className="badge-chronicle-amber">
            Human Review Required
          </Badge>
        ) : null}
      </div>

      <p className="text-sm leading-relaxed text-foreground">
        {interpretationPayload.summary || "No summary available."}
      </p>
    </>
  );
}

function InterpretationSuggestedChecks({ checks }) {
  if (checks.length === 0) return null;

  return (
    <div className="border-t pt-3">
      <h4 className="mb-2 text-sm font-semibold">
        Suggested Next Checks
      </h4>
      <ul className="space-y-1">
        {checks.slice(0, 4).map((item) => (
          <li key={item} className="text-sm text-foreground">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

function InterpretationResultBreakdown({ items }) {
  if (items.length === 0) return null;

  return (
    <div className="border-t pt-3">
      <h4 className="mb-2 text-sm font-semibold">
        Result Breakdown
      </h4>
      <div className="space-y-2">
        {items.slice(0, 6).map((item) => (
          <div
            key={item.result_id || `${item.test_code}:${item.performed_at}`}
            className="rounded-md border border-border/70 p-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">
                {item.test_name}
              </span>
              <Badge variant="outline" className="text-xs">
                {item.flag}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {item.summary}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function InterpretationEvidence({ citations }) {
  if (citations.length === 0) return null;

  return (
    <div className="border-t pt-3">
      <h4 className="mb-2 text-sm font-semibold">
        Evidence
      </h4>
      <div className="space-y-1">
        {citations.slice(0, 3).map((citation) => (
          <div
            key={`${citation.source}:${citation.result_id}:${citation.field}`}
            className="text-xs text-muted-foreground"
          >
            {citation.test_name}: {citation.value}
          </div>
        ))}
      </div>
    </div>
  );
}

function LabVerifyDialog({
  isSubmitting,
  onNotesChange,
  onOpenChange,
  onSubmit,
  selectedResult,
  verificationNotes,
  verifyDialogOpen,
  verifyMode,
}) {
  return (
    <AlertDialog open={verifyDialogOpen} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display text-xl">
            {verifyMode === "order"
              ? "Verify All Results"
              : "Verify Lab Result"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {verifyMode === "order"
              ? "Confirm that you have reviewed all results for this order and they are accurate."
              : "Confirm that you have reviewed this result and it is accurate."}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {verifyMode === "single" && selectedResult ? (
          <VerifySingleResultSummary selectedResult={selectedResult} />
        ) : null}

        {verifyMode === "order" ? (
          <div className="bg-muted/50 rounded-lg p-4 my-4">
            <p className="text-sm text-muted-foreground">
              This will verify all pending results for this order.
            </p>
          </div>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="verify-notes" className="text-sm font-medium">
            Verification Notes (Optional)
          </Label>
          <Textarea
            id="verify-notes"
            placeholder="Add any notes about this verification..."
            value={verificationNotes}
            onChange={(event) => onNotesChange(event.target.value)}
            className="min-h-[80px] resize-none"
          />
        </div>

        <AlertDialogFooter className="mt-4">
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={onSubmit}
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <>
                <LoadingSpinner className="size-4 mr-2" />
                Verifying…
              </>
            ) : (
              <>
                <CheckCircle2 className="size-4 mr-2" />
                {verifyMode === "order" ? "Verify All" : "Verify Result"}
              </>
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function VerifySingleResultSummary({ selectedResult }) {
  return (
    <div className="bg-muted/50 rounded-lg p-4 my-4 space-y-2">
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Test:</span>
        <span className="font-medium">{selectedResult.test_name}</span>
        <OrderedDefinitionStatus definition={selectedResult.ordered_definition} currentLabel={selectedResult.test_name} />
      </div>
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Result:</span>
        <span className="font-mono">
          {selectedResult.value} {selectedResult.unit}
        </span>
      </div>
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Flag:</span>
        <span className={getLabResultFlagConfig(selectedResult.flag).className}>
          {isRustV2ApiMode() ? getLabResultFlagConfig(selectedResult.flag).label : selectedResult.flag_display || selectedResult.flag}
        </span>
      </div>
    </div>
  );
}

/**
 * LabResultsPage - Lab results grouped by order with patient context
 *
 * Features:
 * - Results grouped by order (panel-centric view)
 * - Patient info and ordering provider visible
 * - Batch verification by order
 * - Individual result verification
 * - Filter by verification status, critical values
 */
function LabResultsPageContent({ tabParam }) {
  const { search: routeSearch } = useLocation();
  const routeSearchParams = useMemo(() => new URLSearchParams(routeSearch), [routeSearch]);
  const targetResultId = routeSearchParams.get("result") || "";
  const { user } = useAuth();
  const userRole = user?.role || "";
  const aiInterpretationAvailable = !isRustV2ApiMode();
  const [persistedResultsState, setPersistedResultsState, tableNavigation] = useRouteTableState('laboratory:resultsTable', {
    searchQuery: '',
    verificationFilter: 'all',
    page: 1,
  });

  // Can verify results
  const canVerify = ["admin", "lab_technician", "doctor", "physician"].includes(
    userRole
  );

  // State
  const [searchQuery, setSearchQuery] = useState("");
  const [verificationFilter, setVerificationFilter] = useState(
    persistedResultsState.verificationFilter || "all"
  );
  const [activeTab, setActiveTab] = useUrlEnumParam({
    param: tabParam,
    values: LAB_RESULT_TABS,
    defaultValue: 'all',
  });
  const [expandedOrders, setExpandedOrders] = useState(new Set());
  const [page, setPage] = useState(persistedResultsState.searchQuery ? 1 : persistedResultsState.page || 1);

  const debouncedSearchQuery = useDebounce(searchQuery.trim(), 300);
  const searchPending = searchQuery.trim() !== debouncedSearchQuery;

  // AI interpretation dialog state
  const [interpretDialogOpen, setInterpretDialogOpen] = useState(false);
  const [interpretAudience, setInterpretAudience] = useState("clinician");
  const [interpretContext, setInterpretContext] = useState(null);

  // Build query filters
  const queryFilters = useMemo(() => {
    const filters = {
      page,
      page_size: RESULTS_PAGE_SIZE,
    };

    if (debouncedSearchQuery) {
      filters.search = debouncedSearchQuery;
    }

    if (verificationFilter !== "all") {
      filters.is_verified = verificationFilter === "verified";
    }

    if (activeTab === "critical") {
      filters.critical_only = true;
    }

    return filters;
  }, [verificationFilter, activeTab, debouncedSearchQuery, page]);

  // Fetch results
  const { data: resultsData, error: resultsError, isLoading, isFetching, refetch } = usePaginatedLabResults(queryFilters, { searchPending });
  const { data: targetResult, error: targetError, isLoading: targetResultLoading, refetch: refetchTargetResult } = useLabResult(targetResultId);

  // Mutations
  const verifyMutation = useVerifyLabResult();
  const bulkVerifyMutation = useBulkVerifyLabResults();
  const {
    handleBatchVerifyClick,
    handleVerifyClick,
    handleVerifySubmit,
    isSubmitting,
    selectedResult,
    setVerificationNotes,
    setVerifyDialogOpen,
    verificationNotes,
    verifyDialogOpen,
    verifyMode,
  } = useLabResultVerification({ bulkVerifyMutation, verifyMutation });

  const interpretationResultId =
    interpretContext?.mode === "result" ? interpretContext.sourceId : null;
  const interpretationOrderId =
    interpretContext?.mode === "order" ? interpretContext.sourceId : null;

  const clinicianInterpretation = useLabInterpretation({
    resultId: interpretationResultId,
    orderId: interpretationOrderId,
    audience: "clinician",
    enabled: aiInterpretationAvailable && interpretDialogOpen && Boolean(interpretContext) && interpretAudience === "clinician",
  });

  const patientInterpretation = useLabInterpretation({
    resultId: interpretationResultId,
    orderId: interpretationOrderId,
    audience: "patient",
    enabled: aiInterpretationAvailable && interpretDialogOpen && Boolean(interpretContext) && interpretAudience === "patient",
  });

  // Process results data
  const results = useMemo(() => {
    const data = resultsData?.results || [];
    return Array.isArray(data) ? data : [];
  }, [resultsData]);
  const totalCount = resultsData?.count || 0;
  const countExact = resultsData?.count_exact !== false && resultsData?.total_is_lower_bound !== true;
  const resolvedPage = Number(resultsData?.page || page);

  useEffect(() => {
    if (resultsData?.cursor_missing && resolvedPage !== page) {
      setPage(resolvedPage);
      if (!debouncedSearchQuery) setPersistedResultsState({ page: resolvedPage });
    }
  }, [debouncedSearchQuery, page, resolvedPage, resultsData?.cursor_missing, setPersistedResultsState]);

  const groupedResults = useGroupedLabResults(results);

  const filteredGroups = groupedResults;

  useEffect(() => {
    if (!targetResultId) {
      return;
    }

    const targetGroup = groupedResults.find((group) =>
      group.results.some((result) => String(result.id) === String(targetResultId))
    );
    if (!targetGroup) {
      return;
    }

    setExpandedOrders((prev) => {
      if (prev.has(targetGroup._key)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(targetGroup._key);
      return next;
    });
  }, [groupedResults, targetResultId]);

  const stats = useLabResultsStats(results, groupedResults);

  const activeInterpretation =
    interpretAudience === "patient" ? patientInterpretation : clinicianInterpretation;

  const {
    interpretationConfidence,
    interpretationConfidenceBand,
    interpretationPayload,
    interpretationResultItems,
    interpretationSuggestedChecks,
  } = useInterpretationDetails(activeInterpretation);

  // Toggle order expansion
  const toggleOrderExpansion = useCallback((orderId) => {
    setExpandedOrders((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) {
        next.delete(orderId);
      } else {
        next.add(orderId);
      }
      return next;
    });
  }, []);

  const openResultInterpretation = useCallback((result, group) => {
    setInterpretAudience("clinician");
    setInterpretContext({
      mode: "result",
      sourceId: result.id,
      testName: result.test_name,
      orderNumber: group.order_number,
      patientName: group.patient_name,
    });
    setInterpretDialogOpen(true);
  }, []);

  const openOrderInterpretation = useCallback((group) => {
    if (!group.order_id) {
      toast.error("Order interpretation requires an order ID.");
      return;
    }

    setInterpretAudience("clinician");
    setInterpretContext({
      mode: "order",
      sourceId: group.order_id,
      orderNumber: group.order_number,
      patientName: group.patient_name,
      resultCount: group.results.length,
    });
    setInterpretDialogOpen(true);
  }, []);

  const resultGroupColumns = useMemo(() => createResultGroupColumns({
    aiInterpretationAvailable,
    canVerify,
    expandedOrders,
    onBatchVerify: handleBatchVerifyClick,
    onOrderInterpretation: openOrderInterpretation,
    onToggleOrderExpansion: toggleOrderExpansion,
  }), [
    aiInterpretationAvailable,
    canVerify,
    expandedOrders,
    handleBatchVerifyClick,
    openOrderInterpretation,
    toggleOrderExpansion,
  ]);

  // Handle clear filters
  const handleTabChange = (value) => {
    setActiveTab(value, tableNavigation({ searchQuery: "", page: 1 }));
    setPage(1);
  };

  const handleSearchChange = (event) => {
    const nextSearch = event.target.value;
    setSearchQuery(nextSearch);
    setPage(1);
    // Keep patient search text in this mounted view only.
    if (persistedResultsState.page !== 1 || persistedResultsState.searchQuery) {
      setPersistedResultsState({ searchQuery: "", page: 1 });
    }
  };

  const handleVerificationFilterChange = (value) => {
    setVerificationFilter(value);
    setPage(1);
    setPersistedResultsState({ searchQuery: "", verificationFilter: value, page: 1 });
  };

  const handleClearFilters = () => {
    setSearchQuery("");
    setVerificationFilter("all");
    setActiveTab("all", tableNavigation({ searchQuery: "", verificationFilter: "all", page: 1 }));
    setPage(1);
  };

  const handlePageChange = (nextPage) => {
    setPage(nextPage);
    if (!debouncedSearchQuery) setPersistedResultsState({ page: nextPage });
  };

  const hasActiveFilters = searchQuery.trim() || verificationFilter !== "all" || activeTab !== "all";

  const closeInterpretationDialog = () => {
    setInterpretDialogOpen(false);
    setInterpretAudience("clinician");
    setInterpretContext(null);
  };

  const handleInterpretationDialogOpenChange = (nextOpen) => {
    setInterpretDialogOpen(nextOpen);
    if (!nextOpen) {
      setInterpretAudience("clinician");
      setInterpretContext(null);
    }
  };

  if (resultsError || targetError) return (
    <PageShell>
      <PageHeader title="Lab Results" />
      <ObservationUnavailable onRetry={() => Promise.all([refetch(), ...(targetResultId ? [refetchTargetResult()] : [])])} />
    </PageShell>
  );

  return (
    <PageShell>
      <LabResultsHeader
        isFetching={isFetching}
        countExact={countExact}
        totalCount={totalCount}
        isLoading={isLoading}
        onRefresh={refetch}
        stats={stats}
      />

      <LabResultsTabs
        activeTab={activeTab}
        onTabChange={handleTabChange}
        stats={stats}
      />

      <LabResultsFilters
        hasActiveFilters={hasActiveFilters}
        onClearFilters={handleClearFilters}
        onSearchChange={handleSearchChange}
        onVerificationFilterChange={handleVerificationFilterChange}
        searchQuery={searchQuery}
        verificationFilter={verificationFilter}
      />

      <LabResultsContent
        activeTab={activeTab}
        aiInterpretationAvailable={aiInterpretationAvailable}
        canVerify={canVerify}
        columns={resultGroupColumns}
        expandedOrders={expandedOrders}
        filteredGroups={filteredGroups}
        hasActiveFilters={hasActiveFilters}
        isLoading={isLoading}
        onBatchVerify={handleBatchVerifyClick}
        onClearFilters={handleClearFilters}
        onOrderInterpretation={openOrderInterpretation}
        onResultInterpretation={openResultInterpretation}
        onToggleOrderExpansion={toggleOrderExpansion}
        onVerifyResult={handleVerifyClick}
        searchQuery={searchQuery}
        targetResult={targetResult}
        targetResultId={targetResultId}
        targetResultLoading={targetResultLoading}
        verificationFilter={verificationFilter}
      />

      <LabResultsPagination
        countExact={countExact}
        hasNextPage={Boolean(resultsData?.next)}
        onPageChange={handlePageChange}
        page={resolvedPage}
        totalCount={totalCount}
      />

      <LabInterpretationDialog
        activeInterpretation={activeInterpretation}
        interpretationConfidence={interpretationConfidence}
        interpretationConfidenceBand={interpretationConfidenceBand}
        interpretationPayload={interpretationPayload}
        interpretationResultItems={interpretationResultItems}
        interpretationSuggestedChecks={interpretationSuggestedChecks}
        interpretAudience={interpretAudience}
        interpretContext={interpretContext}
        interpretDialogOpen={interpretDialogOpen}
        onAudienceChange={setInterpretAudience}
        onClose={closeInterpretationDialog}
        onOpenChange={handleInterpretationDialogOpenChange}
      />

      {!isRustV2ApiMode() && <LabVerifyDialog
        isSubmitting={isSubmitting}
        onNotesChange={setVerificationNotes}
        onOpenChange={setVerifyDialogOpen}
        onSubmit={handleVerifySubmit}
        selectedResult={selectedResult}
        verificationNotes={verificationNotes}
        verifyDialogOpen={verifyDialogOpen}
        verifyMode={verifyMode}
      />}
    </PageShell>
  );
}

export default function LabResultsPage({ tabParam = 'tab' }) {
  const scope = useObservationScope();
  return <VerificationFlowProvider><LabResultsPageContent key={scope.rust ? scope.lifetimeScope : 'legacy'} tabParam={tabParam} /></VerificationFlowProvider>;
}
