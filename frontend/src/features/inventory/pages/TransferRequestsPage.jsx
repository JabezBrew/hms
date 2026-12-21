import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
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
import { RustTransferList, RustTransferPagination } from '../transfers/RustTransferList';
import { RustTransferWorkspace } from '../transfers/RustTransferWorkspace';
import { TransferRequestForm } from '@/components/inventory';
import { InventoryPagination } from '@/features/inventory/components/InventoryPagination';
import { useTransferRequests, useStorageLocations } from '@/features/inventory/hooks';
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { format, parseISO } from 'date-fns';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ArrowRightLeft from 'lucide-react/dist/esm/icons/arrow-right-left.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import Filter from 'lucide-react/dist/esm/icons/funnel.js';

const LEGACY_STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'in_transit', label: 'In Transit' },
  { value: 'received', label: 'Received' },
];

const REQUEST_STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'requested', label: 'Requested' },
  { value: 'completed', label: 'Completed' },
];

const LIFECYCLE_STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'requested', label: 'Requested' },
  { value: 'approved', label: 'Approved' },
  { value: 'in_transit', label: 'In transit' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const EXCEPTION_STATUS_TABS = [...LIFECYCLE_STATUS_TABS, { value: 'exception_closed', label: 'Exception closed' }];

const STATUS_CONFIG = {
  requested: {
    label: 'Requested',
    bgColor: 'bg-amber-500/10',
    textColor: 'text-amber-500',
    borderColor: 'border-amber-500/30',
  },
  pending: {
    label: 'Pending',
    bgColor: 'bg-amber-500/10',
    textColor: 'text-amber-500',
    borderColor: 'border-amber-500/30',
  },
  approved: {
    label: 'Approved',
    bgColor: 'bg-sky-500/10',
    textColor: 'text-sky-500',
    borderColor: 'border-sky-500/30',
  },
  in_transit: {
    label: 'In Transit',
    bgColor: 'bg-violet-500/10',
    textColor: 'text-violet-500',
    borderColor: 'border-violet-500/30',
  },
  received: {
    label: 'Received',
    bgColor: 'bg-emerald-500/10',
    textColor: 'text-emerald-500',
    borderColor: 'border-emerald-500/30',
  },
  completed: {
    label: 'Completed',
    bgColor: 'bg-emerald-500/10',
    textColor: 'text-emerald-500',
    borderColor: 'border-emerald-500/30',
  },
  cancelled: {
    label: 'Cancelled',
    bgColor: 'bg-muted',
    textColor: 'text-muted-foreground',
    borderColor: 'border-border',
  },
};

function getStatusConfig(status) {
  return STATUS_CONFIG[status?.toLowerCase()] || STATUS_CONFIG.pending;
}

function useTransferRequestFilters({ statusTabs = LEGACY_STATUS_TABS } = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') || '';
  const [search, setSearch] = useState(urlSearch);
  const rawStatus = searchParams.get('status') || 'all';
  const status = statusTabs.some((tab) => tab.value === rawStatus) ? rawStatus : 'all';
  const fromLocation = searchParams.get('from') || '';
  const toLocation = searchParams.get('to') || '';
  const action = searchParams.get('action');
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

  const handleFromLocationChange = useCallback((value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value && value !== 'all') {
        params.set('from', value);
      } else {
        params.delete('from');
      }
      params.set('page', '1');
      return params;
    });
  }, [setSearchParams]);

  const handleToLocationChange = useCallback((value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value && value !== 'all') {
        params.set('to', value);
      } else {
        params.delete('to');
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
    ...(fromLocation && { from_location: fromLocation }),
    ...(toLocation && { to_location: toLocation }),
  }), [debouncedSearch, fromLocation, page, status, toLocation]);

  return {
    search,
    status,
    fromLocation,
    toLocation,
    action,
    page,
    queryParams,
    hasActiveFilters: Boolean(debouncedSearch || status !== 'all' || fromLocation || toLocation),
    handleSearchChange,
    handleTabChange,
    handleFromLocationChange,
    handleToLocationChange,
    handlePageChange,
    clearFilters,
    setSearchParams,
  };
}

