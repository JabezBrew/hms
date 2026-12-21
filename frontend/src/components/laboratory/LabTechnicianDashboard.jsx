import { getLabOrderPriorityConfig } from '@/features/laboratory/components/orderBadges';
import { useObservationScope } from '@/features/laboratory/ordered-definition/readScope';
import { OrderedDefinitionStatus } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
import { orderReadyForResultEntry, resultEntrySpecimens } from '@/features/laboratory/specimens/resultEntrySpecimens';
import { SpecimenReceiptAction } from '@/features/laboratory/specimens/SpecimenReceiptAction';
/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import TestTube2 from 'lucide-react/dist/esm/icons/test-tube-diagonal.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Package from 'lucide-react/dist/esm/icons/package.js';
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check.js';
import Play from 'lucide-react/dist/esm/icons/play.js';
import Beaker from 'lucide-react/dist/esm/icons/beaker.js';
import { PageState } from '@/shared/components/page/PageState';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/shared/components/page/PageHeader';
import Droplet from 'lucide-react/dist/esm/icons/droplet.js';
import ShieldCheck from 'lucide-react/dist/esm/icons/shield-check.js';
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { VirtualizedList } from '@/components/ui/VirtualizedList';
import { TablePagination } from '@/components/ui/table-pagination';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import format from "date-fns/format";
import { useAuth } from "@/lib/auth";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { OrderVerificationAction, VerificationFlowProvider } from '@/features/laboratory/verification/VerificationFlow';
import {
  useLabOrders,
  useCollectLabOrder,
  useStartProcessingLabOrder,
  usePaginatedLabResults,
  useBulkVerifyLabResults,
} from "@/features/laboratory/hooks";
import { useDebounce } from '@/hooks/use-debounce';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { toast } from "sonner";
import { LabResultEntrySlideOver } from "./LabResultEntrySlideOver";
import SpecimenCollectionDialog from "./SpecimenCollectionDialog";

const LAB_WORKLIST_PAGE_SIZE = 24;

const ACTION_CONFIG = {
  collect: {
    title: "Collect Specimen",
    description: "Mark this order's specimen as collected and ready for processing",
    needsBarcode: true,
    buttonLabel: "Collect Specimen",
    icon: TestTube2,
  },
  start: {
    title: "Start Processing",
    description: "Receive the specimen in the lab and begin processing",
    needsBarcode: false,
    buttonLabel: "Start Processing",
    icon: Play,
  },
};

const LAB_TABS = [
  { id: 'ordered', label: 'Awaiting Collection' },
  { id: 'collected', label: 'Collected' },
  { id: 'processing', label: 'Processing' },
  { id: 'verify', label: 'Pending Verification' },
];
const LAB_TAB_VALUES = LAB_TABS.map((tab) => tab.id);
const processingLabel = () => isRustV2ApiMode() ? "Result Entry" : "Processing";

function buildLabOrderFilters({ status, expand, page, searchQuery }) {
  const search = searchQuery.trim();
  return {
    status,
    expand,
    page,
    page_size: LAB_WORKLIST_PAGE_SIZE,
    ...(search ? { search } : {}),
  };
}

function buildVerificationFilters({ page, searchQuery }) {
  const search = searchQuery.trim();
  return {
    is_verified: false,
    page,
    page_size: LAB_WORKLIST_PAGE_SIZE,
    ...(search ? { search } : {}),
  };
}

function buildVerificationGroups(unverifiedResults, currentStaffId) {
  const rows = unverifiedResults?.results || [];
  const map = new Map();
  for (const result of rows) {
    const key = result.order_id || result.order_test?.order;
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        order_number: result.order_number,
        patient_name: result.patient_name,
        patient_mrn: result.patient_mrn,
        ordering_provider_name: result.ordering_provider,
        results: [],
        canVerify: true,
      });
    }
    const group = map.get(key);
    group.results.push(result);
    if (!isRustV2ApiMode() && currentStaffId && result.performed_by && result.performed_by === currentStaffId) {
      group.canVerify = false;
    }
  }
  return Array.from(map.values());
}

