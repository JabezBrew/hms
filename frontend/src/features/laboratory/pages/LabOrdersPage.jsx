import { getLabOrderPriorityConfig, getLabOrderStatusConfig } from '@/features/laboratory/components/orderBadges';
import { ObservationUnavailable } from '@/features/laboratory/ordered-definition/components/ObservationUnavailable';
/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import TestTube2 from 'lucide-react/dist/esm/icons/test-tube-diagonal.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import UserRound from 'lucide-react/dist/esm/icons/user-round.js';
import { useEffect, useMemo, useState } from "react";
import { useLocation } from 'react-router-dom';
import format from 'date-fns/format';
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Badge } from "@/components/ui/badge";
import { TablePagination } from '@/components/ui/table-pagination';
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { useRouteTableState } from '@/shared/hooks/useRouteTableState';
import {
  LabEmptyState,
  LabSearchField,
  LabTableSkeleton,
  LabToolbar,
  labTableClassName,
  labTableHeaderClassName,
} from '@/features/laboratory/components';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LabOrderDetailSlideOver } from "@/components/laboratory";

import { useAuth } from "@/lib/auth";
import { usePaginatedLabOrders } from "@/features/laboratory/hooks";
import { usePractitioners } from "@/features/staff/hooks";
import { useDebounce } from '@/hooks/use-debounce';
import { useAfterInitialPaint } from '@/shared/hooks/useAfterInitialPaint';

const ORDERS_PAGE_SIZE = 24;

