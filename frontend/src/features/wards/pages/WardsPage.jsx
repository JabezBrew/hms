import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import BarChart3 from 'lucide-react/dist/esm/icons/chart-column.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import { useContext, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { AuthContext } from '@/lib/auth/AuthContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ROLE_GROUPS } from '@/shared/constants/roles';
import { userCanAccess } from '@/shared/lib/access';
import { canManageWardBeds } from '@/shared/lib/features';
import { getAuthJSON } from '@/lib/auth-storage';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import VirtualizedTable from '@/components/ui/VirtualizedTable';

import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageState } from '@/shared/components/page/PageState';
import { StaticCatalogLoading } from '@/shared/components/StaticCatalogLoading';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useWards } from '@/features/wards/hooks/useWardQueries';
import { useDebounce } from '@/hooks/use-debounce';
import { useRouteTableState } from '@/shared/hooks/useRouteTableState';

const WARD_TYPE_LABELS = {
  general: 'General',
  private: 'Private',
  icu: 'ICU',
  emergency: 'Emergency',
  maternity: 'Maternity',
  pediatric: 'Pediatric',
  psychiatric: 'Psychiatric',
  isolation: 'Isolation',
};

const EMPTY_WARD_STATS = {
  total: 0,
  totalBeds: 0,
  occupied: 0,
  available: 0,
  avgOccupancy: '0.0',
};

function getOccupancyStyle(rate) {
  if (rate < 60) return { color: 'text-emerald-700 dark:text-emerald-400', bg: 'bg-emerald-500', label: 'Low' };
  if (rate < 85) return { color: 'text-amber-700 dark:text-amber-400', bg: 'bg-amber-500', label: 'Moderate' };
  return { color: 'text-rose-700 dark:text-rose-400', bg: 'bg-rose-500', label: 'High' };
}

function occupiedCount(ward) {
  // Reserved and cleaning beds count against availability without being occupied.
  return ward.occupied_beds_count ?? Math.max(0,
    (ward.total_beds || 0) - (ward.available_beds_count || 0) -
    (ward.reserved_beds_count || 0) - (ward.cleaning_beds_count || 0) -
    (ward.maintenance_beds_count || 0));
}

function calculateWardStats(wards) {
  if (!wards.length) return EMPTY_WARD_STATS;

  const totals = wards.reduce((acc, ward) => {
    const totalBeds = ward.total_beds || 0;
    const availableBeds = ward.available_beds_count || 0;

    acc.totalBeds += totalBeds;
    acc.available += availableBeds;
    acc.occupied += occupiedCount(ward);
    return acc;
  }, { totalBeds: 0, available: 0, occupied: 0 });

  const { occupied } = totals;
  const avgOccupancy = totals.totalBeds > 0 ? (occupied / totals.totalBeds) * 100 : 0;

  return {
    total: wards.length,
    totalBeds: totals.totalBeds,
    occupied,
    available: totals.available,
    avgOccupancy: avgOccupancy.toFixed(1),
  };
}

const WARD_COLUMNS = [
  {
    key: 'ward',
    header: 'Ward',
    width: '200px',
    render: (ward) => (
      <div className="min-w-0">
        <p className="whitespace-normal font-medium text-foreground">{ward.name}</p>
        {ward.description && <p className="truncate text-xs text-muted-foreground">{ward.description}</p>}
      </div>
    ),
  },
  {
    key: 'type',
    header: isRustV2ApiMode() ? 'Code' : 'Type',
    width: '100px',
    render: (ward) => (
      <Badge variant="outline" className="max-w-full whitespace-normal text-xs [overflow-wrap:anywhere]">
        {isRustV2ApiMode() ? ward.code : WARD_TYPE_LABELS[ward.ward_type] || ward.ward_type || 'Ward'}
      </Badge>
    ),
  },
  {
    key: 'beds',
    header: 'Beds',
    width: '64px',
    headerClassName: 'text-center',
    cellClassName: 'text-center font-mono text-sm',
    render: (ward) => ward.total_beds || 0,
  },
  {
    key: 'available',
    header: 'Available',
    width: '96px',
    headerClassName: 'text-center',
    cellClassName: 'text-center font-mono text-sm text-emerald-700 dark:text-emerald-400',
    render: (ward) => ward.available_beds_count || 0,
  },
  {
    key: 'occupied',
    header: 'Occupied',
    width: '96px',
    headerClassName: 'text-center',
    cellClassName: 'text-center font-mono text-sm text-rose-700 dark:text-rose-400',
    render: occupiedCount,
  },
  {
    key: 'occupancy',
    header: 'Occupancy',
    width: '160px',
    render: (ward) => {
      const occupancyStyle = getOccupancyStyle(ward.occupancy_rate || 0);
      return (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className={cn('font-mono', occupancyStyle.color)}>
              {(ward.occupancy_rate || 0).toFixed(0)}%
            </span>
            <span className="text-muted-foreground">{occupancyStyle.label}</span>
          </div>
          <div className="h-2 rounded-full bg-muted">
            <div
              className={cn('h-2 rounded-full', occupancyStyle.bg)}
              style={{ width: `${Math.min(ward.occupancy_rate || 0, 100)}%` }}
            />
          </div>
        </div>
      );
    },
  },
  {
    key: 'status',
    header: 'Status',
    width: '96px',
    render: (ward) => (
      <Badge
        variant="outline"
        className={cn(
          'text-xs',
          ward.is_active
            ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
            : 'border-border text-muted-foreground'
        )}
      >
        {ward.is_active ? 'Active' : 'Inactive'}
      </Badge>
    ),
  },
];

