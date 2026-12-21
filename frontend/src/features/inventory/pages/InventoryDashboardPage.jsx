import { purchaseRequestPath } from '../procurement/purchaseRequestPath';
import { usePurchaseRequestAccess } from '../procurement/usePurchaseRequestAccess';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import {
  InventoryStatsRow,
  LowStockAlert,
  ExpiringItemsWidget,
} from '@/components/inventory';
import {
  useInventoryDashboardMetrics,
  useLowStockAlerts,
  useExpiringItems,
} from '@/features/inventory/hooks';
import { cn } from '@/lib/utils';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { canReadCatalog } from '../catalog/access';
import { canReadProcurement } from '../procurement/access';
import { NativeExpiryPreview } from '../analytics/NativeInventorySignals';
import { nativeInventoryKey, useInventorySignalAccess, useNativeInventorySummary } from '../analytics/nativeReads';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import FileBox from 'lucide-react/dist/esm/icons/file-box.js';
import AlertCircle from 'lucide-react/dist/esm/icons/alert-circle.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import ShoppingCart from 'lucide-react/dist/esm/icons/shopping-cart.js';
import Package from 'lucide-react/dist/esm/icons/package.js';

const DEFAULT_EMPTY_ARRAY = [];

/**
 * PendingActionsWidget - Shows pending actions requiring attention
 */
function PendingActionsWidget({ isLoading, metrics, className, canReadRegisters = true }) {
  const navigate = useNavigate();

  // Use real data from metrics, default to 0
  const pendingActions = {
    requisitions_pending: metrics?.pending_requisitions || 0,
    grns_to_inspect: metrics?.pending_grns || 0,
    discrepancies: canReadRegisters ? metrics?.discrepancies || 0 : 0,
  };

  if (isLoading) {
    return (
      <Card className={cn('min-w-0 gap-2 py-4', className)}>
        <CardHeader className="px-4">
          <Skeleton className="h-5 w-32" />
        </CardHeader>
        <CardContent className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </CardContent>
      </Card>
    );
  }

  const actions = [
    {
      label: 'Requisitions pending approval',
      count: pendingActions.requisitions_pending,
      icon: ClipboardList,
      href: '/inventory/requisitions?status=pending',
      variant: 'warning',
    },
    {
      label: 'GRNs to inspect',
      count: pendingActions.grns_to_inspect,
      icon: FileBox,
      href: '/inventory/grns?status=pending_inspection',
      variant: 'default',
    },
    {
      label: 'Discrepancies to resolve',
      count: pendingActions.discrepancies,
      icon: AlertCircle,
      href: '/inventory/controlled?tab=discrepancies',
      variant: 'danger',
    },
  ].filter(action => action.count > 0);

  return (
    <Card className={cn('min-w-0 gap-2 py-4', className)}>
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-base">
          <ClipboardList className="size-5 text-amber-500" />
          Pending Actions
        </CardTitle>
      </CardHeader>
      <CardContent className="divide-y px-4">
        {actions.length === 0 ? (
          <div className="flex items-center gap-2 py-2">
            <Package className="size-4 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              No pending actions
            </p>
          </div>
        ) : (
          actions.map((action) => (
            <button
              type="button"
              key={action.href}
              className="flex w-full items-center justify-between gap-2 py-2.5 hover:bg-muted/50 focus-visible:outline-ring text-left"
              onClick={() => navigate(action.href)}
            >
              <div className="flex items-center gap-2">
                <action.icon className={cn(
                  'size-4 shrink-0',
                  action.variant === 'warning' && 'text-amber-700 dark:text-amber-300',
                  action.variant === 'danger' && 'text-rose-700 dark:text-rose-300',
                  action.variant === 'default' && 'text-muted-foreground'
                )} />
                <span className="text-sm">{action.label}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className={cn(
                  'font-mono text-lg font-semibold',
                  action.variant === 'warning' && 'text-amber-700 dark:text-amber-300',
                  action.variant === 'danger' && 'text-rose-700 dark:text-rose-300'
                )}>
                  {action.count}
                </span>
                <ArrowRight className="size-4 text-muted-foreground" />
              </div>
            </button>
          ))
        )}
      </CardContent>
    </Card>
  );
}