function createTransferColumns({
  transferActionsAvailable,
  onApprove,
  onDispatch,
  onReceive,
}) {
  const columns = [
    {
      key: 'number',
      header: 'Transfer #',
      width: '180px',
      render: (transfer) => (
        <span className="font-mono text-sm font-medium text-primary">
          {transfer.transfer_number || transfer.number}
        </span>
      ),
    },
    {
      key: 'route',
      header: 'Route',
      width: '260px',
      render: (transfer) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">
            {transfer.from_location_name || 'Source'} → {transfer.to_location_name || 'Destination'}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {transfer.requested_by_name || 'Unknown requester'}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '140px',
      render: (transfer) => {
        const statusConfig = getStatusConfig(transfer.status);
        return (
          <Badge
            variant="outline"
            className={cn('text-xs', statusConfig.bgColor, statusConfig.textColor, statusConfig.borderColor)}
          >
            {statusConfig.label}
          </Badge>
        );
      },
    },
    {
      key: 'created',
      header: 'Created',
      width: '160px',
      render: (transfer) => (
        <span className="font-mono text-sm text-muted-foreground">
          {transfer.created_at ? format(parseISO(transfer.created_at), 'MMM d, yyyy') : '—'}
        </span>
      ),
    },
  ];

  if (!transferActionsAvailable) {
    return columns;
  }

  return [
    ...columns,
    {
      key: 'actions',
      header: '',
      width: '200px',
      render: (transfer) => (
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={(event) => { event.stopPropagation(); onApprove(transfer.id); }}
          >
            Approve
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={(event) => { event.stopPropagation(); onDispatch(transfer.id); }}
          >
            Dispatch
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={(event) => { event.stopPropagation(); onReceive(transfer.id); }}
          >
            Receive
          </Button>
        </div>
      ),
    },
  ];
}

function TransferRequestsLoadingState() {
  return (
    <PageState variant="loading" fullHeight={false} className="space-y-6">
      <div className="flex items-center justify-between">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-10 w-40" />
      </div>
      <Skeleton className="h-10 w-full max-w-xl" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="bg-card/30 border border-border/50 rounded-lg p-4">
            <Skeleton className="h-4 w-24 mb-3" />
            <Skeleton className="h-5 w-20 mb-3" />
            <Skeleton className="h-4 w-full mb-2" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ))}
      </div>
    </PageState>
  );
}

function TransferRequestsHeader({ totalCount, pageCount, rustV2Mode, isLoading, onRefresh, onCreate }) {
  return (
    <PageHeader
      title="Transfer Requests"
      description={rustV2Mode ? `${pageCount} request${pageCount === 1 ? '' : 's'} on this page` : `${totalCount} transfer${totalCount !== 1 ? 's' : ''}`}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={onRefresh}>
            {isLoading ? (
              <LoadingSpinner className="mr-2 h-4 w-8" />
            ) : (
              <RefreshCw className="size-4 mr-2" />
            )}
            Refresh
          </Button>
          <Button onClick={onCreate}>
            <Plus className="size-4 mr-2" />
            New Transfer
          </Button>
        </div>
      )}
    />
  );
}

