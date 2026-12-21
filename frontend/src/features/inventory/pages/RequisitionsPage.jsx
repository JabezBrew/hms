import { purchaseRequestPath } from '../procurement/purchaseRequestPath';
import { usePurchaseRequestAccess } from '../procurement/usePurchaseRequestAccess';
import { stockRequestColumns, stockRequestStatus } from './StockRequestColumn';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetBody,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { RequisitionCardSkeleton } from '@/components/inventory/RequisitionCard';
import {
  formatRequisitionCurrency,
  getRequisitionPriorityConfig,
  getRequisitionStatusConfig,
} from '@/components/inventory/requisition-card-utils';
import { RequisitionForm } from '@/components/inventory';
import { InventoryPagination } from '@/features/inventory/components/InventoryPagination';
import { useRequisitions } from '@/features/inventory/hooks';
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import MoreHorizontal from 'lucide-react/dist/esm/icons/more-horizontal.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import { format, parseISO } from 'date-fns';

const LEGACY_STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
];

const RUST_V2_STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'requested', label: 'Requested' },
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'fulfilled', label: 'Fulfilled' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Cancelled' },
];

const PRIORITY_OPTIONS = [
  { value: 'all', label: 'All Priorities' },
  { value: 'low', label: 'Low' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];

function useRequisitionListFilters({ statusTabs = LEGACY_STATUS_TABS } = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') || '';
  const [search, setSearch] = useState(urlSearch);
  const rawStatus = searchParams.get('status') || 'all';
  const status = statusTabs.some((tab) => tab.value === rawStatus) ? rawStatus : 'all';
  const priority = searchParams.get('priority') || '';
  const action = searchParams.get('action');
  const initialItems = searchParams.get('items')?.split(',').filter(Boolean) || [];
  const page = parseInt(searchParams.get('page') || '1', 10);
  const debouncedSearch = useDebounce(search, 300);

  useEffect(() => {
    setSearch((current) => (current === urlSearch ? current : urlSearch));
  }, [urlSearch]);

  useEffect(() => {
    if (rawStatus === status) return;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('status');
      params.set('page', '1');
      return params;
    });
  }, [rawStatus, setSearchParams, status]);

  const handleTabChange = useCallback((value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value !== 'all') {
        params.set('status', value);
      } else {
        params.delete('status');
      }
      params.set('page', '1');
      return params;
    });
  }, [setSearchParams]);

  const handlePriorityChange = useCallback((value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value && value !== 'all') {
        params.set('priority', value);
      } else {
        params.delete('priority');
      }
      params.set('page', '1');
      return params;
    });
  }, [setSearchParams]);

  const handlePageChange = useCallback((newPage) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', newPage.toString());
      return params;
    });
  }, [setSearchParams]);

  const clearFilters = useCallback(() => {
    setSearch('');
    setSearchParams({});
  }, [setSearchParams]);

  const handleSearchChange = useCallback((event) => {
    const value = event.target.value;
    setSearch(value);
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value) {
        params.set('search', value);
      } else {
        params.delete('search');
      }
      params.set('page', '1');
      return params;
    });
  }, [setSearchParams]);

  const queryParams = useMemo(() => ({
    page,
    page_size: 20,
    ...(debouncedSearch && { search: debouncedSearch }),
    ...(status !== 'all' && { status }),
    ...(priority && priority !== 'all' && { priority }),
  }), [debouncedSearch, page, priority, status]);

  return {
    search,
    status,
    priority,
    action,
    initialItems,
    page,
    queryParams,
    hasActiveFilters: Boolean(debouncedSearch || status !== 'all' || priority),
    handleSearchChange,
    handleTabChange,
    handlePriorityChange,
    handlePageChange,
    clearFilters,
    setSearchParams,
  };
}

