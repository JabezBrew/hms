import { purchaseRequestPath } from '../procurement/purchaseRequestPath';
import { usePurchaseRequestAccess } from '../procurement/usePurchaseRequestAccess';
import { useLocation, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useLayoutEffect, useState } from 'react';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TableViewport } from '@/components/ui/TableViewport';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { navigateToReturnTo } from '@/shared/lib/returnTo';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  StockLevelBadge,
  StockLevelIndicator,
  ExpiryBadge,
  InlineStockMovementTimeline,
} from '@/components/inventory';
import {
  useInventoryItem,
  useItemMovements,
  useItemExpiryTrackers,
  useItemStockByLocation,
} from '@/features/inventory/hooks';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { format, isFuture, parseISO } from 'date-fns';
import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import Edit from 'lucide-react/dist/esm/icons/pencil.js';
import MoreHorizontal from 'lucide-react/dist/esm/icons/more-horizontal.js';
import Package from 'lucide-react/dist/esm/icons/package.js';
import MapPin from 'lucide-react/dist/esm/icons/map-pin.js';
import Boxes from 'lucide-react/dist/esm/icons/boxes.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import ShoppingCart from 'lucide-react/dist/esm/icons/shopping-cart.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Tag from 'lucide-react/dist/esm/icons/tag.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';

const USD_CURRENCY_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
});

const US_NUMBER_FORMATTER = new Intl.NumberFormat('en-US');

/**
 * Format currency
 */
function formatCurrency(amount) {
  return amount == null ? 'Unavailable' : USD_CURRENCY_FORMATTER.format(amount);
}

function stockValue(item) {
  return item.unit_price == null || item.total_stock == null ? null : item.total_stock * item.unit_price;
}

/**
 * Format number
 */
function formatNumber(value) {
  return value == null ? '—' : US_NUMBER_FORMATTER.format(value);
}

function DetailGroup({ title, icon: Icon, children }) {
  return (
    <Card className="min-w-0 gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="size-4 text-muted-foreground" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm [&>dt]:text-muted-foreground [&>dd]:text-right [&>dd]:tabular-nums [&>dd]:[overflow-wrap:anywhere]">
          {children}
        </dl>
      </CardContent>
    </Card>
  );
}

function OverviewTab({ item }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-4">
      <DetailGroup title="Item details" icon={Package}>
        <dt>Item type</dt><dd className="capitalize">{item.item_type || '—'}</dd>
        <dt>Controlled</dt><dd>{item.is_controlled ? 'Yes' : 'No'}</dd>
        <dt>Reorder quantity</dt><dd>{formatNumber(item.reorder_quantity)}</dd>
        <dt>Max stock</dt><dd>{formatNumber(item.max_stock_level)}</dd>
        {item.description && <><dt>Description</dt><dd>{item.description}</dd></>}
      </DetailGroup>
      {item.supplier_name && (
        <DetailGroup title="Supplier" icon={Building2}>
          <dt>Name</dt><dd>{item.supplier_name}</dd>
          {item.supplier_code && <><dt>Supplier code</dt><dd>{item.supplier_code}</dd></>}
          {item.lead_time_days != null && <><dt>Lead time</dt><dd>{item.lead_time_days} days</dd></>}
        </DetailGroup>
      )}
      <DetailGroup title="Activity" icon={Clock}>
        {item.created_at && <><dt>Created</dt><dd>{format(parseISO(item.created_at), 'MMM d, yyyy')}</dd></>}
        {item.updated_at && <><dt>Last updated</dt><dd>{format(parseISO(item.updated_at), 'MMM d, yyyy HH:mm')}</dd></>}
        <dt>Nearest expiry</dt>
        <dd>{item.nearest_expiry ? format(parseISO(item.nearest_expiry), 'MMM d, yyyy') : '—'}</dd>
        <dt>Status</dt>
        <dd>
          {item.is_active == null ? '—' : (
            <Badge variant={item.is_active ? 'default' : 'secondary'}>{item.is_active ? 'Active' : 'Inactive'}</Badge>
          )}
        </dd>
      </DetailGroup>
    </div>
  );
}

function StockSummary({ item }) {
  const values = [
    ['Total stock', formatNumber(item.total_stock)],
    ['Reorder level', formatNumber(item.reorder_level)],
    ['Unit price', formatCurrency(item.unit_price)],
    ['Stock value', formatCurrency(stockValue(item))],
  ];
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <dl className="grid grid-cols-2 gap-3 @[30rem]:grid-cols-4">
        {values.map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className={cn('mt-0.5 flex min-h-7 items-center tabular-nums [overflow-wrap:anywhere]',
              value === 'Unavailable' ? 'text-sm text-muted-foreground' : 'text-lg font-semibold')}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {item.max_stock_level > 0 && item.reorder_level != null && item.total_stock != null && (
        <StockLevelIndicator className="mt-3" stockLevel={item.total_stock}
          reorderLevel={item.reorder_level} maxStock={item.max_stock_level} />
      )}
    </div>
  );
}