/**
 * RecentActivityWidget - Shows recent inventory activity
 */
function RecentActivityWidget({ isLoading, activities = DEFAULT_EMPTY_ARRAY, className }) {
  // Use real activity data passed from parent
  const recentActivity = activities;

  if (isLoading) {
    return (
      <Card className={cn('bg-card/30 border-border/50', className)}>
        <CardHeader className="pb-3">
          <Skeleton className="h-5 w-32" />
        </CardHeader>
        <CardContent className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-start gap-3">
              <Skeleton className="size-2 rounded-full mt-2" />
              <div className="space-y-1 flex-1">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={cn('bg-card/30 border-border/50', className)}>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Activity className="size-5 text-sky-500" />
          Recent Activity
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {recentActivity.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <Activity className="size-10 text-muted-foreground/50 mb-3" />
            <p className="text-sm text-muted-foreground">
              No recent activity
            </p>
          </div>
        ) : (
          recentActivity.map((activity) => (
            <div key={activity.id} className="flex items-start gap-3">
              <div className="mt-1.5">
                <div className="size-2 rounded-full bg-sky-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm truncate">{activity.description}</p>
                <p className="text-xs text-muted-foreground font-mono">
                  {activity.timestamp}
                </p>
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

/**
 * QuickActionsWidget - Quick action buttons
 */
function QuickActionsWidget({ className, nativeUser, canReadRegisters = true }) {
  const canPurchase = usePurchaseRequestAccess();
  const quickActions = [
    {
      label: nativeUser ? 'Item catalog' : 'Add Item',
      icon: nativeUser ? Package : Plus,
      href: nativeUser ? '/inventory/catalog' : '/inventory/items?action=create',
      variant: nativeUser ? 'outline' : 'default',
      hidden: nativeUser && !canReadCatalog(nativeUser),
    },
    {
      label: nativeUser ? 'New purchase requisition' : 'Create Requisition',
      icon: ShoppingCart,
      href: nativeUser ? purchaseRequestPath() : '/inventory/requisitions?action=create',
      hidden: nativeUser && !canPurchase,
      variant: 'outline',
    },
    {
      label: nativeUser ? 'Controlled registers' : 'Record Count',
      hidden: !canReadRegisters,
      icon: ClipboardList,
      href: nativeUser ? '/inventory/controlled' : '/inventory/controlled?action=count',
      variant: 'outline',
    },
  ].filter(action => !action.hidden);
  if (!quickActions.length) return null;

  return (
    <Card className={cn('min-w-0 gap-3 py-4', className)}>
      <CardHeader className="px-4">
        <CardTitle className="text-base">Quick Actions</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 px-4">
        {quickActions.map((action) => (
          <Button
            key={action.href}
            variant={action.variant}
            className="h-auto min-h-9 w-full justify-start whitespace-normal text-left"
            asChild
          >
            <Link to={action.href}>
              <action.icon data-icon="inline-start" />
              {action.label}
            </Link>
          </Button>
        ))}
      </CardContent>
    </Card>
  );
}

/**
 * InventoryDashboardPage - Main inventory dashboard
 */
function LegacyInventoryDashboard() {
  const navigate = useNavigate();

  // Fetch dashboard data
  const {
    data: metrics,
    isLoading: metricsLoading,
    refetch: refetchMetrics,
  } = useInventoryDashboardMetrics();

  const {
    data: lowStockItems,
    isLoading: lowStockLoading,
  } = useLowStockAlerts({ limit: 10 });

  const {
    data: expiringItems,
    isLoading: expiringLoading,
  } = useExpiringItems({ days: 30, limit: 10 });

  const isLoading = metricsLoading;

  const handleRefresh = () => {
    refetchMetrics();
  };

  const handleCreateRequisition = (items) => {
    // Navigate to requisition creation with pre-selected items
    const itemIds = items.map(item => item.id).join(',');
    navigate(`/inventory/requisitions?action=create&items=${itemIds}`);
  };

  return (
    <PageShell>
      <PageHeader
        title="Inventory Dashboard"
        description="Monitor stock levels, manage procurement, and track inventory health"
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={handleRefresh}>
              {isLoading ? (
                <LoadingSpinner className="mr-2 h-4 w-8" />
              ) : (
                <RefreshCw className="size-4 mr-2" />
              )}
              Refresh
            </Button>
            <Button onClick={() => navigate('/inventory/items?action=create')}>
              <Plus className="size-4 mr-2" />
              Add Item
            </Button>
          </div>
        )}
      />

      <div className="p-4 sm:p-6 space-y-6">
        {/* Stats Row */}
        <InventoryStatsRow stats={metrics} isLoading={metricsLoading} />

        {/* Main Content Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column - Alerts */}
          <div className="lg:col-span-2 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <LowStockAlert
                items={lowStockItems?.results || lowStockItems || []}
                limit={5}
                isLoading={lowStockLoading}
                onCreateRequisition={handleCreateRequisition}
              />
              <ExpiringItemsWidget
                items={expiringItems?.results || expiringItems || []}
                limit={5}
                isLoading={expiringLoading}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <PendingActionsWidget isLoading={isLoading} metrics={metrics} />
              <RecentActivityWidget isLoading={isLoading} activities={[]} />
            </div>
          </div>

          {/* Right Column - Quick Actions */}
          <div className="space-y-6">
            <QuickActionsWidget />
          </div>
        </div>
      </div>
    </PageShell>
  );
}

const NATIVE_COUNT_FORMATTER = new Intl.NumberFormat('en-GB');

function NativeStockMetrics({ stats }) {
  const metrics = [
    { key: 'total_items', label: 'Active inventory items' },
    { key: 'low_stock_count', label: 'Depleted stock batches' },
    { key: 'expiring_soon_count', label: 'Batches expiring within 30 days' },
  ];
  return <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
    {metrics.map(({ key, label }) => (
      <div key={key} className="flex min-w-0 flex-col justify-between gap-1 rounded-xl border bg-card px-4 py-3">
        <dt className="text-sm text-muted-foreground">{label}</dt>
        <dd className="text-2xl font-semibold tabular-nums break-words">{NATIVE_COUNT_FORMATTER.format(stats[key])}</dd>
      </div>
    ))}
  </dl>;
}

function NativeInventoryDashboardContent({ scope, user }) {
  const client = useQueryClient();
  const summary = useNativeInventorySummary(scope);
  const canReadRegisters = canAccessPath(user, '/inventory/controlled');
  const metrics = summary.isError ? null : summary.data?.data;
  const refresh = () => client.invalidateQueries({ queryKey: nativeInventoryKey(scope) });
  return <PageShell>
    <PageHeader title="Inventory Dashboard" actions={(
      <div className="flex flex-wrap gap-2">
        {canReadProcurement(user) && (
          <Button asChild variant="outline"><Link to="/inventory/procurement">Procurement</Link></Button>
        )}
        <Button type="button" variant="outline" disabled={summary.isFetching} onClick={refresh}>Refresh</Button>
        <Button asChild><Link to="/inventory/items">View items</Link></Button>
      </div>
    )} />
    <div className="@container grid min-w-0 gap-4 p-4 lg:p-6">
      {summary.isError ? <PageState variant="error" fullHeight={false} title="Could not load the inventory summary" action={refresh} />
        : summary.isPending ? <PageState variant="loading" fullHeight={false} title="Loading the inventory summary" />
          : metrics && <NativeStockMetrics stats={metrics} />}
      <div className="grid min-w-0 items-start gap-4 @[42rem]:grid-cols-[minmax(0,1fr)_minmax(14rem,32%)]">
        <NativeExpiryPreview scope={scope} />
        <div className="grid min-w-0 gap-4">
          {metrics && <PendingActionsWidget metrics={metrics} canReadRegisters={canReadRegisters} />}
          <QuickActionsWidget nativeUser={user} canReadRegisters={canReadRegisters} />
        </div>
      </div>
    </div>
  </PageShell>;
}

function NativeInventoryDashboard() {
  const { user, scope } = useInventorySignalAccess();
  if (!scope) return <PageShell><PageState variant="error" title="Inventory dashboard unavailable" /></PageShell>;
  return <NativeInventoryDashboardContent key={scope} scope={scope} user={user} />;
}

export default function InventoryDashboardPage() {
  return isRustV2ApiMode() ? <NativeInventoryDashboard /> : <LegacyInventoryDashboard />;
}
