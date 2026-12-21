import { resultEntrySpecimens } from '@/features/laboratory/specimens/resultEntrySpecimens';
import { SpecimenRejectionControl } from '@/features/laboratory/specimens/SpecimenRejectionControl';
import { specimenRejectionAvailable } from '@/features/laboratory/specimens/rejectionApi';
import { observationAdmitted } from '@/features/laboratory/ordered-definition/readScope';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useQueryClient } from '@tanstack/react-query';
import { applyLabOrderStatus } from '@/features/laboratory/hooks/applyLabOrderStatus';
import { useRustRealtime } from '@/hooks/websocket/useRustRealtime';
import { userHasCapability } from '@/shared/lib/access';
import { OrderedPanelsDetails } from '@/features/laboratory/ordered-definition/components/OrderedPanelsDetails';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { OrderedDefinitionDetails } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
import X from 'lucide-react/dist/esm/icons/x.js';
import TestTube2 from 'lucide-react/dist/esm/icons/test-tube-diagonal.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import Droplet from 'lucide-react/dist/esm/icons/droplet.js';
import ClipboardEdit from 'lucide-react/dist/esm/icons/clipboard-pen.js';
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

import format from "date-fns/format";
import { useLabOrder } from "@/features/laboratory/hooks";
import { CancelOrderDialog } from "./CancelOrderDialog";
import { SpecimenCollectionDialog } from "./SpecimenCollectionDialog";
import { LabResultEntrySlideOver } from "./LabResultEntrySlideOver";

const STATUS_CONFIG = {
  draft: { label: "Draft", className: "bg-stone-100 text-stone-700 border-stone-300", icon: FileText },
  ordered: { label: "Ordered", className: "bg-sky-100 text-sky-700 border-sky-300", icon: Clock },
  collected: { label: "Collected", className: "bg-amber-100 text-amber-700 border-amber-300", icon: CheckCircle2 },
  received: { label: "Received", className: "bg-violet-100 text-violet-700 border-violet-300", icon: CheckCircle2 },
  processing: { label: "Processing", className: "bg-indigo-100 text-indigo-700 border-indigo-300", icon: LoadingSpinner },
  completed: { label: "Completed", className: "bg-emerald-100 text-emerald-700 border-emerald-300", icon: CheckCircle2 },
  cancelled: { label: "Cancelled", className: "bg-rose-100 text-rose-700 border-rose-300", icon: XCircle },
};

const PRIORITY_CONFIG = {
  routine: { label: "Routine", className: "bg-stone-100 text-stone-600" },
  urgent: { label: "Urgent", className: "bg-amber-100 text-amber-700" },
  stat: { label: "STAT", className: "bg-rose-100 text-rose-700 font-semibold" },
};

function getStatusConfig(status) {
  return STATUS_CONFIG[status] || STATUS_CONFIG.draft;
}

function getPriorityConfig(priority) {
  return PRIORITY_CONFIG[priority] || PRIORITY_CONFIG.routine;
}

function formatDate(dateString) {
  if (!dateString) return "-";
  try {
    return format(new Date(dateString), "MMM d, yyyy h:mm a");
  } catch {
    return "-";
  }
}

function formatDob(dateString) {
  if (!dateString) return "-";
  try {
    return format(new Date(dateString), "MMM d, yyyy");
  } catch {
    return "-";
  }
}

function LabOrderSlideOverHeader({ order, onClose }) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 border-b border-border bg-card">
      <div className="flex min-w-0 items-center gap-3">
        <div className="p-2 rounded-lg bg-sky-100 dark:bg-sky-900/30">
          <TestTube2 className="size-5 text-sky-600 dark:text-sky-400" />
        </div>
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="font-display text-xl text-foreground">
            Lab Order Details
          </h2>
          {order && (
            <>
              <p className="text-sm font-medium">
                {order.patient_name && order.patient_name !== order.patient_mrn && <span>{order.patient_name} · </span>}
                <span className="font-mono">MRN: {order.patient_mrn || "Unavailable"}</span>
              </p>
              <p className="font-mono text-xs text-muted-foreground mt-0.5">
                Order {order.order_number}
              </p>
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
        <X className="size-4 mr-1.5" />
        Close
      </Button>
    </header>
  );
}

function LabOrderLoadingState() {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-32" />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
      <Skeleton className="h-40" />
    </div>
  );
}

function LabOrderNotFoundState() {
  return (
    <div className="flex flex-col items-center justify-center py-16">
      <TestTube2 className="size-12 text-muted-foreground/50 mb-4" />
      <p className="text-muted-foreground">Order not found</p>
    </div>
  );
}