function TransferStatusTabs({ status, statusTabs, onStatusChange }) {
  return (
    <Tabs value={status} onValueChange={onStatusChange}>
      <TabsList className="h-auto w-fit min-w-0 flex-wrap gap-0.5">
        {statusTabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="h-8 flex-none px-2 text-sm">
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

function TransferFilters({
  search,
  rustV2Mode,
  fromLocation,
  toLocation,
  locations,
  hasActiveFilters,
  onSearchChange,
  onFromLocationChange,
  onToLocationChange,
  onClearFilters,
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="relative min-w-0 max-w-xl flex-[2_1_16rem]">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          aria-label="Search transfer requests"
          placeholder={rustV2Mode ? 'Search by reference or item' : 'Search by transfer number...'}
          value={search}
          onChange={onSearchChange}
          className="w-full pl-9 text-sm"
        />
      </div>

      <Select value={fromLocation || 'all'} onValueChange={onFromLocationChange}>
        <SelectTrigger aria-label="Source location" className="min-w-0 max-w-full flex-[1_1_10rem] text-sm">
          <Filter className="size-4 mr-2 text-muted-foreground" />
          <SelectValue placeholder="From" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All Sources</SelectItem>
          {locations.map((loc) => (
            <SelectItem key={loc.id} value={loc.id.toString()}>{loc.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={toLocation || 'all'} onValueChange={onToLocationChange}>
        <SelectTrigger aria-label="Destination location" className="min-w-0 max-w-full flex-[1_1_10rem] text-sm">
          <SelectValue placeholder="To" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All Destinations</SelectItem>
          {locations.map((loc) => (
            <SelectItem key={loc.id} value={loc.id.toString()}>{loc.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>

      {hasActiveFilters && (
        <Button variant="ghost" size="sm" onClick={onClearFilters} className="text-muted-foreground">
          <X className="size-4 mr-1" />
          Clear
        </Button>
      )}
    </div>
  );
}

function TransfersTable({ transfers, columns, onOpenTransfer }) {
  return (
    <div className="overflow-x-auto">
      <VirtualizedTable
        rows={transfers}
        rowKey={(transfer) => transfer.id}
        rowHeight={68}
        columns={columns}
        onRowClick={(transfer) => onOpenTransfer(transfer.id)}
        rowClassName="hover:bg-muted/30"
        className="min-w-[1060px]"
        headerClassName="bg-muted/50 border-b border-border"
      />
    </div>
  );
}

function TransfersEmptyState({ hasActiveFilters, onCreate }) {
  return (
    <div className="bg-card/50 border rounded-2xl p-12 text-center">
      <ArrowRightLeft className="size-10 text-muted-foreground/50 mx-auto mb-3" />
      <h3 className="font-display text-xl mb-2">No Transfers Found</h3>
      <p className="text-muted-foreground text-sm mb-4">
        {hasActiveFilters ? 'Try adjusting your filters' : 'Create a new transfer request'}
      </p>
      {!hasActiveFilters && (
        <Button onClick={onCreate}>
          <Plus className="size-4 mr-2" />
          New Transfer
        </Button>
      )}
    </div>
  );
}

function TransfersDisplay({ transfers, columns, hasActiveFilters, onOpenTransfer, onCreate, rustV2Mode, locations, lifecycle }) {
  const emptyState = <TransfersEmptyState hasActiveFilters={hasActiveFilters} onCreate={onCreate} />;
  if (rustV2Mode && lifecycle.enabled) {
    return <RustTransferWorkspace transfers={transfers} locations={locations} scope={lifecycle.scope}
      disabled={lifecycle.disabled} exceptionSupported={lifecycle.exceptions} onReadState={lifecycle.onReadState} emptyState={emptyState} />;
  }
  if (transfers.length === 0) return emptyState;

  if (rustV2Mode) return <RustTransferList transfers={transfers} locations={locations} />;

  return (
    <TransfersTable
      transfers={transfers}
      columns={columns}
      onOpenTransfer={onOpenTransfer}
    />
  );
}

function CreateTransferSheet({ isOpen, initialToLocation, onClose, onCreateSuccess }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const changeBusy = useCallback(value => { busyRef.current = value; setBusy(value); }, []);
  const close = () => { if (!busyRef.current) onClose(); };
  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && close()}>
      <SheetContent widthKey="transferRequest" data-busy={busy} className="sm:max-w-2xl overflow-y-auto"
        onEscapeKeyDown={(event) => { if (busyRef.current) event.preventDefault(); }}
        onPointerDownOutside={(event) => { if (busyRef.current) event.preventDefault(); }}
        onClickCapture={(event) => { if (busyRef.current && event.target.closest('[data-slot="sheet-close"]')) { event.preventDefault(); event.stopPropagation(); } }}>
        <SheetHeader>
          <SheetTitle className="font-display text-2xl">New Transfer Request</SheetTitle>
          <SheetDescription>
            Create a stock transfer request between locations.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <TransferRequestForm
            initialToLocation={initialToLocation}
            onSuccess={onCreateSuccess}
            onCancel={close}
            onBusyChange={changeBusy}
          />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

/**
 * TransferRequestsPage - Stock transfer requests page
 */
export default function TransferRequestsPage({ readScope, onReadState, lifecycleSupported = false, exceptionSupported = false, canManageLifecycle = false, locationLabelsAvailable = true }) {
  const navigate = useNavigate();
  const rustV2Mode = isRustV2ApiMode();
  const transferActionsAvailable = !rustV2Mode;
  const rustStatusTabs = exceptionSupported ? EXCEPTION_STATUS_TABS : lifecycleSupported ? LIFECYCLE_STATUS_TABS : REQUEST_STATUS_TABS;
  const statusTabs = rustV2Mode ? rustStatusTabs : LEGACY_STATUS_TABS;
  const {
    search,
    status,
    fromLocation,
    toLocation,
    action,
    page,
    queryParams,
    hasActiveFilters,
    handleSearchChange,
    handleTabChange,
    handleFromLocationChange,
    handleToLocationChange,
    handlePageChange,
    clearFilters,
    setSearchParams,
  } = useTransferRequestFilters({ statusTabs });
  const { data: transfersData, isLoading, isFetching, error, refetch } = useTransferRequests(queryParams, readScope ? { scope: readScope } : undefined);
  const { data: locationsData, error: locationsError, isFetching: locationsFetching } = useStorageLocations({}, readScope ? { scope: readScope, enabled: locationLabelsAvailable } : undefined);
  useLayoutEffect(() => { onReadState?.(); }, [transfersData, error, isLoading, locationsData, locationsError, onReadState]);
  const transfers = transfersData?.results || [];
  const totalCount = transfersData?.count || 0;
  const locations = rustV2Mode && (!locationLabelsAvailable || locationsError || locationsFetching) ? [] : locationsData?.results || locationsData || [];
  const isCreateOpen = action === 'create';
  const initialToLocation = toLocation;

  const handleClick = useCallback((id) => {
    navigate(`/inventory/transfers/${id}`);
  }, [navigate]);
  const handleApprove = useCallback((id) => {
    if (transferActionsAvailable) {
      navigate(`/inventory/transfers/${id}?action=approve`);
    }
  }, [navigate, transferActionsAvailable]);
  const handleDispatch = useCallback((id) => {
    if (transferActionsAvailable) {
      navigate(`/inventory/transfers/${id}?action=dispatch`);
    }
  }, [navigate, transferActionsAvailable]);
  const handleReceive = useCallback((id) => {
    if (transferActionsAvailable) {
      navigate(`/inventory/transfers/${id}?action=receive`);
    }
  }, [navigate, transferActionsAvailable]);
  const handleCreate = useCallback(() => {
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
      return params;
    });
  }, [setSearchParams]);
  const handleCreateSuccess = useCallback(() => {
    handleCloseSheet();
    refetch();
  }, [handleCloseSheet, refetch]);
  const transferColumns = useMemo(() => createTransferColumns({
    transferActionsAvailable,
    onApprove: handleApprove,
    onDispatch: handleDispatch,
    onReceive: handleReceive,
  }), [handleApprove, handleDispatch, handleReceive, transferActionsAvailable]);

  if (isLoading && !transfersData) {
    return <TransferRequestsLoadingState />;
  }

  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Transfers"
        description={error.message}
        action={() => refetch()}
      />
    );
  }

  return (
    <PageShell>
      <TransferRequestsHeader
        totalCount={totalCount}
        pageCount={transfers.length}
        rustV2Mode={rustV2Mode}
        isLoading={isLoading}
        onRefresh={refetch}
        onCreate={handleCreate}
      />

      <div className="min-w-0 space-y-3 p-3 sm:p-4">
        <>
          <TransferStatusTabs
            status={status}
            statusTabs={statusTabs}
            onStatusChange={handleTabChange}
          />

          <TransferFilters
            search={search}
            rustV2Mode={rustV2Mode}
            fromLocation={fromLocation}
            toLocation={toLocation}
            locations={locations}
            hasActiveFilters={hasActiveFilters}
            onSearchChange={handleSearchChange}
            onFromLocationChange={handleFromLocationChange}
            onToLocationChange={handleToLocationChange}
            onClearFilters={clearFilters}
          />
        </>

        <TransfersDisplay
          rustV2Mode={rustV2Mode}
          locations={locations}
          transfers={transfers}
          columns={transferColumns}
          hasActiveFilters={hasActiveFilters}
          onOpenTransfer={handleClick}
          onCreate={handleCreate}
          lifecycle={{ enabled: lifecycleSupported && canManageLifecycle && Boolean(readScope), scope: readScope, disabled: isFetching, exceptions: exceptionSupported, onReadState }}
        />

        {rustV2Mode ? <RustTransferPagination data={transfersData} page={page} onPageChange={handlePageChange} busy={isFetching} /> : (
        <InventoryPagination
          data={transfersData}
          itemLabel="transfers"
          page={page}
          pageSize={20}
          onPageChange={handlePageChange}
        />
        )}

        <CreateTransferSheet
          isOpen={isCreateOpen}
          initialToLocation={initialToLocation}
          onClose={handleCloseSheet}
          onCreateSuccess={handleCreateSuccess}
        />
      </div>
    </PageShell>
  );
}