function getLegacySpecimenForOrder(order) {
  return order?.specimens?.find((specimen) => specimen.status !== "rejected");
}

function worklistCount(page) {
  if (!page || page.count == null) return '—';
  return page.count_exact === false || page.total_is_lower_bound
    ? `${page.count}+`
    : page.count;
}

function LabWorklistSearch({ searchQuery, onSearchChange }) {
  return (
    <div className="relative">
      <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 size-4 text-muted-foreground" aria-hidden="true" />
      <Label htmlFor="lab-search" className="sr-only">Search by patient name, MRN, or order number</Label>
      <Input
        id="lab-search"
        placeholder="Patient, MRN or order number"
        value={searchQuery}
        onChange={onSearchChange}
        type="search"
        className="pl-10"
      />
    </div>
  );
}

function LabWorklistTabs({ orderCounts }) {
  return (
    <TabsList aria-label="Lab order status" className="grid h-auto w-full grid-cols-2 gap-1 @3xl:grid-cols-4">
      {LAB_TABS.map(tab => (
        <TabsTrigger
          key={tab.id}
          value={tab.id}
          className="min-h-10 min-w-0 flex-wrap gap-1 px-2 whitespace-normal [overflow-wrap:anywhere] data-[state=active]:text-primary"
        >
          {tab.id === 'processing' ? processingLabel() : tab.label}
          <span className="text-xs tabular-nums">{orderCounts[tab.id]}</span>
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

function WorklistOrderHeader({ order, showPriority = false }) {
  const priority = getLabOrderPriorityConfig(order.priority);
  const PriorityIcon = ['urgent', 'stat'].includes(order.priority) ? AlertTriangle : Clock;
  const showName = order.patient_name && order.patient_name !== order.patient_mrn;
  return (
    <header className="space-y-1 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold text-foreground">
          {showName && <span>{order.patient_name} · </span>}
          <span className="font-mono">MRN: {order.patient_mrn || 'Unavailable'}</span>
        </h2>
        {showPriority && (
          <span className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
            priority.className
          )}>
            <PriorityIcon className="size-3" aria-hidden="true" />
            {priority.label}
          </span>
        )}
        {order.created_at && (
          <span className="inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground @lg:ml-auto">
            <Calendar className="size-3" aria-hidden="true" />
            {format(new Date(order.created_at), "MMM dd, HH:mm")}
          </span>
        )}
      </div>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="min-w-0 font-mono">Order #{order.order_number}</span>
        {order.ordering_provider_name && (
          <span className="inline-flex items-center gap-1">
            <User className="size-3" aria-hidden="true" />
            {order.ordering_provider_name}
          </span>
        )}
      </p>
    </header>
  );
}

function VerificationGroupCard({ group, bulkVerify, verifyingOrderId, onVerifyOrder }) {
  const isVerifying = bulkVerify.isPending && verifyingOrderId === group.id;
  return (
    <article className="min-w-0 space-y-2 border-b border-border py-3">
      <WorklistOrderHeader order={group} />
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground mb-1.5">
          Results awaiting review ({group.results.length})
        </p>
        {group.results.map((result) => (
          <VerificationResultRow key={result.id} result={result} />
        ))}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2">
        {isRustV2ApiMode() ? <OrderVerificationAction orderId={group.id} results={group.results} /> : group.canVerify ? (
          <>
            <span className="text-xs text-muted-foreground">
              Must be verified by a different technician than the one who entered the results
            </span>
            <Button
              onClick={() => onVerifyOrder(group)}
              disabled={isVerifying}
            >
              <ShieldCheck className="size-3 mr-1.5" />
              {isVerifying ? "Verifying…" : "Verify All"}
            </Button>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">
            You entered these results — another technician must verify them.
          </span>
        )}
      </footer>
    </article>
  );
}

function VerificationResultRow({ result }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5 last:border-b-0">
      <div className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
        {result.test_name === '' ? 'Blank text' : result.test_name || result.test_code || "Test"}
        <OrderedDefinitionStatus definition={result.ordered_definition} currentLabel={result.test_name} />
      </div>
      <span className="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
        <span className="font-mono text-sm text-foreground">
          {result.value}{result.unit ? ` ${result.unit}` : ""}
        </span>
        {(result.is_critical || (result.flag && result.flag !== "normal")) && <VerificationResultFlag result={result} />}
      </span>
    </div>
  );
}

function VerificationResultFlag({ result }) {
  const critical = result.is_critical === true
    || (!result.ordered_definition && ['critical', 'critical_low', 'critical_high'].includes(result.flag));
  const label = result.ordered_definition
    ? (critical ? 'Critical' : 'Not assessed')
    : result.flag_display || result.flag || 'Critical';
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', critical
      ? 'badge-chronicle-rose font-semibold'
      : result.ordered_definition ? 'text-muted-foreground' : 'badge-chronicle-amber')}>
      {critical && <AlertTriangle className="size-4" aria-hidden="true" />}
      {label}
    </span>
  );
}