const LAB_ORDER_STATUS_OPTIONS = [
  { value: "all", label: "All Statuses" },
  { value: "ordered", label: "Ordered" },
  { value: "collected", label: "Collected" },
  { value: "received", label: "Received" },
  { value: "processing", label: "Processing" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

const LAB_ORDER_PRIORITY_OPTIONS = [
  { value: "all", label: "All Priorities" },
  { value: "routine", label: "Routine" },
  { value: "urgent", label: "Urgent" },
  { value: "stat", label: "STAT" },
];

const LAB_ORDER_COLUMNS = [
  {
    key: "patient",
    header: "Patient",
    width: "156px",
    render: (order) => (
      <div className="min-w-0">
        {order.patient_name && order.patient_name !== order.patient_mrn && (
          <p className="truncate font-medium text-foreground">{order.patient_name}</p>
        )}
        <p className="font-mono text-xs [overflow-wrap:anywhere]">MRN: {order.patient_mrn || "Unavailable"}</p>
      </div>
    ),
  },
  {
    key: "order",
    header: "Order",
    width: "212px",
    render: (order) => (
      <div className="min-w-0">
        <p className="font-mono text-xs font-medium text-primary [overflow-wrap:anywhere]">{order.order_number}</p>
        <p className="truncate text-xs text-muted-foreground">
          {formatLabOrderDate(order.ordered_at || order.created_at)}
        </p>
      </div>
    ),
  },
  {
    key: "provider",
    header: "Ordering Provider",
    width: "200px",
    render: (order) => (
      <span className="truncate text-sm text-muted-foreground">
        {order.ordering_provider_name || "Unknown"}
      </span>
    ),
  },
  {
    key: "tests",
    header: "Tests",
    width: "120px",
    headerClassName: "text-center",
    cellClassName: "text-center",
    render: (order) => `${order.test_count || 0}`,
  },
  {
    key: "priority",
    header: "Priority",
    width: "120px",
    render: (order) => {
      const priorityConfig = getLabOrderPriorityConfig(order.priority);
      return (
        <Badge variant="outline" className={cn("text-xs", priorityConfig.className)}>
          {priorityConfig.label}
        </Badge>
      );
    },
  },
  {
    key: "status",
    header: "Status",
    width: "140px",
    render: (order) => {
      const statusConfig = getLabOrderStatusConfig(order.status);
      return (
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="outline" className={cn("text-xs", statusConfig.className)}>
            {order.status_display || statusConfig.label}
          </Badge>
          {order.has_critical_results ? (
            <Badge variant="outline" className="badge-chronicle-rose">
              <AlertTriangle className="size-4" aria-hidden="true" /> Critical
            </Badge>
          ) : null}
        </div>
      );
    },
  },
  {
    key: "notes",
    header: "Notes",
    width: "180px",
    render: (order) => (
      <span className="truncate text-sm text-muted-foreground">
        {order.fasting_required ? "Fasting required" : "No special prep"}
      </span>
    ),
  },
];

// The V2 worklist does not supply provider or preparation information.
const V2_ORDER_COLUMNS = LAB_ORDER_COLUMNS.filter(({ key }) => key !== 'provider' && key !== 'notes');

function formatLabOrderDate(dateString) {
  if (!dateString) return "-";
  try {
    return format(new Date(dateString), "MMM d, yyyy h:mm a");
  } catch {
    return "-";
  }
}

function useLabOrderStats(orders, totalCount, countExact) {
  return useMemo(() => {
    const pending = orders.filter((order) =>
      ["ordered", "collected", "received"].includes(order.status)
    );
    const processing = orders.filter((order) => order.status === "processing");
    const completed = orders.filter((order) => order.status === "completed");
    const critical = orders.filter((order) => order.has_critical_results);

    return {
      total: countExact ? totalCount : `${totalCount}+`,
      visible: orders.length,
      pending: pending.length,
      processing: processing.length,
      completed: completed.length,
      critical: critical.length,
    };
  }, [orders, totalCount, countExact]);
}

function LabOrdersHeader({ isDoctor, isFetching, onRefresh, stats }) {
  return (
    <PageHeader
      title="Lab Orders"
      description={(
        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm tabular-nums">
          <span className="font-medium text-foreground">
            {stats.total} {isDoctor ? "matching orders placed by you" : "matching orders"}
          </span>
          <span>{stats.visible} on this page</span>
          <span>{stats.pending} pending</span>
          <span>{stats.processing} processing</span>
          <span>{stats.completed} completed</span>
          {stats.critical > 0 && (
            <span className="font-medium text-destructive">{stats.critical} critical on this page</span>
          )}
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

function LabOrdersFilters({
  hasActiveFilters,
  isLabStaff,
  onClearFilters,
  onDoctorFilterChange,
  onPriorityFilterChange,
  onSearchChange,
  onStatusFilterChange,
  practitioners,
  priorityFilter,
  searchQuery,
  selectedDoctorFilter,
  statusFilter,
}) {
  return (
    <LabToolbar className="@container py-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="lab-orders-search">Search by order number, patient name or MRN</label>
        <LabSearchField
          id="lab-orders-search"
          placeholder="Order, patient or MRN"
          className="min-w-[min(100%,15rem)]"
          value={searchQuery}
          onChange={onSearchChange}
        />

        <div className="flex flex-wrap items-center gap-2 w-full @lg:w-auto">
          {isLabStaff ? (
            <Select value={selectedDoctorFilter} onValueChange={onDoctorFilterChange}>
              <SelectTrigger aria-label="Ordering provider" className="w-full text-sm @lg:w-[185px]">
                <div className="flex items-center gap-2">
                  <UserRound className="size-4 text-muted-foreground" />
                  <SelectValue placeholder="Ordering Doctor" />
                </div>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Doctors</SelectItem>
                {practitioners.map((doc) => (
                  <SelectItem key={doc.id} value={doc.id}>
                    {doc.name || `Dr. ${doc.staff?.user?.last_name || "Unknown"}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          <Select value={statusFilter} onValueChange={onStatusFilterChange}>
            <SelectTrigger aria-label="Order status" className="min-w-0 flex-1 text-sm @lg:w-36 @lg:flex-none">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              {LAB_ORDER_STATUS_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={priorityFilter} onValueChange={onPriorityFilterChange}>
            <SelectTrigger aria-label="Order priority" className="min-w-0 flex-1 text-sm @lg:w-36 @lg:flex-none">
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              {LAB_ORDER_PRIORITY_OPTIONS.map((option) => (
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
              className="font-mono text-xs text-muted-foreground"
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

function LabOrdersContent({
  hasActiveFilters,
  isDoctor,
  isLoading,
  onClearFilters,
  onOrderClick,
  orders,
}) {
  return (
    <div className="px-4 py-3 sm:px-6">
      {isLoading ? (
        <LabTableSkeleton rows={6} />
      ) : orders.length === 0 ? (
        <LabEmptyState
          icon={TestTube2}
          title="No orders found"
          description={
            hasActiveFilters
              ? "Try adjusting your filters to see more orders."
              : isDoctor
                ? "You haven't placed any lab orders yet."
                : "No lab orders have been placed yet."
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
      ) : (
        <VirtualizedTable
          aria-label="Lab orders"
          stickyColumn={1}
          rows={orders}
          rowKey={(order) => order.id}
          rowHeight={68}
          columns={isRustV2ApiMode() ? V2_ORDER_COLUMNS : LAB_ORDER_COLUMNS}
          onRowClick={onOrderClick}
          rowClassName="hover:bg-muted/30"
          className={cn(labTableClassName, "min-w-0")}
          headerClassName={labTableHeaderClassName}
        />
      )}
    </div>
  );
}

function LabOrdersPagination({ countExact, hasNextPage, onPageChange, page, totalCount }) {
  if (totalCount <= ORDERS_PAGE_SIZE && !hasNextPage) return null;

  return (
    <div className="px-4 pb-3 sm:px-6">
      <TablePagination
        currentPage={page}
        totalCount={totalCount}
        pageSize={ORDERS_PAGE_SIZE}
        onPageChange={onPageChange}
        countExact={countExact}
        hasNextPage={hasNextPage}
        hasPrevPage={page > 1}
        itemLabel="orders"
      />
    </div>
  );
}

/**
 * LabOrdersPage - Lab orders list for clinicians
 *
 * Features:
 * - Chronicle-style order cards
 * - Doctors automatically see only their orders
 * - Lab staff/admins can filter by ordering doctor
 * - Search and filter by status, priority
 * - Stats header showing order counts
 * - Grid/list view toggle
 */
export default function LabOrdersPage() {
  const { search: routeSearch } = useLocation();
  const routeSearchParams = useMemo(() => new URLSearchParams(routeSearch), [routeSearch]);
  const targetOrderId = routeSearchParams.get("order") || "";
  const { user } = useAuth();
  const userRole = user?.role || "";
  const [persistedOrdersState, setPersistedOrdersState] = useRouteTableState('laboratory:ordersTable', {
    statusFilter: 'all',
    priorityFilter: 'all',
    selectedDoctorFilter: 'all',
    page: 1,
  });

  // Determine user type
  const isDoctor = ["doctor", "physician", "practitioner", "inpatient_doctor"].includes(userRole);
  const isLabStaff = ["lab_technician", "lab_tech", "laboratory", "admin"].includes(userRole);

  // State
  // Names and identifiers must stay out of browser history.
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState(persistedOrdersState.statusFilter || "all");
  const [priorityFilter, setPriorityFilter] = useState(persistedOrdersState.priorityFilter || "all");
  const [selectedDoctorFilter, setSelectedDoctorFilter] = useState(
    persistedOrdersState.selectedDoctorFilter || "all"
  );
  const [page, setPage] = useState(persistedOrdersState.searchQuery ? 1 : persistedOrdersState.page || 1);

  const debouncedSearchQuery = useDebounce(searchQuery.trim(), 250);
  const searchPending = searchQuery.trim() !== debouncedSearchQuery;

  // Slide-over state
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [slideOverOpen, setSlideOverOpen] = useState(false);
  const [entryOrderId, setEntryOrderId] = useState(null);
  const resultEntryOpen = Boolean(entryOrderId && entryOrderId === selectedOrderId);

  useEffect(() => {
    if (!targetOrderId) {
      return;
    }
    setEntryOrderId(null);
    setSelectedOrderId(targetOrderId);
    setSlideOverOpen(true);
  }, [targetOrderId]);

  // Fetch practitioners for the doctor filter dropdown (only for lab staff)
  const { data: practitionersData } = usePractitioners({ user_type: "doctor" });
  const practitioners = useMemo(() => {
    const data = practitionersData?.results || practitionersData || [];
    return Array.isArray(data) ? data : [];
  }, [practitionersData]);

  // Build query filters
  const queryFilters = useMemo(() => {
    const filters = {
      page,
      page_size: ORDERS_PAGE_SIZE,
    };

    if (debouncedSearchQuery) {
      filters.search = debouncedSearchQuery;
    }

    if (statusFilter !== "all") {
      filters.status = statusFilter;
    }

    if (priorityFilter !== "all") {
      filters.priority = priorityFilter;
    }

    // Doctors automatically see only their orders
    if (isDoctor) {
      filters.my_orders = "true";
    }

    // Lab staff can filter by specific doctor
    if (isLabStaff && selectedDoctorFilter !== "all") {
      filters.ordering_provider = selectedDoctorFilter;
    }

    return filters;
  }, [
    debouncedSearchQuery,
    statusFilter,
    priorityFilter,
    isDoctor,
    isLabStaff,
    selectedDoctorFilter,
    page,
  ]);

  // Fetch orders
  const {
    data: ordersData,
    observationQueryKey: worklistKey,
    error: ordersError,
    isLoading,
    isFetching,
    refetch,
  } = usePaginatedLabOrders(queryFilters, { searchPending });

  // Process orders data
  const orders = useMemo(() => {
    const data = ordersData?.results || [];
    return Array.isArray(data) ? data : [];
  }, [ordersData]);
  const totalCount = ordersData?.count || 0;
  const resolvedPage = Number(ordersData?.page || page);

  useEffect(() => {
    if (ordersData?.cursor_missing && resolvedPage !== page) {
      setPage(resolvedPage);
      if (!debouncedSearchQuery) setPersistedOrdersState({ page: resolvedPage });
    }
  }, [debouncedSearchQuery, ordersData?.cursor_missing, page, resolvedPage, setPersistedOrdersState]);

  const countExact = ordersData?.count_exact !== false && ordersData?.total_is_lower_bound !== true;
  const stats = useLabOrderStats(orders, totalCount, countExact);
  const showOrdersBody = useAfterInitialPaint({
    minimumDelayMs: 200,
    timeoutMs: 350,
  });

  // Event handlers
  const handleSearchChange = (event) => {
    setSearchQuery(event.target.value);
    setPage(1);
    if (persistedOrdersState.page !== 1 || persistedOrdersState.searchQuery) {
      setPersistedOrdersState({ searchQuery: "", page: 1 });
    }
  };

  const handleStatusFilterChange = (value) => {
    setStatusFilter(value);
    setPage(1);
    setPersistedOrdersState({ statusFilter: value, page: 1 });
  };

  const handlePriorityFilterChange = (value) => {
    setPriorityFilter(value);
    setPage(1);
    setPersistedOrdersState({ priorityFilter: value, page: 1 });
  };

  const handleDoctorFilterChange = (value) => {
    setSelectedDoctorFilter(value);
    setPage(1);
    setPersistedOrdersState({ selectedDoctorFilter: value, page: 1 });
  };

  const handleClearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setPriorityFilter("all");
    setSelectedDoctorFilter("all");
    setPage(1);
    setPersistedOrdersState({
      searchQuery: "",
      statusFilter: "all",
      priorityFilter: "all",
      selectedDoctorFilter: "all",
      page: 1,
    });
  };

  const handlePageChange = (nextPage) => {
    setPage(nextPage);
    if (!debouncedSearchQuery) setPersistedOrdersState({ page: nextPage });
  };

  const handleOrderClick = (order) => {
    setSelectedOrderId(order.id);
    setSlideOverOpen(true);
  };

  const handleSlideOverClose = () => {
    setSlideOverOpen(false);
    setEntryOrderId(null);
    setSelectedOrderId(null);
  };

  const handleOrderCancelled = () => {
    refetch();
  };

  const hasActiveFilters =
    searchQuery.trim() ||
    statusFilter !== "all" ||
    priorityFilter !== "all" ||
    selectedDoctorFilter !== "all";

  const accessUnconfirmed = Boolean(ordersError && ordersError.code !== 'laboratory_list_temporarily_unavailable');
  useEffect(() => {
    if (!accessUnconfirmed) return;
    setEntryOrderId(null);
    setSlideOverOpen(false);
    setSelectedOrderId(null);
  }, [accessUnconfirmed]);
  if (accessUnconfirmed) return (
    <PageShell>
      <PageHeader title="Lab Orders" />
      <ObservationUnavailable onRetry={refetch} />
    </PageShell>
  );

  return (
    <PageShell className={cn(slideOverOpen && 'md:pr-[50vw]', resultEntryOpen && 'max-md:pb-[calc(4rem+env(safe-area-inset-bottom))]')}>
      <div data-perf-ready="lab-orders">
        <LabOrdersHeader
          isDoctor={isDoctor}
          isFetching={isFetching}
          onRefresh={refetch}
          stats={stats}
        />
      </div>

      {showOrdersBody ? (
        <>
          <LabOrdersFilters
            hasActiveFilters={hasActiveFilters}
            isLabStaff={isLabStaff}
            onClearFilters={handleClearFilters}
            onDoctorFilterChange={handleDoctorFilterChange}
            onPriorityFilterChange={handlePriorityFilterChange}
            onSearchChange={handleSearchChange}
            onStatusFilterChange={handleStatusFilterChange}
            practitioners={practitioners}
            priorityFilter={priorityFilter}
            searchQuery={searchQuery}
            selectedDoctorFilter={selectedDoctorFilter}
            statusFilter={statusFilter}
          />

          {ordersError ? <ObservationUnavailable onRetry={refetch} /> : (
            <>
              <LabOrdersContent
                hasActiveFilters={hasActiveFilters}
                isDoctor={isDoctor}
                isLoading={isLoading}
                onClearFilters={handleClearFilters}
                onOrderClick={resultEntryOpen ? undefined : handleOrderClick}
                orders={orders}
              />

              <LabOrdersPagination
                countExact={countExact}
                hasNextPage={Boolean(ordersData?.next)}
                onPageChange={handlePageChange}
                page={resolvedPage}
                totalCount={totalCount}
              />
            </>
          )}

          <LabOrderDetailSlideOver
            open={slideOverOpen}
            resultEntryOpen={resultEntryOpen}
            onResultEntryChange={next => setEntryOrderId(next ? selectedOrderId : null)}
            onClose={handleSlideOverClose}
            orderId={selectedOrderId}
            onOrderCancelled={handleOrderCancelled}
            onWorklistRefresh={refetch}
            worklistKey={worklistKey}
          />
        </>
      ) : (
        <div className="px-4 py-3 sm:px-6">
          <LabTableSkeleton rows={4} />
        </div>
      )}
    </PageShell>
  );
}
