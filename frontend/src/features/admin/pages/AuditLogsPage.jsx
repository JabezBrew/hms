/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import Search from 'lucide-react/dist/esm/icons/search.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Filter from 'lucide-react/dist/esm/icons/funnel.js';
import Download from 'lucide-react/dist/esm/icons/download.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import TrendingUp from 'lucide-react/dist/esm/icons/trending-up.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import { useState, useMemo, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DateRangePicker } from '@/components/ui/date-range-picker';
import { TablePagination } from '@/components/ui/table-pagination';
import { AuditLogTable } from '@/components/admin/AuditLogTable';
import { AuditExportAction } from './AuditExportAction';
import {
  useAuditLogs,
  useAuditStats,
  useAuditFilters,
  exportAuditLogs,
} from '@/features/admin/hooks';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { useListFilters } from '@/shared/hooks/useListFilters';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useRouteTableState } from '@/shared/hooks/useRouteTableState';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

import { toast } from 'sonner';
import format from 'date-fns/format';

const EMPTY_EXACT_FILTERS = { user_id: '', resource_type: '' };
const ACTOR_ID_PATTERN = '[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}';

/**
 * AuditLogsPage - Admin audit logs with Chronicle styling
 */
const AuditLogsPage = () => {
  const rustV2Mode = isRustV2ApiMode();
  // Filter state
  const {
    search: searchQuery,
    updateSearch,
    page: currentPage,
    setPage: setCurrentPage,
    hasActiveFilters: hasBaseFilters,
  } = useListFilters({ pageSize: 35, persistKey: rustV2Mode ? null : 'admin:auditLogsBase' });
  const [persistedAuditFilters, setPersistedAuditFilters] = useRouteTableState('admin:auditLogsFilters', {
    selectedCategory: 'all',
    selectedAction: 'all',
    dateFrom: null,
    dateTo: null,
    sortBy: '-timestamp',
  });
  const [selectedCategory, setSelectedCategory] = useState(persistedAuditFilters.selectedCategory || 'all');
  const [selectedAction, setSelectedAction] = useState(persistedAuditFilters.selectedAction || 'all');
  const [dateFrom, setDateFrom] = useState(() => (
    persistedAuditFilters.dateFrom ? new Date(persistedAuditFilters.dateFrom) : null
  ));
  const [dateTo, setDateTo] = useState(() => (
    persistedAuditFilters.dateTo ? new Date(persistedAuditFilters.dateTo) : null
  ));
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState(persistedAuditFilters.sortBy || '-timestamp');
  const [draftExactFilters, setDraftExactFilters] = useState(EMPTY_EXACT_FILTERS);
  const [exactFilters, setExactFilters] = useState(EMPTY_EXACT_FILTERS);
  const sortingEnabled = true;

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Build filters object
  const filters = useMemo(() => {
    const f = {};
    if (selectedCategory !== 'all') f.category = selectedCategory;
    if (selectedAction !== 'all') f.action = selectedAction;
    if (rustV2Mode && exactFilters.user_id) f.user_id = exactFilters.user_id;
    if (rustV2Mode && exactFilters.resource_type) f.resource_type = exactFilters.resource_type;
    if (debouncedSearch) f.search = debouncedSearch;
    if (dateFrom) f.start_date = format(dateFrom, 'yyyy-MM-dd');
    if (dateTo) f.end_date = format(dateTo, 'yyyy-MM-dd');
    if (sortingEnabled && sortBy) f.ordering = sortBy;
    return f;
  }, [selectedCategory, selectedAction, exactFilters, rustV2Mode, debouncedSearch, dateFrom, dateTo, sortBy, sortingEnabled]);

  // Fetch data
  const {
    data: logsData,
    isLoading,
    isError,
    refetch,
  } = useAuditLogs(filters, currentPage);

  const { data: stats, isError: statsError, refetch: refetchStats } = useAuditStats();
  const { data: filterOptions } = useAuditFilters();

  // Extract logs from response (handle both paginated and direct array)
  const allLogs = useMemo(() => {
    if (!logsData) return [];
    // Handle paginated response
    if (logsData.results) return logsData.results;
    // Handle direct array response
    if (Array.isArray(logsData)) return logsData;
    return [];
  }, [logsData]);

  // Pagination info
  const hasNextPage = !!logsData?.next;
  const hasPrevPage = !!logsData?.previous;
  const totalCount = logsData?.count || allLogs.length;
  const pageSize = 35;
  const resolvedPage = Number(logsData?.page || currentPage);

  useEffect(() => {
    if (logsData?.cursor_missing && resolvedPage !== currentPage) {
      setCurrentPage(resolvedPage);
    }
  }, [currentPage, logsData?.cursor_missing, resolvedPage, setCurrentPage]);

  // Handlers
  const handleSearchChange = (event) => {
    updateSearch(event.target.value);
    setCurrentPage(1);
  };

  const handleCategoryChange = (value) => {
    setSelectedCategory(value);
    setPersistedAuditFilters({ selectedCategory: value });
    setCurrentPage(1);
  };

  const handleActionChange = (value) => {
    setSelectedAction(value);
    setPersistedAuditFilters({ selectedAction: value });
    setCurrentPage(1);
  };

  const handleDateRangeChange = ({ from, to }) => {
    setDateFrom(from);
    setDateTo(to);
    setPersistedAuditFilters({
      dateFrom: from ? format(from, 'yyyy-MM-dd') : null,
      dateTo: to ? format(to, 'yyyy-MM-dd') : null,
    });
    setCurrentPage(1);
  };

  const handleExactFilterChange = ({ target: { name, value } }) => {
    setDraftExactFilters((current) => ({ ...current, [name]: value }));
  };

  const handleApplyExactFilters = (event) => {
    event.preventDefault();
    setExactFilters({
      user_id: draftExactFilters.user_id.trim(),
      resource_type: draftExactFilters.resource_type.trim(),
    });
    setCurrentPage(1);
  };

  const handleClearFilters = () => {
    updateSearch('');
    setSelectedCategory('all');
    setSelectedAction('all');
    setDateFrom(null);
    setDateTo(null);
    setDraftExactFilters(EMPTY_EXACT_FILTERS);
    setExactFilters(EMPTY_EXACT_FILTERS);
    setSortBy('-timestamp');
    setPersistedAuditFilters({
      selectedCategory: 'all',
      selectedAction: 'all',
      dateFrom: null,
      dateTo: null,
      sortBy: '-timestamp',
    });
    setCurrentPage(1);
  };

  const handleSortChange = (nextSort) => {
    setSortBy(nextSort);
    setPersistedAuditFilters({ sortBy: nextSort });
    setCurrentPage(1);
  };

  const handleExport = async () => {
    try {
      await exportAuditLogs(filters);
      toast.success('Audit logs exported successfully');
    } catch (error) {
      toast.error('Failed to export audit logs');
      console.error('Export error:', error);
    }
  };

  const hasActiveFilters = hasBaseFilters || selectedCategory !== 'all' || selectedAction !== 'all'
    || dateFrom || dateTo || Boolean(exactFilters.user_id || exactFilters.resource_type);

  const pageMeta = usePageMeta({
    title: 'Audit Logs | HMS Admin',
    breadcrumbs: [
      { label: 'Admin', href: '/admin' },
      { label: 'Audit Logs' },
    ],
  });

  // ============================================
  // Render
  // ============================================

  return (
    <PageShell>
      {pageMeta}
        <PageHeader
          title={(
            <span className="flex items-center gap-2">
              <Shield className="size-6 text-primary" />
              Audit Logs
            </span>
          )}
          description="Track system activity and user actions"
          actions={rustV2Mode ? <AuditExportAction /> : (
            <Button
              onClick={handleExport}
              variant="outline"
              size="sm"
              className="font-mono text-xs w-full sm:w-auto"
            >
              <Download className="size-4 mr-2" />
              Export CSV
            </Button>
          )}
        />

        {/* Logs List */}
        <div className="p-4 sm:p-6 space-y-6">
          <AuditStatistics stats={stats} unavailable={statsError} rustV2Mode={rustV2Mode} />

          {/* Search and Filters */}
          <div className="flex flex-col gap-3">
            {/* Search */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" aria-hidden="true" />
              <Label htmlFor="audit-search" className="sr-only">Search audit logs</Label>
              <Input
                id="audit-search"
                placeholder={rustV2Mode ? 'Search audit events' : 'Search logs by description, user, or resource...'}
                value={searchQuery}
                onChange={handleSearchChange}
                className="pl-10 font-mono text-sm bg-background"
              />
            </div>

            {rustV2Mode && (
              <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={handleApplyExactFilters}>
                <div className="grid w-full gap-1 sm:max-w-80">
                  <Label htmlFor="audit-actor-id">Actor ID</Label>
                  <Input
                    id="audit-actor-id"
                    name="user_id"
                    pattern={ACTOR_ID_PATTERN}
                    title="Enter a staff UUID"
                    value={draftExactFilters.user_id}
                    onChange={handleExactFilterChange}
                  />
                </div>
                <div className="grid w-full gap-1 sm:max-w-60">
                  <Label htmlFor="audit-resource-type">Resource type</Label>
                  <Input
                    id="audit-resource-type"
                    name="resource_type"
                    maxLength={128}
                    value={draftExactFilters.resource_type}
                    onChange={handleExactFilterChange}
                  />
                </div>
                <Button type="submit" variant="outline">Apply filters</Button>
              </form>
            )}

            {/* Filters Row */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Category Filter */}
              <Select value={selectedCategory} onValueChange={handleCategoryChange}>
                <SelectTrigger className="w-full sm:w-[150px] font-mono text-xs h-9">
                  <Filter className="size-3.5 mr-2" />
                  <SelectValue placeholder="Category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Categories</SelectItem>
                  {filterOptions?.categories?.map((cat) => (
                    <SelectItem key={cat.value} value={cat.value}>
                      {cat.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* Action Filter */}
              <Select value={selectedAction} onValueChange={handleActionChange}>
                <SelectTrigger className="w-full sm:w-[150px] font-mono text-xs h-9">
                  <Activity className="size-3.5 mr-2" />
                  <SelectValue placeholder="Action" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Actions</SelectItem>
                  {filterOptions?.actions?.map((action) => (
                    <SelectItem key={action.value} value={action.value}>
                      {action.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* Date Range Filters */}
              <DateRangePicker
                from={dateFrom}
                to={dateTo}
                onChange={handleDateRangeChange}
                pickerClassName="w-[130px] font-mono text-xs h-9"
              />

              {/* Spacer */}
              <div className="flex-1" />

              {/* Refresh */}
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  refetch();
                  refetchStats();
                }}
                className="shrink-0 size-9"
                aria-label="Refresh audit logs"
              >
                <RefreshCw className="size-4" aria-hidden="true" />
              </Button>

              {/* Clear Filters */}
              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleClearFilters}
                  className="font-mono text-xs h-9"
                >
                  <X className="size-4 mr-1" />
                  Clear
                </Button>
              )}
            </div>
          </div>

          {isLoading ? (
            <LoadingSkeleton />
          ) : isError ? (
            <ErrorState onRetry={() => refetch()} />
          ) : allLogs.length === 0 ? (
            <EmptyState hasFilters={hasActiveFilters} onClear={handleClearFilters} />
          ) : (
            <div className="space-y-4">
              <AuditLogTable
                logs={allLogs}
                sortBy={sortBy}
                onSortChange={handleSortChange}
                sortable={sortingEnabled}
                sortableFields={rustV2Mode ? ['timestamp'] : null}
              />

              {/* Pagination */}
              <TablePagination
                currentPage={resolvedPage}
                totalCount={totalCount}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                countExact={logsData?.count_exact !== false && logsData?.total_is_lower_bound !== true}
                hasNextPage={hasNextPage}
                hasPrevPage={hasPrevPage || resolvedPage > 1}
                canJumpToPage={!rustV2Mode}
                itemLabel="logs"
                className="mt-4"
              />
            </div>
          )}
        </div>
      </PageShell>
  );
};

function AuditStatistics({ stats, unavailable, rustV2Mode }) {
  if (rustV2Mode && unavailable) {
    return <p role="status" className="text-sm text-muted-foreground">Audit statistics unavailable</p>;
  }
  if (!stats) return null;
  const metrics = rustV2Mode
    ? [stats.total_logs, stats.logs_today_utc, stats.logs_last_7_days, stats.active_users]
    : [stats.total_logs, stats.logs_today, stats.logs_this_week, stats.active_sessions];
  const [total, today, recent, active] = metrics.map((value) => (
    value?.toLocaleString() ?? (rustV2Mode ? '—' : '0')
  ));
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <StatCard icon={Activity} label="Total Logs" value={total} color="text-primary" />
      <StatCard icon={Calendar} label={rustV2Mode ? 'Today (UTC)' : 'Today'} value={today} color="text-emerald-600" />
      <StatCard icon={TrendingUp} label={rustV2Mode ? 'Past 7 days' : 'This Week'} value={recent} color="text-amber-600" />
      <StatCard icon={Users} label="Active Users" value={active} color="text-violet-600" />
    </div>
  );
}

const StatCard = ({ icon: Icon, label, value, color }) => (
  <div className="bg-card/50 border border-border rounded-lg p-3">
    <div className="flex items-center gap-2 mb-1">
      <Icon className={cn("size-4", color)} aria-hidden="true" />
      <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
    </div>
    <p className="font-display text-xl sm:text-2xl text-foreground">
      {value}
    </p>
  </div>
);

/**
 * LoadingSkeleton
 */
const LoadingSkeleton = () => (
  <div className="space-y-4">
    {Array.from({ length: 5 }).map((_, i) => (
      <div
        key={i}
        className="bg-card/50 border border-border rounded-2xl p-5 space-y-3"
      >
        <div className="flex items-start gap-3">
          <Skeleton className="size-9 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
        <Skeleton className="h-3 w-1/2" />
      </div>
    ))}
  </div>
);

/**
 * EmptyState
 */
const EmptyState = ({ hasFilters, onClear }) => (
  <div className="flex flex-col items-center justify-center py-16 text-center">
    <div className="size-16 rounded-full bg-muted flex items-center justify-center mb-4">
      <Shield className="size-8 text-muted-foreground" />
    </div>
    <h3 className="font-display text-xl text-foreground mb-2">
      {hasFilters ? 'No matching logs' : 'No audit logs yet'}
    </h3>
    <p className="text-muted-foreground text-sm mb-4 max-w-md">
      {hasFilters
        ? 'Try adjusting your search or filter criteria.'
        : 'Audit logs will appear here as users perform actions in the system.'}
    </p>
    {hasFilters && (
      <Button variant="outline" size="sm" onClick={onClear}>
        <X className="size-4 mr-2" />
        Clear Filters
      </Button>
    )}
  </div>
);

/**
 * ErrorState
 */
const ErrorState = ({ onRetry }) => (
  <div className="flex flex-col items-center justify-center py-16 text-center">
    <div className="size-16 rounded-full bg-destructive/10 flex items-center justify-center mb-4">
      <Shield className="size-8 text-destructive" />
    </div>
    <h3 className="font-display text-xl text-foreground mb-2">
      Failed to load audit logs
    </h3>
    <p className="text-muted-foreground text-sm mb-4">
      There was an error loading the audit logs. Please try again.
    </p>
    <Button variant="outline" size="sm" onClick={onRetry}>
      <RefreshCw className="size-4 mr-2" />
      Retry
    </Button>
  </div>
);

export default AuditLogsPage;