function createRequisitionColumns({
  onOpenRequisition,
  onApprove,
  onReject,
  onConvertToPO,
}) {
  const rustV2Mode = isRustV2ApiMode();
  const columns = [
    {
      key: 'number',
      header: 'Requisition #',
      width: '200px',
      render: (requisition) => (
        <div className="flex items-center gap-2">
          <ClipboardList className="size-4 text-muted-foreground" />
          <span className="font-mono text-sm font-medium text-primary">
            {requisition.requisition_number || requisition.number}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '156px',
      render: (requisition) => {
        const statusConfig = stockRequestStatus(requisition, getRequisitionStatusConfig);
        return (
          <Badge
            variant="outline"
            className={cn(
              'text-xs',
              statusConfig.bgColor,
              statusConfig.textColor,
              statusConfig.borderColor
            )}
          >
            {statusConfig.label}
          </Badge>
        );
      },
    },
    {
      key: 'requested_by',
      header: 'Requested By',
      width: '180px',
      render: (requisition) => (
        <span className="text-sm text-muted-foreground">
          {requisition.requested_by_name || '-'}
        </span>
      ),
    },
    {
      key: 'required_by',
      header: 'Required By',
      width: '160px',
      render: (requisition) => (
        requisition.date_required ? (
          <span className="text-sm font-mono">
            {format(parseISO(requisition.date_required), 'MMM d, yyyy')}
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">-</span>
        )
      ),
    },
    {
      key: 'items',
      header: 'Items',
      width: '84px',
      headerClassName: 'text-center',
      cellClassName: 'text-center',
      render: (requisition) => (
        <span className="text-sm font-mono">
          {rustV2Mode ? requisition.line_count ?? '—' : requisition.items_count || requisition.item_count || 0}
        </span>
      ),
    },
    {
      key: 'total',
      header: 'Total',
      width: '140px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (requisition) => (
        <span className="font-mono text-sm font-semibold">
          {formatRequisitionCurrency(requisition.total_amount || requisition.total)}
        </span>
      ),
    },
    {
      key: 'priority',
      header: 'Priority',
      width: '108px',
      render: (requisition) => {
        const priorityConfig = getRequisitionPriorityConfig(requisition.priority);
        return requisition.priority ? (
          <span className={cn('text-xs font-medium', priorityConfig.color)}>
            {priorityConfig.label}
          </span>
        ) : (
          <span className="text-muted-foreground text-xs">-</span>
        );
      },
    },
    {
      key: 'actions',
      header: '',
      width: '64px',
      render: (requisition) => {
        const canApprove = requisition.status === 'pending';
        const canReject = requisition.status === 'pending';
        const canConvert = !rustV2Mode && requisition.status === 'approved';

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild onClick={(event) => event.stopPropagation()}>
              <Button variant="ghost" size="sm" className="size-8 p-0" aria-label={`Actions for requisition ${requisition.id}`}>
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={(event) => { event.stopPropagation(); onOpenRequisition(requisition.id); }}>
                <Eye className="size-4 mr-2" />
                View Details
              </DropdownMenuItem>
              {canApprove && (
                <DropdownMenuItem onClick={(event) => { event.stopPropagation(); onApprove(requisition.id); }}>
                  <Check className="size-4 mr-2" />
                  Approve
                </DropdownMenuItem>
              )}
              {canReject && (
                <DropdownMenuItem onClick={(event) => { event.stopPropagation(); onReject(requisition.id); }}>
                  <X className="size-4 mr-2" />
                  Reject
                </DropdownMenuItem>
              )}
              {canConvert && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={(event) => { event.stopPropagation(); onConvertToPO(requisition.id); }}>
                    <FileText className="size-4 mr-2" />
                    Convert to PO
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];
  return rustV2Mode ? stockRequestColumns(columns) : columns;
}

function RequisitionsLoadingState() {
  return (
    <PageState variant="loading" fullHeight={false} className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Skeleton className="h-9 w-56" />
          <Skeleton className="h-5 w-32 mt-2" />
        </div>
        <Skeleton className="h-10 w-40" />
      </div>
      <Skeleton className="h-10 w-full max-w-md" />
      <div className="flex gap-3">
        <Skeleton className="h-10 flex-1 max-w-md" />
        <Skeleton className="h-10 w-40" />
      </div>
      <div className="space-y-3">
        {[...Array(6)].map((_, i) => (
          <RequisitionCardSkeleton key={i} />
        ))}
      </div>
    </PageState>
  );
}

function RequisitionsHeader({ totalCount, isLoading, onRefresh, onCreateRequisition }) {
  return (
    <PageHeader
      title={isRustV2ApiMode() ? 'Stock requests' : 'Purchase Requisitions'}
      description={isRustV2ApiMode() ? 'Review requests for stock by location.' : `${totalCount} requisition${totalCount !== 1 ? 's' : ''}`}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          {isRustV2ApiMode() && (
            <Button asChild variant="outline">
              <Link to="/inventory/procurement">Purchase requisitions</Link>
            </Button>
          )}
          <Button variant="outline" onClick={onRefresh}>
            {isLoading ? (
              <LoadingSpinner className="mr-2 h-4 w-8" />
            ) : (
              <RefreshCw className="size-4 mr-2" />
            )}
            Refresh
          </Button>
          {onCreateRequisition && <Button onClick={onCreateRequisition}>
            <Plus className="size-4 mr-2" />
            New Requisition
          </Button>}
        </div>
      )}
    />
  );
}

function RequisitionStatusTabs({ status, statusTabs, onStatusChange }) {
  return (
    <Tabs value={status} onValueChange={onStatusChange}>
      <TabsList className="h-auto w-fit max-w-full flex-wrap justify-start">
        {statusTabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="h-8 flex-none px-3 text-sm">
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

function RequisitionsFilters({
  search,
  priority,
  hasActiveFilters,
  onSearchChange,
  onPriorityChange,
  onClearFilters,
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[min(100%,14rem)] max-w-md flex-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          placeholder={isRustV2ApiMode() ? 'Location or full request ID' : 'Search by number or requester...'}
          value={search}
          onChange={onSearchChange}
          aria-label="Search requisitions" className="pl-9 text-sm"
        />
      </div>

      <Select value={priority || 'all'} onValueChange={onPriorityChange}>
        <SelectTrigger aria-label="Priority" className="w-44 text-sm">
          <SelectValue placeholder="Priority" />
        </SelectTrigger>
        <SelectContent>
          {PRIORITY_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value} className="font-mono text-sm">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {hasActiveFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onClearFilters}
          className="font-mono text-xs text-muted-foreground hover:text-foreground"
        >
          <X className="size-4 mr-1" />
          Clear
        </Button>
      )}
    </div>
  );
}

function RequisitionsTable({ requisitions, columns, onOpenRequisition }) {
  return (
    <div className="min-w-0">
      <VirtualizedTable
        stickyColumn={1}
        rows={requisitions}
        rowKey={(requisition) => requisition.id}
        rowHeight={64}
        columns={columns}
        onRowClick={(requisition) => onOpenRequisition(requisition.id)}
        rowClassName="hover:bg-muted/30"
        headerClassName="bg-muted/50 border-b border-border"
      />
    </div>
  );
}

function RequisitionsEmptyState({ hasActiveFilters, onCreateRequisition }) {
  return (
    <div className="bg-card/50 border border-border rounded-xl px-4 py-8 text-center">
      <div className="size-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4">
        <ClipboardList className="size-8 text-muted-foreground" />
      </div>
      <h3 className="font-display text-xl text-foreground mb-2">
        {isRustV2ApiMode() ? 'No stock requests' : 'No Requisitions Found'}
      </h3>
      <p className="text-muted-foreground text-sm mb-4">
        {hasActiveFilters
          ? 'Try adjusting your filters'
          : isRustV2ApiMode() ? 'Requests from stock locations will appear here.' : 'Create your first requisition to get started'}
      </p>
      {!hasActiveFilters && onCreateRequisition && (
        <Button onClick={onCreateRequisition} className="font-mono text-xs">
          <Plus className="size-4 mr-2" />
          New Requisition
        </Button>
      )}
    </div>
  );
}

function RequisitionsDisplay({
  requisitions,
  columns,
  hasActiveFilters,
  onOpenRequisition,
  onCreateRequisition,
}) {
  if (requisitions.length === 0) {
    return (
      <RequisitionsEmptyState
        hasActiveFilters={hasActiveFilters}
        onCreateRequisition={onCreateRequisition}
      />
    );
  }

  return (
    <RequisitionsTable
      requisitions={requisitions}
      columns={columns}
      onOpenRequisition={onOpenRequisition}
    />
  );
}

function CreateRequisitionSheet({ isOpen, initialItems, onClose, onCreateSuccess }) {
  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent widthKey="requisition" className="sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="font-display text-2xl">New Requisition</SheetTitle>
          <SheetDescription>
            Create a new purchase requisition for inventory items.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <RequisitionForm
            initialItems={initialItems}
            onSuccess={onCreateSuccess}
            onCancel={onClose}
          />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

// Only old bookmarks use the stock URL to start a purchase. Require an
// explicit choice here, and do not load either queue before the user chooses.
function RequisitionHandoff({ selection }) {
  const canPurchase = usePurchaseRequestAccess();
  const purchase = purchaseRequestPath(selection === null ? [] : selection.split(','));
  return <PageShell>
    <PageHeader title="Stock requests" />
    <div className="grid justify-items-start gap-3 p-4">
      <p>Stock requests draw from existing supplies. To buy items from a supplier, start a purchase requisition.</p>
      {!canPurchase ? <p role="alert">Creating a requisition requires inventory management permission and confirmed on-site access.</p>
        : purchase ? <Button asChild><Link to={purchase}>Start purchase requisition</Link></Button>
          : <p role="alert">Select the items again in Stock Levels.</p>}
      <Button variant="outline" asChild><Link to="/inventory/requisitions">Review stock requests</Link></Button>
    </div>
  </PageShell>;
}

export default function RequisitionsPage() {
  const [params] = useSearchParams();
  const rustV2Mode = isRustV2ApiMode();
  if (rustV2Mode && params.get('action') === 'create') {
    return <RequisitionHandoff selection={params.get('items')} />;
  }
  return <RequisitionList rustV2Mode={rustV2Mode} />;
}

function RequisitionList({ rustV2Mode }) {
  const navigate = useNavigate();
  const statusTabs = rustV2Mode ? RUST_V2_STATUS_TABS : LEGACY_STATUS_TABS;
  const {
    search,
    status,
    priority,
    action,
    initialItems,
    page,
    queryParams,
    hasActiveFilters,
    handleSearchChange,
    handleTabChange,
    handlePriorityChange,
    handlePageChange,
    clearFilters,
    setSearchParams,
  } = useRequisitionListFilters({ statusTabs });
  const isCreateOpen = action === 'create';
  const { data: requisitionsData, isLoading, error, refetch } = useRequisitions(queryParams);
  const requisitions = requisitionsData?.results || [];
  const totalCount = requisitionsData?.count || 0;

  const handleRequisitionClick = useCallback((requisitionId) => {
    navigate(`/inventory/requisitions/${requisitionId}`);
  }, [navigate]);
  const handleApprove = useCallback((requisitionId) => {
    navigate(`/inventory/requisitions/${requisitionId}?action=approve`);
  }, [navigate]);
  const handleReject = useCallback((requisitionId) => {
    navigate(`/inventory/requisitions/${requisitionId}?action=reject`);
  }, [navigate]);
  const handleConvertToPO = useCallback((requisitionId) => {
    navigate(`/inventory/purchase-orders?action=create&requisition=${requisitionId}`);
  }, [navigate]);
  const handleCreateRequisition = useCallback(() => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('action', 'create');
      return params;
    });
  }, [setSearchParams]);
  const handleCloseSheet = useCallback(() => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('action');
      params.delete('items');
      return params;
    });
  }, [setSearchParams]);
  const handleCreateSuccess = useCallback(() => {
    handleCloseSheet();
    refetch();
  }, [handleCloseSheet, refetch]);
  const requisitionColumns = useMemo(() => createRequisitionColumns({
    onOpenRequisition: handleRequisitionClick,
    onApprove: handleApprove,
    onReject: handleReject,
    onConvertToPO: handleConvertToPO,
  }), [handleApprove, handleConvertToPO, handleReject, handleRequisitionClick]);

  if (isLoading && !requisitionsData) {
    return <RequisitionsLoadingState />;
  }

  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Requisitions"
        description={error.message}
        action={() => refetch()}
      />
    );
  }

  return (
    <PageShell>
      <RequisitionsHeader
        totalCount={totalCount}
        isLoading={isLoading}
        onRefresh={refetch}
        onCreateRequisition={rustV2Mode ? null : handleCreateRequisition}
      />

      <div className="min-w-0 space-y-4 p-4">
        <>
          <RequisitionStatusTabs
            status={status}
            statusTabs={statusTabs}
            onStatusChange={handleTabChange}
          />

          <RequisitionsFilters
            search={search}
            priority={priority}
            hasActiveFilters={hasActiveFilters}
            onSearchChange={handleSearchChange}
            onPriorityChange={handlePriorityChange}
            onClearFilters={clearFilters}
          />
        </>

        <RequisitionsDisplay
          requisitions={requisitions}
          columns={requisitionColumns}
          hasActiveFilters={hasActiveFilters}
          onOpenRequisition={handleRequisitionClick}
          onCreateRequisition={rustV2Mode ? null : handleCreateRequisition}
        />

        <InventoryPagination
          data={requisitionsData}
          itemLabel="requisitions"
          page={page}
          pageSize={20}
          onPageChange={handlePageChange}
        />

        {!rustV2Mode && <CreateRequisitionSheet
          isOpen={isCreateOpen}
          initialItems={initialItems}
          onClose={handleCloseSheet}
          onCreateSuccess={handleCreateSuccess}
        />}
      </div>
    </PageShell>
  );
}