function OrderBadges({ order }) {
  const statusConfig = getStatusConfig(order.status);
  const priorityConfig = getPriorityConfig(order.priority);

  return (
    <div className="flex items-center gap-3">
      <Badge
        variant="outline"
        className={cn("px-3 py-1", statusConfig.className)}
      >
        {order.status_display || statusConfig.label}
      </Badge>
      <Badge
        variant="outline"
        className={cn("px-3 py-1", priorityConfig.className)}
      >
        {order.priority_display || priorityConfig.label}
      </Badge>
      {order.has_critical_results && (
        <Badge
          variant="outline"
          className="px-3 py-1 bg-rose-100 text-rose-700 border-rose-300"
        >
          <AlertTriangle className="size-3 mr-1" />
          Critical
        </Badge>
      )}
    </div>
  );
}

function PatientInformation({ order }) {
  if (order.v2_status && !order.patient_dob && !order.patient_gender && !order.patient_gender_display) return null;
  return (
    <div className="bg-card/50 rounded-lg border border-border p-4">
      <h3 className="font-heading text-sm font-medium text-muted-foreground mb-3">
        Patient Information
      </h3>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <User className="size-4 text-muted-foreground" />
          <span className="font-display text-lg">{order.patient_name}</span>
        </div>
        <div className="font-mono text-xs text-muted-foreground">
          MRN: {order.patient_mrn || "-"}
        </div>
        <div className="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
          <div>
            <span className="font-mono uppercase tracking-[0.2em] text-[10px]">DOB</span>
            <p className="mt-1 text-foreground">{formatDob(order.patient_dob)}</p>
          </div>
          <div>
            <span className="font-mono uppercase tracking-[0.2em] text-[10px]">Gender</span>
            <p className="mt-1 text-foreground">
              {order.patient_gender_display || order.patient_gender || "-"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function OrderInformation({ order }) {
  return (
    <div className="bg-card/50 rounded-lg border border-border p-4">
      <h3 className="font-heading text-sm font-medium text-muted-foreground mb-3">
        Order Information
      </h3>
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <span className="text-muted-foreground">Ordered By:</span>
          <p className="font-medium">{order.ordering_provider_name || "Unavailable"}</p>
        </div>
        <div>
          <span className="text-muted-foreground">Order Date:</span>
          <p className="font-mono text-xs">{formatDate(order.ordered_at || order.created_at)}</p>
        </div>
        {order.fasting_required && (
          <div className="col-span-2">
            <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
              Fasting Required
            </Badge>
          </div>
        )}
        {order.clinical_notes && (
          <div className="col-span-2">
            <span className="text-muted-foreground">Clinical Notes:</span>
            <p className="mt-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{order.clinical_notes}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function TestsOrdered({ tests }) {
  return (
    <div className="bg-card/50 rounded-lg border border-border p-4">
      <h3 className="font-heading text-sm font-medium text-muted-foreground mb-3">
        Tests Ordered ({tests?.length || 0})
      </h3>
      <div className="space-y-2">
        {tests?.map((orderTest, index) => (
          <div
            key={orderTest.id || index}
            className="flex items-center justify-between py-2 px-3 bg-background rounded-md"
          >
            <div className="min-w-0 flex-1 space-y-2">
              <span className="break-words text-sm font-medium [overflow-wrap:anywhere]">
                {orderTest.test?.ordered_definition?.state === 'captured' ? (orderTest.test.name === '' ? 'Blank text' : orderTest.test.name) : orderTest.test?.name || orderTest.test?.short_name || "Unknown Test"}
              </span>
              {orderTest.test?.code && (
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  ({orderTest.test.code})
                </span>
              )}
              <OrderedDefinitionDetails definition={orderTest.test?.ordered_definition} currentLabel={orderTest.test?.name} />
            </div>
            {(orderTest.status_display || orderTest.status || orderTest.result?.status) && (
              <Badge variant="outline" className="text-xs capitalize">
                {orderTest.status_display || orderTest.status || orderTest.result?.status}
              </Badge>
            )}
          </div>
        ))}
        {(!tests || tests.length === 0) && (
          <p className="text-sm text-muted-foreground py-2">No tests in this order</p>
        )}
      </div>
    </div>
  );
}

function orderEvents(order) {
  // V2 created_at is an alias of ordered_at. Only present actual event times.
  const events = [
    ['created', 'Created', !order.v2_status && order.created_at],
    ['ordered', 'Ordered', order.ordered_at],
    ['collected', 'Collected', order.collected_at],
    ['received', 'Received', order.received_at],
    ['completed', 'Completed', order.completed_at],
    ['cancelled', 'Cancelled', order.cancelled_at],
  ];
  if (order.v2_status) {
    for (const specimen of order.specimens ?? []) {
      events.push([`specimen-${specimen.id}`, 'Specimen collected', specimen.collected_at]);
    }
    for (const row of order.order_tests ?? []) {
      if (row.result?.status === 'verified') {
        events.push([`verified-${row.id}`, `${row.test?.name || 'Result'} verified`, row.result.verified_at]);
      }
    }
  }
  return events.filter(([, , at]) => at && Number.isFinite(Date.parse(at)))
    .sort((a, b) => Date.parse(a[2]) - Date.parse(b[2]));
}

function StatusTimeline({ order }) {
  const events = orderEvents(order);
  return (
    <div className="bg-card/50 rounded-lg border border-border p-4">
      <h3 className="font-heading text-sm font-medium text-muted-foreground mb-3">
        Status Timeline
      </h3>
      <ol className="space-y-3">
        {events.map(([key, label, at]) => (
          <li key={key} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="text-muted-foreground [overflow-wrap:anywhere]">{label}</span>
            <time className="font-mono text-xs" dateTime={at}>{formatDate(at)}</time>
          </li>
        ))}
      </ol>
      {order.v2_status && (
        <p className="mt-3 text-sm font-medium">
          Current status: {order.status_display || getStatusConfig(order.status).label}
        </p>
      )}
    </div>
  );
}

function SpecimensList({ order, canReject, onSpecimenResolved }) {
  const { specimens } = order;
  const candidates = canReject ? new Set(resultEntrySpecimens(order)) : null;
  if (!specimens || specimens.length === 0) return null;

  return (
    <div className="bg-card/50 rounded-lg border border-border p-4">
      <h3 className="font-heading text-sm font-medium text-muted-foreground mb-3">
        Specimens ({specimens.length})
      </h3>
      <div className="space-y-2">
        {specimens.map((specimen, index) => (
          <div
            key={specimen.id || index}
            className="flex items-center justify-between py-2 px-3 bg-background rounded-md"
          >
            <div className="flex items-center gap-3">
              <Droplet className="size-4 text-amber-500" />
              <div>
                <p className="text-sm font-medium capitalize">
                  {specimen.specimen_type}
                </p>
                <p className="font-mono text-xs text-muted-foreground">
                  {specimen.barcode}
                </p>
              </div>
            </div>
            <div className="text-right">
              <Badge
                variant="outline"
                className={cn(
                  "text-xs capitalize",
                  specimen.status === "rejected"
                    ? "bg-rose-100 text-rose-700"
                    : specimen.status === "received"
                    ? "bg-violet-100 text-violet-700"
                    : "bg-amber-100 text-amber-700"
                )}
              >
                {specimen.status}
              </Badge>
              {specimen.collected_at && (
                <p className="font-mono text-xs text-muted-foreground mt-1">
                  {formatDate(specimen.collected_at)}
                </p>
              )}
              {specimen.status === 'collected' && candidates?.has(specimen) && (
                <div className="mt-2">
                  <SpecimenRejectionControl
                    specimen={specimen}
                    order={order}
                    onResolved={onSpecimenResolved}
                  />
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CancellationReason({ order }) {
  if (order.status !== "cancelled" || !order.cancellation_reason) return null;

  return (
    <div className="bg-rose-50 dark:bg-rose-900/20 rounded-lg border border-rose-200 dark:border-rose-800 p-4">
      <h3 className="font-heading text-sm font-medium text-rose-700 dark:text-rose-400 mb-2">
        Cancellation Reason
      </h3>
      <p className="text-sm text-rose-600 dark:text-rose-300">
        {order.cancellation_reason}
      </p>
    </div>
  );
}

function LabOrderDetailContent({ order, canReject, onSpecimenResolved }) {
  return (
    <div className="space-y-6">
      <OrderBadges order={order} />
      <PatientInformation order={order} />
      <OrderInformation order={order} />
      {isRustV2ApiMode() && <OrderedPanelsDetails selection={order.selected_panels} />}
      <TestsOrdered tests={order.order_tests} />
      <StatusTimeline order={order} />
      <SpecimensList order={order} canReject={canReject} onSpecimenResolved={onSpecimenResolved} />
      <CancellationReason order={order} />
    </div>
  );
}

function LabOrderActionFooter({
  canCancel,
  canCollect,
  canEnterResults,
  onCollect,
  onEnterResults,
  onCancelOrder,
}) {
  if (!canCancel && !canCollect && !canEnterResults) return null;

  return (
    <footer className="px-6 py-4 border-t border-border bg-card">
      <div className="flex justify-between items-center gap-3">
        <div className="flex items-center gap-2">
          {canCollect && (
            <Button
              onClick={onCollect}
              className="font-medium"
            >
              <Droplet className="size-4 mr-2" />
              Collect Specimen
            </Button>
          )}

          {canEnterResults && (
            <Button
              onClick={onEnterResults}
              className="bg-sky-600 hover:bg-sky-700 text-white"
            >
              <ClipboardEdit className="size-4 mr-2" />
              Enter Results
            </Button>
          )}
        </div>

        <div>
          {canCancel && (
            <Button
              variant="destructive"
              onClick={onCancelOrder}
              className="bg-rose-600 hover:bg-rose-700"
            >
              <XCircle className="size-4 mr-2" />
              Cancel Order
            </Button>
          )}
        </div>
      </div>
    </footer>
  );
}

/**
 * LabOrderDetailSlideOver - Chronicle-styled slide-over for viewing lab order details
 *
 * Features:
 * - Full order details with tests list
 * - Status timeline
 * - Cancel order button (for non-completed orders)
 * - Patient and provider information
 */
const LabOrderDetailSlideOver = ({
  open,
  onClose,
  orderId,
  onOrderCancelled,
  onSpecimenCollected,
  onResultsEntered,
  onWorklistRefresh,
  worklistKey,
}) => {
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [collectDialogOpen, setCollectDialogOpen] = useState(false);
  const [resultEntryOpen, setResultEntryOpen] = useState(false);

  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data, isLoading, error, refetch, observationQueryKey: detailKey } = useLabOrder(open ? orderId : null);
  const realtimeOrderId = open && data && observationAdmitted(data) && typeof orderId === 'string'
    && data.id === orderId.toLowerCase() ? data.id : null;
  const order = open && (!isRustV2ApiMode() || realtimeOrderId) ? data : undefined;
  useRustRealtime('laboratory', Boolean(realtimeOrderId), () => {
    if (!realtimeOrderId || !observationAdmitted(order)) return;
    // An earlier HTTP request can have observed a state older than this hint.
    void refetch({ cancelRefetch: true });
    void onWorklistRefresh?.({ cancelRefetch: true });
  }, realtimeOrderId, delta => applyLabOrderStatus(queryClient, {
    detailKey, worklistKey, order, orderId: realtimeOrderId, facilityId: user?.accessContext?.facility_id,
  }, delta));

  const canCancel = order && !["completed", "cancelled"].includes(order.status);
  const specimenForResults = order?.specimens?.find(specimen => specimen.status !== 'rejected');
  const canCollect = order && (order.status === 'ordered'
    || (specimenRejectionAvailable() && !specimenForResults && order.specimens?.length > 0
      && ['collected', 'received', 'processing'].includes(order.status)));
  const canEnterResults = Boolean(specimenForResults && ['received', 'processing'].includes(order.status));
  const network = useReadOnlyMode({ optional: true });
  const canReject = Boolean(realtimeOrderId) && specimenRejectionAvailable()
    && network?.networkConfirmed === true && network?.isReadOnly === false
    && userHasCapability(user, 'laboratory.order.manage');

  const handleCancelSuccess = () => {
    refetch();
    onOrderCancelled?.();
  };

  const handleCollectSuccess = () => {
    refetch();
    onSpecimenCollected?.();
  };

  const handleResultsSuccess = () => {
    refetch();
    onResultsEntered?.();
  };

  return (
    <>
      <div
        inert={!open ? "" : undefined}
        className={cn(
          "fixed inset-y-0 right-0 z-[100] w-full lg:w-1/2 bg-background border-l border-border",
          "transform transition-transform duration-300 ease-in-out",
          "flex flex-col shadow-2xl",
          open ? "translate-x-0" : "translate-x-full"
        )}
      >
        <LabOrderSlideOverHeader order={order} onClose={onClose} />

        <div className="flex-1 overflow-y-auto p-6 chronicle-scrollbar">
          {error ? <ObservationUnavailable onRetry={refetch} /> : isLoading ? (
            <LabOrderLoadingState />
          ) : order ? (
            <LabOrderDetailContent order={order} canReject={canReject} onSpecimenResolved={refetch} />
          ) : (
            <LabOrderNotFoundState />
          )}
        </div>

        {order && (
          <LabOrderActionFooter
            canCancel={canCancel}
            canCollect={canCollect}
            canEnterResults={canEnterResults}
            onCollect={() => setCollectDialogOpen(true)}
            onEnterResults={() => setResultEntryOpen(true)}
            onCancelOrder={() => setCancelDialogOpen(true)}
          />
        )}
      </div>

      <CancelOrderDialog
        open={cancelDialogOpen}
        onOpenChange={setCancelDialogOpen}
        order={order}
        onSuccess={handleCancelSuccess}
      />

      <SpecimenCollectionDialog
        fromOrderPanel
        open={collectDialogOpen}
        onOpenChange={setCollectDialogOpen}
        order={order}
        onSuccess={handleCollectSuccess}
      />

      <LabResultEntrySlideOver
        open={resultEntryOpen && Boolean(specimenForResults)}
        onClose={() => setResultEntryOpen(false)}
        order={order}
        specimen={specimenForResults}
        onSuccess={handleResultsSuccess}
      />
    </>
  );
};

export { LabOrderDetailSlideOver };
export default LabOrderDetailSlideOver;