function WardsPageActions({ isAdmin, onRefresh, onOpenReports, onCreateWard }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="icon"
        onClick={onRefresh}
        aria-label="Refresh wards"
        title="Refresh wards"
      >
        <RefreshCw className="size-4" />
      </Button>
      {onOpenReports && (
        <Button variant="outline" onClick={onOpenReports}>
          <BarChart3 className="size-4 mr-2" />
          Reports
        </Button>
      )}
      {isAdmin && (
        <Button onClick={onCreateWard}>
          <Plus className="size-4 mr-2" />
          New Ward
        </Button>
      )}
    </div>
  );
}

function WardStatsGrid({ stats, pending }) {
  return (
    <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-4">
      {[
        ['Wards shown', stats.total],
        ['Total Beds', stats.totalBeds],
        ['Available', stats.available],
        ['Occupancy', stats.totalBeds ? stats.avgOccupancy + '%' : '—'],
      ].map(([label, value]) => (
        <div key={label} className="bg-card px-3 py-2">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-mono text-lg font-semibold tabular-nums">
            {pending ? <Skeleton className="h-7 w-12" /> : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function WardsHero({ stats, pending, isAdmin, onRefresh, onOpenReports, onCreateWard }) {
  return (
    <div className="bg-card border-b border-border">
      <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6">
        <PageHeader
          title="Ward Management"
          description="Bed availability and occupancy for the wards shown."
          wrap={false}
          className="border-none bg-transparent p-0"
          size="md"
          actions={(
            <WardsPageActions
              isAdmin={isAdmin}
              onRefresh={onRefresh}
              onOpenReports={onOpenReports}
              onCreateWard={onCreateWard}
            />
          )}
        />
        {stats && <WardStatsGrid stats={stats} pending={pending} />}
      </div>
    </div>
  );
}

function WardsSearch({ search, onSearchChange }) {
  return (
    <div className="mb-3">
      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          aria-label="Search wards"
          placeholder="Search wards..."
          className="pl-10 font-mono text-sm"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
        />
      </div>
    </div>
  );
}

function EmptyWardsState({ hasWards, isAdmin, onCreateWard }) {
  return (
    <div className="text-center py-16">
      <Building2 className="size-12 text-muted-foreground mx-auto mb-4" />
      <h3 className="text-lg font-medium text-foreground">
        {hasWards ? 'No wards match your search' : 'No wards yet'}
      </h3>
      <p className="text-muted-foreground text-sm mt-1">
        {hasWards ? 'Try adjusting your search term' : isAdmin ? 'Create your first ward to get started' : 'There are no wards to display.'}
      </p>
      {!hasWards && isAdmin && (
        <Button className="mt-4" onClick={onCreateWard}>
          <Plus className="size-4 mr-2" />
          Create Ward
        </Button>
      )}
    </div>
  );
}

function WardsTable({ wards, onOpenWard }) {
  return (
    <VirtualizedTable
      stickyColumn={1}
      rows={wards}
      rowKey={(ward) => ward.id}
      rowHeight={72}
      columns={WARD_COLUMNS}
      onRowClick={onOpenWard}
      rowClassName="hover:bg-muted/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      className="min-w-0"
      headerClassName="bg-muted/50 border-b border-border"
    />
  );
}

export default function WardsPage() {
  const navigate = useNavigate();
  const [tableState, setTableState] = useRouteTableState('wards:directoryTable', { search: '' });
  const search = tableState.search || '';
  const query = useDebounce(search.trim(), 250);
  const auth = useContext(AuthContext);
  const isAdmin = isRustV2ApiMode() ? canManageWardBeds(auth?.user) : getAuthJSON('user')?.role === 'admin';

  const {
    data: wards = [],
    catalogMetadata,
    isLoading,
    isError,
    error,
    refetch
  } = useWards({
    search: query || undefined,
  });

  const pageMeta = usePageMeta({
    title: 'Wards | Hospital Management System',
    breadcrumbs: [{ label: 'Wards', path: '/wards' }],
  });

  const stats = useMemo(() => calculateWardStats(wards), [wards]);

  const handleRefresh = () => refetch();
  const handleSearchChange = (value) => {
    setTableState((current) => ({
      ...current,
      search: value,
    }));
  };
  const handleOpenReports = userCanAccess(auth?.user, { roles: ROLE_GROUPS.WARDS })
    ? () => navigate('/wards/reports')
    : undefined;
  const handleCreateWard = () => navigate('/wards/new');
  const handleOpenWard = (ward) => navigate(`/wards/${ward.id}`);

  const pending = isLoading || query !== search.trim();
  const failed = isError && !pending;

  return (
    <PageShell>
      {pageMeta}
      <WardsHero
        stats={failed ? null : stats}
        pending={pending}
        isAdmin={isAdmin}
        onRefresh={handleRefresh}
        onOpenReports={handleOpenReports}
        onCreateWard={handleCreateWard}
      />
      <div className="max-w-7xl mx-auto px-4 py-4 sm:px-6">
        <WardsSearch search={search} onSearchChange={handleSearchChange} />
        {pending ? (
          <StaticCatalogLoading rows={Math.min(catalogMetadata?.rows ?? 6, 8)}
            className="grid gap-2 py-3" rowClassName="h-10">
            <span className="text-sm text-muted-foreground">Loading wards…</span>
          </StaticCatalogLoading>
        ) : failed ? (
          <PageState
            variant="error"
            fullHeight={false}
            title="Unable to load wards"
            description={error?.message || 'Please try again'}
            action={handleRefresh}
            icon={Building2}
          />
        ) : wards.length === 0 ? (
          <EmptyWardsState hasWards={Boolean(query)} isAdmin={isAdmin} onCreateWard={handleCreateWard} />
        ) : (
          <WardsTable wards={wards} onOpenWard={handleOpenWard} />
        )}
      </div>
    </PageShell>
  );
}