/**
 * StockByLocationTab - Stock levels across locations
 */
function StockByLocationTab({ itemId }) {
  const onHandOnly = isRustV2ApiMode();
  const { data: stockData, isLoading, isError, refetch } = useItemStockByLocation(itemId);
  if (isError) return <PageState variant="error" fullHeight={false} title="Could not load stock by location" action={refetch} />;

  const locations = stockData?.results || stockData || [];

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  if (!locations.length) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <MapPin className="size-10 text-muted-foreground/50 mb-3" />
        <p className="text-sm text-muted-foreground">
          No stock at any location
        </p>
      </div>
    );
  }

  return (
    <TableViewport stickyColumn={1} className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full">
        <thead className="bg-muted/50 border-b border-border">
          <tr>
            <th className="text-left px-4 py-3 text-sm font-medium text-muted-foreground">
              Location
            </th>
            {!onHandOnly && (
              <>
                <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">Available</th>
                <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">Reserved</th>
              </>
            )}
            <th className="whitespace-nowrap px-4 py-3 text-right text-sm font-medium text-muted-foreground">
              {onHandOnly ? 'On hand' : 'Total'}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {locations.map((loc) => (
            <tr key={loc.id || loc.location_id} className="hover:bg-muted/30 transition-colors">
              <td className="px-4 py-3">
                <div className="flex items-center gap-2">
                  <MapPin className="size-4 text-muted-foreground" />
                  <span className="text-sm">{loc.location_name || loc.name}</span>
                  {loc.location_type && (
                    <Badge variant="outline" className="text-xs">
                      {loc.location_type}
                    </Badge>
                  )}
                </div>
              </td>
              {!onHandOnly && (
                <>
                  <td className="px-4 py-3 text-right text-sm tabular-nums">
                    {formatNumber(loc.available_quantity ?? loc.quantity ?? 0)}
                  </td>
                  <td className="px-4 py-3 text-right text-sm tabular-nums text-muted-foreground">
                    {formatNumber(loc.reserved_quantity ?? 0)}
                  </td>
                </>
              )}
              <td className="px-4 py-3 text-right text-sm font-semibold tabular-nums">
                {formatNumber(onHandOnly ? loc.quantity_on_hand
                  : (loc.available_quantity ?? loc.quantity ?? 0) + (loc.reserved_quantity ?? 0))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableViewport>
  );
}

/**
 * BatchesTab - Expiry tracking for batches
 */
function BatchesTab({ itemId }) {
  const { data: batchesData, isLoading, isError, refetch } = useItemExpiryTrackers(itemId);
  if (isError) return <PageState variant="error" fullHeight={false} title="Could not load batches" action={refetch} />;

  const batches = batchesData?.results || batchesData || [];

  // Sort by expiry date (FEFO)
  const sortedBatches = batches.toSorted((a, b) => {
    const dateA = a.expiry_date ? parseISO(a.expiry_date) : new Date('9999-12-31');
    const dateB = b.expiry_date ? parseISO(b.expiry_date) : new Date('9999-12-31');
    return dateA - dateB;
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  if (!batches.length) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <Boxes className="size-10 text-muted-foreground/50 mb-3" />
        <p className="text-sm text-muted-foreground">
          No batches tracked
        </p>
      </div>
    );
  }

  // The earliest listed batch may already be expired or depleted.
  const first = sortedBatches[0];
  const highlightFirst = first.quantity > 0 && first.expiry_date && isFuture(parseISO(first.expiry_date));
  return (
    <TableViewport stickyColumn={1} className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full min-w-[36rem]">
        <thead className="bg-muted/50 border-b border-border">
          <tr>
            <th className="text-left px-4 py-3 text-sm font-medium text-muted-foreground">
              Batch Number
            </th>
            <th className="text-right px-4 py-3 text-sm font-medium text-muted-foreground">
              Quantity
            </th>
            <th className="text-left px-4 py-3 text-sm font-medium text-muted-foreground">
              Location
            </th>
            <th aria-sort="ascending" className="text-center px-4 py-3 text-sm font-medium text-muted-foreground">
              Expiry Date
            </th>
            <th className="text-center px-4 py-3 text-sm font-medium text-muted-foreground">
              Status
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sortedBatches.map((batch, index) => (
            <tr
              key={batch.batch_id || batch.id || index}
              className={cn(
                'hover:bg-muted/30 transition-colors',
                highlightFirst && index === 0 && 'bg-emerald-500/5'
              )}
            >
              <td className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-mono">{batch.batch_number || '-'}</span>
                  {highlightFirst && index === 0 && (
                    <Badge variant="outline" className="text-xs bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 border-emerald-500/30">
                      FEFO
                    </Badge>
                  )}
                </div>
              </td>
              <td className="px-4 py-3 text-right text-sm font-semibold tabular-nums">
                {formatNumber(batch.quantity)}
              </td>
              <td className="px-4 py-3 text-sm text-muted-foreground">
                {batch.location_name || '—'}
              </td>
              <td className="px-4 py-3 text-center">
                {batch.expiry_date ? (
                  <span className="whitespace-nowrap text-sm tabular-nums">
                    {format(parseISO(batch.expiry_date), 'MMM d, yyyy')}
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">-</span>
                )}
              </td>
              <td className="px-4 py-3 text-center">
                {batch.expiry_date && <ExpiryBadge expiryDate={batch.expiry_date} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableViewport>
  );
}

/**
 * MovementsTab - Stock movement history
 */
function MovementsTab({ itemId }) {
  const { data: movementsData, isLoading, isError, refetch } = useItemMovements(itemId, { page_size: 50 });
  if (isError) return <PageState variant="error" fullHeight={false} title="Could not load stock movements" action={refetch} />;

  const movements = movementsData?.results || movementsData || [];

  return (
    <InlineStockMovementTimeline
      movements={movements}
      isLoading={isLoading}
      showLocation={true}
    />
  );
}

/**
 * OrdersTab - Related purchase orders and requisitions
 */
function OrdersTab({ onCreate, navigate, createLabel }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-4">
      <p className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">
        Browse purchase orders for all items.
      </p>
      <Button variant="outline" size="sm" onClick={() => navigate('/inventory/purchase-orders')}>
        <FileText data-icon="inline-start" />
        Purchase Orders
      </Button>
      {onCreate && <Button size="sm" onClick={onCreate}>
        <ShoppingCart data-icon="inline-start" />
        {createLabel}
      </Button>}
    </div>
  );
}

/**
 * ItemDetailPage - Item detail view with tabs
 */
export default function ItemDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [catalogDenied, setCatalogDenied] = useState(false);
  const itemMutationAvailable = !isRustV2ApiMode();
  const canPurchase = usePurchaseRequestAccess();

  const activeTab = searchParams.get('tab') || 'overview';

  const { data: item, isLoading, error, refetch } = useInventoryItem(id);
  useLayoutEffect(() => { if (isRustV2ApiMode() && isCurrentReadDenial(error)) setCatalogDenied(true); }, [error]);
  // Once a genuine current read is denied, later failures cannot revive the
  // cached item. A separate authorized workflow owns catalog administration.
  const itemConcealed = !itemMutationAvailable && (catalogDenied || isCurrentReadDenial(error));

  const handleTabChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('tab', value);
      return params;
    });
  };

  const handleBack = () => {
    navigateToReturnTo(navigate, location, '/inventory/items');
  };

  const handleEdit = () => {
    navigate(`/inventory/items/${id}?action=edit`);
  };

  const purchasePath = itemMutationAvailable
    ? `/inventory/requisitions?action=create&items=${id}`
    : canPurchase && !error && item?.is_active !== false && !item?.controlled && !item?.is_controlled && purchaseRequestPath([id]);
  const handleCreateRequisition = purchasePath ? () => navigate(purchasePath) : null;
  const createLabel = itemMutationAvailable ? 'Create Requisition' : 'New purchase requisition';

  // Loading state
  if (itemConcealed) return <PageShell><PageState variant="error" title="Inventory item unavailable" description="A current protected request was denied. Previous item details are hidden. Open catalog administration to refresh current authority." action={<Button type="button" variant="outline" onClick={() => navigate(`/inventory/catalog/${id}`)}>Open catalog administration</Button>} /></PageShell>;

  if (isLoading) {
    return (
      <PageState variant="loading" fullHeight={false} className="space-y-6">
        <div className="flex items-center gap-4">
          <Skeleton className="size-10" />
          <div>
            <Skeleton className="h-8 w-64" />
            <Skeleton className="h-5 w-48 mt-2" />
          </div>
        </div>
        <Skeleton className="h-10 w-full max-w-md" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
        </div>
      </PageState>
    );
  }

  // Error state
  if (error && !item) {
    return (
      <PageState
        variant="error"
        title="Error Loading Item"
        description={error.message}
        action={(
          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" onClick={handleBack}>
              <ArrowLeft className="size-4 mr-2" />
              Back to Items
            </Button>
            <Button onClick={() => refetch()} className="font-mono text-xs">
              <RefreshCw className="size-4 mr-2" />
              Retry
            </Button>
          </div>
        )}
      />
    );
  }

  // Not found
  if (!item) {
    return (
      <PageState
        variant="empty"
        title="Item Not Found"
        description="The requested item does not exist or has been deleted."
        action={(
          <Button variant="outline" onClick={handleBack}>
            <ArrowLeft className="size-4 mr-2" />
            Back to Items
          </Button>
        )}
      />
    );
  }

  return (
    <PageShell>
      <PageHeader
        contentClassName="[&>div:first-child]:basis-[25rem]"
        title={(
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="[overflow-wrap:anywhere]">{item.name}</span>
            {item.is_controlled && (
              <Badge variant="destructive">Controlled</Badge>
            )}
          </span>
        )}
        description={(
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground [overflow-wrap:anywhere]">
            <span className="flex items-center gap-1.5">
              <Tag className="size-4" />
              <span className="font-mono text-sm">{item.sku || item.code || 'No SKU'}</span>
            </span>
            {(item.category_name || item.category) && (
              <span className="flex items-center gap-1.5">
                <Package className="size-4" />
                <span className="text-sm">{item.category_name || item.category}</span>
              </span>
            )}
            {(item.unit_of_measure || item.unit) && <span>Unit: {item.unit_of_measure || item.unit}</span>}
            {item.total_stock != null && (
              <StockLevelBadge stockLevel={item.total_stock} reorderLevel={item.reorder_level} showQuantity={false} />
            )}
          </div>
        )}
        actions={(
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {itemMutationAvailable && (
              <Button variant="outline" onClick={handleEdit}>
                <Edit className="size-4 mr-2" />
                Edit
              </Button>
            )}
            {!itemMutationAvailable ? (
              <Button variant="outline" onClick={() => navigate(`/inventory/catalog/${id}`)} disabled={Boolean(error)}>
                <Edit data-icon="inline-start" />
                Open catalog administration
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="Item actions">
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {handleCreateRequisition && <>
                  <DropdownMenuItem onClick={handleCreateRequisition}>
                    <ShoppingCart className="size-4 mr-2" />
                    {createLabel}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>}
                <DropdownMenuItem onClick={() => refetch()}>
                  <RefreshCw className="size-4 mr-2" />
                  Refresh
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      >
        <Button
          variant="ghost"
          size="sm"
          className="w-fit -ml-2"
          onClick={handleBack}
        >
          <ArrowLeft className="size-4 mr-2" />
          Back to Items
        </Button>
      </PageHeader>

      <div className="@container min-w-0 space-y-4 p-4 lg:p-6">
        {error ? <Alert variant="destructive">
          <AlertTitle>Current item could not be refreshed</AlertTitle>
          <AlertDescription>
            <p>The last loaded item details are shown. Refresh before making another correction.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>Retry item refresh</Button>
          </AlertDescription>
        </Alert> : null}
        <StockSummary item={item} />

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={handleTabChange}>
          <TabsList className="h-auto w-full flex-wrap [&>button]:h-8 [&>button]:px-2">
            <TabsTrigger value="overview" className="text-sm">
              <Package className="size-4" />
              Overview
            </TabsTrigger>
            <TabsTrigger value="locations" className="text-sm">
              <MapPin className="size-4" />
              Stock by Location
            </TabsTrigger>
            <TabsTrigger value="batches" className="text-sm">
              <Boxes className="size-4" />
              Batches
            </TabsTrigger>
            <TabsTrigger value="movements" className="text-sm">
              <Activity className="size-4" />
              Movements
            </TabsTrigger>
            <TabsTrigger value="orders" className="text-sm">
              <ShoppingCart className="size-4" />
              Orders
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="mt-2 min-w-0">
            <OverviewTab item={item} />
            {!itemMutationAvailable && (
              <p className="mt-3 text-sm text-muted-foreground" role="note">
                Current metadata, dated corrections and active-state review are available in catalog administration.
                Stock and recorded operations stay separate.
              </p>
            )}
          </TabsContent>

          <TabsContent value="locations" className="mt-2 min-w-0">
            <StockByLocationTab itemId={id} />
          </TabsContent>

          <TabsContent value="batches" className="mt-2 min-w-0">
            <BatchesTab itemId={id} />
          </TabsContent>

          <TabsContent value="movements" className="mt-2 min-w-0">
            <MovementsTab itemId={id} />
          </TabsContent>

          <TabsContent value="orders" className="mt-2 min-w-0">
            <OrdersTab onCreate={handleCreateRequisition} navigate={navigate} createLabel={createLabel} />
          </TabsContent>
        </Tabs>
      </div>
    </PageShell>
  );
}