function LabOrderCard({ order, activeTab, onCollectClick, onActionClick, onEnterResults }) {
  return (
    <article className={cn(
      "min-w-0 space-y-2 border-b border-border py-3",
      order.priority === 'stat' && "border-l-4 border-l-destructive pl-3",
      order.priority === 'urgent' && "border-l-4 border-l-chronicle-amber pl-3"
    )}>
      <WorklistOrderHeader order={order} showPriority />
      {order.indication && <LabOrderIndication indication={order.indication} />}
      <LabOrderTests orderTests={order.order_tests} />
      {order.specimens && order.specimens.length > 0 && <LabOrderSpecimens specimens={order.specimens} />}
      <LabOrderActions
        activeTab={activeTab}
        order={order}
        onCollectClick={onCollectClick}
        onActionClick={onActionClick}
        onEnterResults={onEnterResults}
      />
    </article>
  );
}

function LabOrderIndication({ indication }) {
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <p className="text-xs font-medium text-muted-foreground mb-1">
        Clinical Indication
      </p>
      <p className="text-sm text-foreground">{indication}</p>
    </div>
  );
}

function LabOrderTests({ orderTests }) {
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground mb-1.5">
        Tests Ordered ({orderTests?.length || 0})
      </p>
      <div className="flex flex-wrap gap-2">
        {orderTests?.map((orderTest) => (
          <div
            key={orderTest.id}
            className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-sm text-foreground [overflow-wrap:anywhere]"
          >
            {orderTest.panel ? (
              <>
                <Package className="size-3 text-muted-foreground" />
                {orderTest.panel.name}
              </>
            ) : (
              <>
                <TestTube2 className="size-3 text-muted-foreground" />
                {orderTest.test?.name === '' ? 'Blank text' : orderTest.test?.name}
              </>
            )}
            <OrderedDefinitionStatus definition={orderTest.test?.ordered_definition} currentLabel={orderTest.test?.name} />
            {orderTest.result && (
              <CheckCircle2 className="size-3 text-chronicle-emerald ml-1" aria-label="Result entered" />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function LabOrderSpecimens({ specimens }) {
  const rust = isRustV2ApiMode();
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <p className="text-xs font-medium text-muted-foreground mb-1.5">
        Specimens
      </p>
      <div className="flex flex-wrap gap-2">
        {specimens.map((specimen) => (
          <span
            key={specimen.id}
            className="min-w-0 font-mono text-xs text-foreground"
          >
            {rust ? `${specimen.specimen_type} · ${specimen.status}` : specimen.barcode_number}
          </span>
        ))}
      </div>
    </div>
  );
}

function LabOrderActions({ activeTab, order, onCollectClick, onActionClick, onEnterResults }) {
  const rust = isRustV2ApiMode();
  const resultEntryTab = activeTab === "processing" || (rust && activeTab === "collected");
  const canEnterResults = rust
    ? orderReadyForResultEntry(order) && resultEntrySpecimens(order).length > 0
    : Boolean(getLegacySpecimenForOrder(order));
  const stageCopy = !rust && activeTab !== 'ordered'
    && (activeTab === 'collected' ? 'Ready for processing' : 'In progress');

  return (
    <footer className="flex flex-wrap items-center justify-between gap-2">
      {stageCopy && <span className="text-xs text-muted-foreground flex items-center gap-1">
        <Clock className="size-3" />
        {stageCopy}
      </span>}
      <div className="ml-auto flex flex-wrap gap-2">
        {activeTab === "ordered" && (
          <Button onClick={() => onCollectClick(order)}>
            <Droplet className="size-3 mr-1.5" />
            Collect Specimen
          </Button>
        )}
        {!rust && activeTab === "collected" && (
          <Button
            disabled={!onActionClick}
            onClick={() => onActionClick(order, "start")}
          >
            <Play className="size-3 mr-1.5" />
            Start Processing
          </Button>
        )}
        {rust && resultEntryTab && <SpecimenReceiptAction order={order} />}
        {resultEntryTab && (
          <Button
            onClick={() => onEnterResults?.(order)}
            aria-disabled={!onEnterResults || undefined}
            disabled={!canEnterResults}
            className="aria-disabled:bg-muted aria-disabled:text-muted-foreground"
          >
            <Beaker className="size-3 mr-1.5" />
            Enter Results
          </Button>
        )}
      </div>
    </footer>
  );
}

function LabWorklistPanel({
  activeTab,
  activeOrdersResponse,
  activePage,
  activeTotalCount,
  filteredOrders,
  isActiveLoading,
  searching,
  clearSearch,
  verificationGroups,
  bulkVerify,
  verifyingOrderId,
  onActionClick,
  onCollectClick,
  onEnterResults,
  onPageChange,
  onVerifyOrder,
}) {
  return (
    <TabsContent value={activeTab} className="min-w-0">
      {isActiveLoading ? (
        <PageState variant="loading" title="Loading worklist" fullHeight={false} />
      ) : !(activeTab === 'verify' ? verificationGroups : filteredOrders).length ? (
        <PageState
          variant="empty"
          fullHeight={false}
          title={searching ? 'No matches in this category' :
            activeTab === 'verify' ? 'No results pending verification' : 'No orders in this category'}
          action={searching && <Button variant="outline" onClick={clearSearch}>Clear search</Button>}
        />
      ) : activeTab === "verify" ? (
        <VerificationGroupList
          groups={verificationGroups}
          bulkVerify={bulkVerify}
          verifyingOrderId={verifyingOrderId}
          onVerifyOrder={onVerifyOrder}
        />
      ) : (
        <LabOrderList
          orders={filteredOrders}
          activeTab={activeTab}
          onActionClick={onActionClick}
          onCollectClick={onCollectClick}
          onEnterResults={onEnterResults}
        />
      )}
      <TablePagination
        currentPage={activePage}
        totalCount={activeTotalCount}
        pageSize={LAB_WORKLIST_PAGE_SIZE}
        countExact={activeOrdersResponse?.count_exact !== false && activeOrdersResponse?.total_is_lower_bound !== true}
        hasNextPage={Boolean(activeOrdersResponse?.next)}
        hasPrevPage={Boolean(activeOrdersResponse?.previous)}
        onPageChange={onPageChange}
        itemLabel={activeTab === "verify" ? "results" : "orders"}
      />
    </TabsContent>
  );
}

function WorklistCards({ items, renderItem }) {
  if (items.length < 40) return items.map(renderItem);
  return (
    <VirtualizedList
      items={items}
      getItemKey={item => item.id}
      gap={0}
      estimateSize={230}
      renderItem={renderItem}
    />
  );
}

function VerificationGroupList({ groups, bulkVerify, verifyingOrderId, onVerifyOrder }) {
  const renderCard = (group) => (
    <VerificationGroupCard
      key={group.id}
      group={group}
      bulkVerify={bulkVerify}
      verifyingOrderId={verifyingOrderId}
      onVerifyOrder={onVerifyOrder}
    />
  );
  return <WorklistCards items={groups} renderItem={renderCard} />;
}

function LabOrderList({ orders, activeTab, onActionClick, onCollectClick, onEnterResults }) {
  const renderCard = (order) => (
    <LabOrderCard
      key={order.id}
      order={order}
      activeTab={activeTab}
      onActionClick={onActionClick}
      onCollectClick={onCollectClick}
      onEnterResults={onEnterResults}
    />
  );
  return <WorklistCards items={orders} renderItem={renderCard} />;
}

function LabActionDialog({
  actionDialogOpen,
  currentAction,
  selectedOrder,
  specimenBarcode,
  collectionNotes,
  collectOrder,
  startProcessing,
  onActionDialogOpenChange,
  onActionSubmit,
  onCollectionNotesChange,
  onSpecimenBarcodeChange,
}) {
  return (
    <Dialog open={actionDialogOpen} onOpenChange={onActionDialogOpenChange}>
      <DialogContent className="bg-card border-border">
        <DialogHeader>
          <DialogTitle className="font-display text-xl text-foreground">
            {ACTION_CONFIG[currentAction]?.title}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs text-muted-foreground">
            {ACTION_CONFIG[currentAction]?.description}
          </DialogDescription>
        </DialogHeader>

        {selectedOrder && (
          <LabActionDialogBody
            currentAction={currentAction}
            selectedOrder={selectedOrder}
            specimenBarcode={specimenBarcode}
            collectionNotes={collectionNotes}
            onCollectionNotesChange={onCollectionNotesChange}
            onSpecimenBarcodeChange={onSpecimenBarcodeChange}
          />
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onActionDialogOpenChange(false)}
            disabled={collectOrder.isPending || startProcessing.isPending}
            className="font-mono text-xs"
          >
            Cancel
          </Button>
          <Button
            onClick={onActionSubmit}
            disabled={
              (ACTION_CONFIG[currentAction]?.needsBarcode && !specimenBarcode) ||
              collectOrder.isPending ||
              startProcessing.isPending
            }
          >
            {collectOrder.isPending || startProcessing.isPending ? "Processing..." : ACTION_CONFIG[currentAction]?.buttonLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LabActionDialogBody({
  currentAction,
  selectedOrder,
  specimenBarcode,
  collectionNotes,
  onCollectionNotesChange,
  onSpecimenBarcodeChange,
}) {
  return (
    <div className="py-4 space-y-4">
      <div className="bg-background/50 border border-border rounded-lg p-4">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Order Number</span>
            <span className="font-mono text-sm text-foreground [overflow-wrap:anywhere]">
              #{selectedOrder.order_number}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Patient</span>
            <span className="font-display text-sm text-foreground">
              {selectedOrder.patient_name}
            </span>
          </div>
        </div>
      </div>

      {ACTION_CONFIG[currentAction]?.needsBarcode && (
        <div className="space-y-2">
          <Label htmlFor="specimen_barcode" className="font-mono text-xs text-muted-foreground">
            Specimen Barcode *
          </Label>
          <Input
            id="specimen_barcode"
            placeholder="Scan or enter barcode..."
            value={specimenBarcode}
            onChange={onSpecimenBarcodeChange}
            className="font-mono"
          />
        </div>
      )}

      {currentAction === "collect" && (
        <div className="space-y-2">
          <Label htmlFor="collection_notes" className="font-mono text-xs text-muted-foreground">
            Collection Notes (Optional)
          </Label>
          <Textarea
            id="collection_notes"
            placeholder="Any notes about the collection..."
            value={collectionNotes}
            onChange={onCollectionNotesChange}
            className="min-h-[80px]"
          />
        </div>
      )}
    </div>
  );
}

/**
 * LabTechnicianDashboard - Lab technician worklist and workflow management
 *
 * Features:
 * - Orders grouped by workflow status
 * - Native specimen receipt and direct result entry
 * - Result entry form for completed tests
 * - Patient and order search
 * - Priority highlighting
 * - Specimen barcode tracking
 * - Chronicle design system styling
 */
const LabTechnicianDashboardContent = () => {
  const { user } = useAuth();
  const currentStaffId = user?.staffId || null;
  const [activeTab, setActiveTab] = useUrlEnumParam({
    param: 'tab',
    values: LAB_TAB_VALUES,
    defaultValue: 'ordered',
  });
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebounce(searchQuery.trim(), 250);
  const searchPending = searchQuery.trim() !== debouncedSearchQuery;
  const [orderedPage, setOrderedPage] = useState(1);
  const [collectedPage, setCollectedPage] = useState(1);
  const [processingPage, setProcessingPage] = useState(1);
  const [verifyPage, setVerifyPage] = useState(1);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [actionDialogOpen, setActionDialogOpen] = useState(false);
  const [currentAction, setCurrentAction] = useState(null);
  const [resultEntryOpen, setResultEntryOpen] = useState(false);
  const [collectDialogOpen, setCollectDialogOpen] = useState(false);
  const [orderToCollect, setOrderToCollect] = useState(null);
  const [verifyingOrderId, setVerifyingOrderId] = useState(null);

  // Form states
  const [specimenBarcode, setSpecimenBarcode] = useState("");
  const [collectionNotes, setCollectionNotes] = useState("");

  const resetWorklistPages = () => {
    setOrderedPage(1);
    setCollectedPage(1);
    setProcessingPage(1);
    setVerifyPage(1);
  };

  const handleSearchChange = (value) => {
    setSearchQuery(value);
    resetWorklistPages();
  };

  // API queries - Full lab workflow in one worklist: ordered → collected → processing
  // Include expand=tests to get full order_tests array with test details.
  const orderedFilters = buildLabOrderFilters({
    status: "ordered",
    expand: "tests",
    page: orderedPage,
    searchQuery: debouncedSearchQuery,
  });
  const collectedFilters = buildLabOrderFilters({
    status: "collected",
    expand: "tests,specimens",
    page: collectedPage,
    searchQuery: debouncedSearchQuery,
  });
  const processingFilters = buildLabOrderFilters({
    status: "processing",
    expand: "tests,specimens",
    page: processingPage,
    searchQuery: debouncedSearchQuery,
  });
  const { data: orderedOrders, error: orderedError, refetch: orderedRefetch, isLoading: isOrderedLoading } = useLabOrders(orderedFilters, { searchPending });
  const { data: collectedOrders, error: collectedError, refetch: collectedRefetch, isLoading: isCollectedLoading } = useLabOrders(collectedFilters, { searchPending });
  const { data: processingOrders, error: processingError, refetch: processingRefetch, isLoading: isProcessingLoading } = useLabOrders(processingFilters, { searchPending });

  // Pending Verification: unverified results, grouped by order on the client.
  const verifyFilters = buildVerificationFilters({
    page: verifyPage,
    searchQuery: debouncedSearchQuery,
  });
  const { data: unverifiedResults, error: verifyError, refetch: verifyRefetch, isLoading: isVerifyLoading } = usePaginatedLabResults(verifyFilters, { searchPending });

  const verificationGroups = useMemo(() => {
    return buildVerificationGroups(unverifiedResults, currentStaffId);
  }, [unverifiedResults, currentStaffId]);

  // Mutations
  const collectOrder = useCollectLabOrder();
  const startProcessing = useStartProcessingLabOrder();
  const bulkVerify = useBulkVerifyLabResults();

  const handleVerifyOrder = async (group) => {
    setVerifyingOrderId(group.id);
    try {
      await bulkVerify.mutateAsync({ order_id: group.id });
      toast.success("Results verified", {
        description: `${group.results.length} result(s)`,
      });
    } catch (error) {
      const message = error?.response?.data?.error || error?.message || "Please try again";
      toast.error("Verification failed", { description: message });
    } finally {
      setVerifyingOrderId(null);
    }
  };

  const tabResponseMap = {
    ordered: orderedOrders,
    collected: collectedOrders,
    processing: processingOrders,
    verify: unverifiedResults,
  };
  const tabLoadingMap = {
    ordered: isOrderedLoading,
    collected: isCollectedLoading,
    processing: isProcessingLoading,
    verify: isVerifyLoading,
  };
  const tabPageMap = {
    ordered: orderedPage,
    collected: collectedPage,
    processing: processingPage,
    verify: verifyPage,
  };
  const tabSetPageMap = {
    ordered: setOrderedPage,
    collected: setCollectedPage,
    processing: setProcessingPage,
    verify: setVerifyPage,
  };
  const activeOrdersResponse = tabResponseMap[activeTab];
  const filteredOrders = activeOrdersResponse?.results || [];
  const activeTotalCount = activeOrdersResponse?.count || 0;
  const activePage = tabPageMap[activeTab];
  const isActiveLoading = searchPending || tabLoadingMap[activeTab];

  // Handle action click
  const handleActionClick = (order, action) => {
    setSelectedOrder(order);
    setCurrentAction(action);
    setSpecimenBarcode("");
    setCollectionNotes("");
    setActionDialogOpen(true);
  };

  // Handle action submit
  const handleActionSubmit = async () => {
    if (!selectedOrder) return;

    try {
      switch (currentAction) {
        case "collect":
          await collectOrder.mutateAsync({
            id: selectedOrder.id,
            specimenBarcode,
            collectionNotes,
          });
          toast.success("Specimen collected");
          break;

        case "start":
          // Start processing directly from collected (skip received status)
          await startProcessing.mutateAsync(selectedOrder.id);
          toast.success("Processing started");
          break;

        default:
          break;
      }

      setActionDialogOpen(false);
      setSelectedOrder(null);
      setCurrentAction(null);
    } catch (error) {
      toast.error("Action failed", {
        description: error.message || "Please try again",
      });
    }
  };

  // Handle bulk result entry - opens the slide-over for all tests in order
  const handleEnterResults = (order) => {
    setSelectedOrder(order);
    setResultEntryOpen(true);
  };

  // Handle collect click - opens the specimen collection dialog
  const handleCollectClick = (order) => {
    setOrderToCollect(order);
    setCollectDialogOpen(true);
  };

  const handleCollectSuccess = () => {
    setCollectDialogOpen(false);
    setOrderToCollect(null);
  };

  // Handle result entry success
  const handleResultEntrySuccess = () => {
    setResultEntryOpen(false);
    setSelectedOrder(null);
  };

  const orderCounts = Object.fromEntries(LAB_TABS.map(({ id }) => [
    id, searchPending || tabLoadingMap[id] ? '—' : worklistCount(tabResponseMap[id]),
  ]));

  const errors = [orderedError, collectedError, processingError, verifyError].filter(Boolean);
  // Conceal all selected records on denial, loss of scope or invalid proof.
  // An unrelated transport failure only replaces the queue.
  const accessUnconfirmed = errors.some(error => error.code !== 'laboratory_list_temporarily_unavailable');
  useEffect(() => {
    if (!accessUnconfirmed) return;
    setResultEntryOpen(false);
    setSelectedOrder(null);
    setOrderToCollect(null);
    setCollectDialogOpen(false);
    setActionDialogOpen(false);
    setSpecimenBarcode('');
    setCollectionNotes('');
  }, [accessUnconfirmed]);
  const retry = () => Promise.all([orderedRefetch(), collectedRefetch(), processingRefetch(), verifyRefetch()]);
  if (accessUnconfirmed) {
    return (
      <div className="space-y-3 px-4 py-4 sm:px-6">
        <PageHeader title="Laboratory Worklist" wrap={false} />
        <ObservationUnavailable onRetry={retry} />
      </div>
    );
  }

  return (
    <>
      <div className={cn('@container min-w-0 space-y-3 px-4 py-4 sm:px-6', resultEntryOpen && 'max-md:pb-[calc(4rem+env(safe-area-inset-bottom))] md:mr-[50vw]')}>
        <PageHeader title="Laboratory Worklist" wrap={false} />
        <LabWorklistSearch searchQuery={searchQuery} onSearchChange={event => handleSearchChange(event.target.value)} />
        {errors.length ? <ObservationUnavailable onRetry={retry} /> : (
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <LabWorklistTabs orderCounts={orderCounts} />
            <LabWorklistPanel
              activeTab={activeTab}
              activeOrdersResponse={activeOrdersResponse}
              activePage={activePage}
              activeTotalCount={activeTotalCount}
              filteredOrders={filteredOrders}
              isActiveLoading={isActiveLoading}
              searching={Boolean(searchQuery.trim())}
              clearSearch={() => handleSearchChange('')}
              verificationGroups={verificationGroups}
              bulkVerify={bulkVerify}
              verifyingOrderId={verifyingOrderId}
              onActionClick={resultEntryOpen ? null : handleActionClick}
              onCollectClick={handleCollectClick}
              onEnterResults={resultEntryOpen ? null : handleEnterResults}
              onPageChange={(newPage) => {
                if (newPage < 1) return;
                const setter = tabSetPageMap[activeTab];
                if (setter) setter(newPage);
              }}
              onVerifyOrder={handleVerifyOrder}
            />
          </Tabs>
        )}
      </div>

      <LabActionDialog
        actionDialogOpen={actionDialogOpen}
        currentAction={currentAction}
        selectedOrder={selectedOrder}
        specimenBarcode={specimenBarcode}
        collectionNotes={collectionNotes}
        collectOrder={collectOrder}
        startProcessing={startProcessing}
        onActionDialogOpenChange={setActionDialogOpen}
        onActionSubmit={handleActionSubmit}
        onCollectionNotesChange={(event) => setCollectionNotes(event.target.value)}
        onSpecimenBarcodeChange={(event) => setSpecimenBarcode(event.target.value)}
      />

      {/* Bulk Result Entry Slide-Over */}
      <LabResultEntrySlideOver
        fromWorklist
        open={resultEntryOpen && Boolean(selectedOrder)}
        onClose={() => {
          setResultEntryOpen(false);
          setSelectedOrder(null);
        }}
        order={selectedOrder}
        specimen={isRustV2ApiMode() ? undefined : getLegacySpecimenForOrder(selectedOrder)}
        onReviewChanged={options => Promise.all([collectedRefetch(options), processingRefetch(options)])}
        onSuccess={handleResultEntrySuccess}
      />

      {/* Specimen Collection Dialog */}
      <SpecimenCollectionDialog
        open={collectDialogOpen}
        onOpenChange={setCollectDialogOpen}
        order={orderToCollect}
        onSuccess={handleCollectSuccess}
      />
    </>
  );
};

function LabTechnicianDashboard(props) {
  const scope = useObservationScope();
  return <VerificationFlowProvider><LabTechnicianDashboardContent key={scope.rust ? scope.lifetimeScope : 'legacy'} {...props} /></VerificationFlowProvider>;
}

export default LabTechnicianDashboard;
