import { purchaseRequestPath } from '../procurement/purchaseRequestPath';
import { usePurchaseRequestAccess } from '../procurement/usePurchaseRequestAccess';
import { useCallback, useState, useMemo, useEffect } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { TablePagination } from '@/components/ui/table-pagination';
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { useAfterInitialPaint } from '@/shared/hooks/useAfterInitialPaint';
import { createReturnToLocation } from '@/shared/lib/returnTo';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetBody,
  SheetTitle,
} from '@/components/ui/sheet';
import { Checkbox } from '@/components/ui/checkbox';
import {
  InventoryItemCardSkeleton,
  InventoryItemForm,
  StockLevelBadge,
  ExpiryBadge,
} from '@/components/inventory';
import {
  useInventoryItems,
  useStorageLocation,
  useInventoryCategories,
  useSuppliers,
} from '@/features/inventory/hooks';
import { useStorageLocationAccess } from '../locations/useStorageLocationAccess';
import { validId } from '../locations/model';
import { eligibleItem, MAX_LINES } from '../procurement/model';
import { useRequisitionSelection } from '../procurement/useRequisitionSelection';
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import Package from 'lucide-react/dist/esm/icons/package.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import Eye from 'lucide-react/dist/esm/icons/eye.js';
import Edit from 'lucide-react/dist/esm/icons/edit.js';
import ShoppingCart from 'lucide-react/dist/esm/icons/shopping-cart.js';
import MoreHorizontal from 'lucide-react/dist/esm/icons/more-horizontal.js';

const USD_CURRENCY_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const TAB_OPTIONS = [
  { value: 'all', label: 'All Items' },
  { value: 'low_stock', label: 'Low Stock' },
  { value: 'out_of_stock', label: 'Out of Stock' },
  { value: 'expiring', label: 'Expiring Soon' },
];

const SORT_OPTIONS = [
  { value: 'name', label: 'Name (A-Z)' },
  { value: '-name', label: 'Name (Z-A)' },
  { value: '-total_stock', label: 'Stock (High to Low)' },
  { value: 'total_stock', label: 'Stock (Low to High)' },
  { value: '-unit_price', label: 'Price (High to Low)' },
  { value: 'unit_price', label: 'Price (Low to High)' },
  { value: '-updated_at', label: 'Recently Updated' },
];

const RUST_V2_SORT_OPTIONS = [
  { value: '-updated_at', label: 'Recently Updated' },
  { value: 'updated_at', label: 'Oldest Updated' },
];

const PAGE_SIZE_OPTIONS = [12, 24, 48, 96];
const DEFAULT_PAGE_SIZE = 12;

function InventoryItemActionsMenu({
  item,
  itemMutationsAvailable,
  onViewItem,
  onEditItem,
  onCreateOrder,
}) {
  const canRequest = itemMutationsAvailable || eligibleItem(item);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild onClick={(event) => event.stopPropagation()}>
        <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${item.name}`}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={(event) => { event.stopPropagation(); onViewItem(item.id); }}>
          <Eye className="size-4 mr-2" />
          View Details
        </DropdownMenuItem>
        {itemMutationsAvailable && (
          <DropdownMenuItem onClick={(event) => { event.stopPropagation(); onEditItem(item.id); }}>
            <Edit className="size-4 mr-2" />
            Edit
          </DropdownMenuItem>
        )}
        {onCreateOrder && <DropdownMenuItem
          disabled={!canRequest}
          onClick={(event) => {
            event.stopPropagation();
            onCreateOrder(item);
          }}
        >
          <ShoppingCart className="size-4 mr-2" />
          {itemMutationsAvailable ? 'Create Order' : canRequest ? 'New purchase requisition' : 'Not eligible for purchase'}
        </DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function createItemColumns({
  selectAll,
  selectedItems,
  itemMutationsAvailable,
  onSelectAll,
  onToggleItemSelection,
  onViewItem,
  onEditItem,
  onCreateOrder,
}) {
  return [
    ...(onCreateOrder ? [{
      key: 'select',
      header: (
        <Checkbox
          aria-label="Select all items on this page"
          checked={selectAll}
          onCheckedChange={onSelectAll}
          onClick={(event) => event.stopPropagation()}
        />
      ),
      width: '48px',
      render: (item) => (
        <Checkbox
          aria-label={`Select ${item.name} (${item.sku || item.code})`}
          checked={selectedItems.has(item.id)}
          onCheckedChange={() => onToggleItemSelection(item)}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        />
      ),
    }] : []),
    {
      key: 'item',
      header: 'Item / SKU',
      width: '260px',
      render: (item) => (
        <div className="grid min-w-0 gap-1">
          <span className="break-words font-medium">{item.name}</span>
          <div className="flex flex-wrap items-center gap-1">
            <span className="break-all font-mono text-xs text-muted-foreground">{item.sku || item.code}</span>
            {(item.is_controlled || item.controlled) && <Badge variant="secondary">Controlled</Badge>}
          </div>
        </div>
      ),
    },
    {
      key: 'stock',
      header: 'Stock',
      width: '160px',
      render: (item) => (
        <StockLevelBadge
          stockLevel={item.total_stock || 0}
          reorderLevel={item.reorder_level}
          showQuantity={true}
        />
      ),
    },
    {
      key: 'category',
      header: 'Category',
      width: '134px',
      render: (item) => (
        item.category_name ? (
          <Badge variant="outline" className="max-w-full whitespace-normal text-xs [overflow-wrap:anywhere]">
            {item.category_name}
          </Badge>
        ) : (
          <span className="text-muted-foreground">-</span>
        )
      ),
    },
    {
      key: 'expiry',
      header: 'Expiry',
      width: '110px',
      render: (item) => (
        item.nearest_expiry ? (
          <ExpiryBadge expiryDate={item.nearest_expiry} />
        ) : (
          <span className="text-muted-foreground text-sm">-</span>
        )
      ),
    },
    {
      key: 'price',
      header: 'Price',
      width: '132px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (item) => (
        <span className={item.unit_price == null ? 'text-muted-foreground' : 'font-mono'}>
          {item.unit_price == null ? 'Unavailable' : USD_CURRENCY_FORMATTER.format(item.unit_price)}
          {item.unit_price != null && <span className="text-muted-foreground text-xs ml-1">
            /{item.unit_of_measure || 'ea'}
          </span>}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      width: '64px',
      render: (item) => (
        <InventoryItemActionsMenu
          item={item}
          itemMutationsAvailable={itemMutationsAvailable}
          onViewItem={onViewItem}
          onEditItem={onEditItem}
          onCreateOrder={onCreateOrder}
        />
      ),
    },
  ];
}

function ItemsLoadingState() {
  return (
    <PageState variant="loading" fullHeight={false} className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-5 w-32 mt-2" />
        </div>
        <Skeleton className="h-10 w-32" />
      </div>

      <Skeleton className="h-10 w-full max-w-md" />

      <div className="flex gap-3">
        <Skeleton className="h-10 flex-1 max-w-md" />
        <Skeleton className="h-10 w-40" />
        <Skeleton className="h-10 w-40" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {[...Array(8)].map((_, i) => (
          <InventoryItemCardSkeleton key={i} />
        ))}
      </div>
    </PageState>
  );
}

function ItemsBodyPlaceholder() {
  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="h-11 w-full max-w-lg rounded-lg bg-muted" />
      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="h-10 max-w-md flex-1 rounded-lg bg-muted" />
        <div className="h-10 w-40 rounded-lg bg-muted" />
        <div className="h-10 w-40 rounded-lg bg-muted" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {[...Array(4)].map((_, i) => (
          <InventoryItemCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

function LocationFilterLabel({ id, scope }) {
  const { data, isError } = useStorageLocation(id, { scope });
  if (!isError && data?.id === id && data.name) {
    return <span className="font-medium break-words">Stock at {data.name}</span>;
  }
  return <span className="break-all">Storage location {id}</span>;
}

function ItemsHeader({
  totalCount,
  countExact,
  pageCount,
  hasActiveFilters,
  locationFilter,
  locationScope,
  isLoading,
  itemMutationsAvailable,
  onRefresh,
  onCreateItem,
}) {
  const count = countExact ? totalCount : pageCount;
  const unit = count === 1 ? 'item' : 'items';
  const description = countExact
    ? (hasActiveFilters ? `${count} matching ${unit}` : `${count} ${unit} in catalog`)
    : `${count} ${unit} on this page · More available`;
  return (
    <PageHeader
      title="Inventory Items"
      meta={locationFilter && (locationScope && validId(locationFilter)
        ? <LocationFilterLabel id={locationFilter} scope={locationScope} />
        : 'Filtered by storage location')}
      description={isLoading ? 'Loading items…' : description}
      actions={(
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={onRefresh} disabled={isLoading}>
            {isLoading ? (
              <LoadingSpinner className="mr-2 h-4 w-8" />
            ) : (
              <RefreshCw className="size-4 mr-2" />
            )}
            Refresh
          </Button>
          {itemMutationsAvailable && (
            <Button onClick={onCreateItem}>
              <Plus className="size-4 mr-2" />
              Add Item
            </Button>
          )}
        </div>
      )}
    />
  );
}

function RustV2InventoryNotice() {
  return (
    <p role="note" className="text-sm text-muted-foreground">
      <Link to="/inventory/catalog" className="font-medium text-primary underline underline-offset-2">
        Use catalog administration to add ordinary items or correct item details.
      </Link>
    </p>
  );
}

function StatusTabs({ tab, onTabChange }) {
  return (
    <Tabs value={tab} onValueChange={onTabChange}>
      <TabsList className="grid h-auto w-full grid-cols-2 gap-0.5 @[26rem]:grid-cols-4">
        {TAB_OPTIONS.map((option) => (
          <TabsTrigger key={option.value} value={option.value} className="h-8 px-1 text-sm">
            {option.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

function ItemsFilters({
  search,
  category,
  supplier,
  sortBy,
  categories,
  suppliers,
  sortOptions = SORT_OPTIONS,
  hasActiveFilters,
  showSort = true,
  showSupplier = true,
  onSearchChange,
  onCategoryChange,
  onSupplierChange,
  onSortChange,
  onClearFilters,
}) {
  return (
    <div className="grid grid-cols-2 items-center gap-2 @[32rem]:grid-cols-3 @[50rem]:grid-cols-[minmax(14rem,2fr)_repeat(3,minmax(9.5rem,1fr))_auto]">
      <div className="relative col-span-2 min-w-0 @[32rem]:col-span-3 @[50rem]:col-span-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          aria-label="Search by name, SKU, or description"
          placeholder="Search by name, SKU or description"
          value={search}
          onChange={onSearchChange}
          className="pl-9 text-sm"
        />
      </div>

      <Select value={category || 'all'} onValueChange={onCategoryChange}>
        <SelectTrigger aria-label="Category" className="w-full min-w-0 text-sm">
          <SelectValue placeholder="Category" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all" className="font-mono text-sm">
            All Categories
          </SelectItem>
          {categories.map((cat) => (
            <SelectItem key={cat.id} value={cat.id.toString()} className="font-mono text-sm">
              {cat.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {showSupplier && (
        <Select value={supplier || 'all'} onValueChange={onSupplierChange}>
          <SelectTrigger aria-label="Supplier" className="w-full min-w-0 text-sm">
            <SelectValue placeholder="Supplier" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" className="font-mono text-sm">
              All Suppliers
            </SelectItem>
            {suppliers.map((sup) => (
              <SelectItem key={sup.id} value={sup.id.toString()} className="font-mono text-sm">
                {sup.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {showSort && (
        <Select value={sortBy} onValueChange={onSortChange}>
          <SelectTrigger aria-label="Sort by" className="col-span-2 w-full min-w-0 text-sm @[32rem]:col-span-1">
            <SelectValue placeholder="Sort by" />
          </SelectTrigger>
          <SelectContent>
            {sortOptions.map((option) => (
              <SelectItem key={option.value} value={option.value} className="font-mono text-sm">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {hasActiveFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onClearFilters}
          className="justify-self-start text-sm text-muted-foreground hover:text-foreground"
        >
          <X className="size-4 mr-1" />
          Clear
        </Button>
      )}
    </div>
  );
}

function requisitionSelectionError(rows) {
  if (rows.length > MAX_LINES) return `Select up to ${MAX_LINES} items per requisition.`;
  const invalid = rows.find(item => !eligibleItem(item));
  if (invalid) return `${invalid.name} is not eligible. Select only non-controlled medications and supplies with recorded units.`;
  return null;
}

function ItemsBulkToolbar({
  items,
  selectedItems,
  hiddenItems,
  selectionError,
  onClearHidden,
  selectAll,
  pageSize,
  onSelectAll,
  onBulkReorder,
  onClearSelection,
  onPageSizeChange,
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {onBulkReorder && selectionError && <p className="w-full text-sm" role="alert">{selectionError}</p>}
      {onBulkReorder && hiddenItems.length > 0 && (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2">
          <div className="min-w-0 flex-1 text-sm" role="status">
            <p className="font-medium">{hiddenItems.length} selected outside this page</p>
            <ul className="max-h-24 overflow-y-auto break-words">
              {hiddenItems.map(item => <li key={item.id}>{item.name} ({item.sku || item.code})</li>)}
            </ul>
          </div>
          <Button variant="outline" size="sm" onClick={onClearHidden}>Remove hidden items</Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {onBulkReorder && items.length > 0 && (
          <div className="flex items-center gap-2">
            <Checkbox
              id="select-all"
              checked={selectAll}
              onCheckedChange={onSelectAll}
            />
            <label htmlFor="select-all" className="text-sm text-muted-foreground cursor-pointer">
              Select page
            </label>
          </div>
        )}

        {onBulkReorder && selectedItems.size > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="font-mono text-xs">
                {selectedItems.size} selected
                <ChevronDown className="size-4 ml-2" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem disabled={Boolean(selectionError)} onClick={onBulkReorder} className="font-mono text-xs">
                {hiddenItems.length
                  ? `Create ${isRustV2ApiMode() ? 'purchase ' : ''}requisition including ${hiddenItems.length} hidden ${hiddenItems.length === 1 ? 'item' : 'items'}`
                  : isRustV2ApiMode() ? 'Create purchase requisition' : 'Create Requisition'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={onClearSelection}
                className="font-mono text-xs text-muted-foreground"
              >
                Clear Selection
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Select value={pageSize.toString()} onValueChange={onPageSizeChange}>
          <SelectTrigger aria-label="Items per page" className="w-32 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZE_OPTIONS.map((size) => (
              <SelectItem key={size} value={size.toString()} className="font-mono text-xs">
                {size} / page
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function ItemsDisplay({
  items,
  itemColumns,
  selectedItems,
  hasActiveFilters,
  itemMutationsAvailable,
  onItemClick,
  onCreateItem,
}) {
  if (items.length > 0) {
    return (
      <VirtualizedTable
        stickyColumn={itemColumns.findIndex(column => column.key === 'item') + 1}
        rows={items}
        rowKey={(item) => item.id}
        rowHeight={64}
        columns={itemColumns}
        onRowClick={(item) => onItemClick(item.id)}
        rowClassName="items-center hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        getRowClassName={(item) => (selectedItems.has(item.id) ? 'bg-muted/30' : null)}
        headerClassName="bg-muted/50 border-b border-border"
      />
    );
  }

  return (
    <div className="bg-card/50 border border-border rounded-2xl p-12 text-center">
      <div className="size-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4">
        <Package className="size-8 text-muted-foreground" />
      </div>
      <h3 className="font-display text-xl text-foreground mb-2">
        No Items Found
      </h3>
      <p className="text-muted-foreground text-sm mb-4">
        {hasActiveFilters
          ? 'Try adjusting your filters'
          : 'Add your first inventory item to get started'}
      </p>
      {!hasActiveFilters && itemMutationsAvailable && (
        <Button onClick={onCreateItem} className="font-mono text-xs">
          <Plus className="size-4 mr-2" />
          Add Item
        </Button>
      )}
    </div>
  );
}

function ItemsPagination({
  canJumpToPage,
  countExact,
  hasNextPage,
  page,
  pageSize,
  totalPages,
  totalCount,
  onPageChange,
}) {
  return (
    <TablePagination
      currentPage={page}
      totalCount={totalCount}
      pageSize={pageSize}
      totalPages={totalPages}
      countExact={countExact}
      hasNextPage={hasNextPage}
      hasPrevPage={page > 1}
      canJumpToPage={canJumpToPage && countExact}
      onPageChange={onPageChange}
      itemLabel="items"
    />
  );
}

function CreateItemSheet({ isOpen, onClose, onSuccess }) {
  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent widthKey="inventoryItem" className="sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="font-display text-2xl">Add Inventory Item</SheetTitle>
          <SheetDescription>
            Create a new item in your inventory catalog.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <InventoryItemForm
            onSuccess={onSuccess}
            onCancel={onClose}
          />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function useInventoryItemsUrlState({
  onClearSelection,
  sortOptions = SORT_OPTIONS,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') || '';
  const [search, setSearch] = useState(urlSearch);

  const tab = searchParams.get('status') || 'all';
  const category = searchParams.get('category') || '';
  const supplier = searchParams.get('supplier') || '';
  const location = searchParams.get('location') || '';
  const sortOptionValues = useMemo(() => sortOptions.map((option) => option.value), [sortOptions]);
  const rawSortBy = searchParams.get('ordering') || '-updated_at';
  const sortBy = sortOptionValues.includes(rawSortBy) ? rawSortBy : '-updated_at';
  const page = parseInt(searchParams.get('page') || '1', 10);
  const pageSize = parseInt(searchParams.get('page_size') || String(DEFAULT_PAGE_SIZE), 10);
  const debouncedSearch = useDebounce(search, 300);

  useEffect(() => {
    setSearch((current) => (current === urlSearch ? current : urlSearch));
  }, [urlSearch]);

  const handleSearchChange = (event) => {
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
  };

  const handleTabChange = (value) => {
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
    onClearSelection();
  };

  const handleCategoryChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value && value !== 'all') {
        params.set('category', value);
      } else {
        params.delete('category');
      }
      params.set('page', '1');
      return params;
    });
  };

  const handleSupplierChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value && value !== 'all') {
        params.set('supplier', value);
      } else {
        params.delete('supplier');
      }
      params.set('page', '1');
      return params;
    });
  };

  const handleSortChange = (value) => {
    if (!sortOptionValues.includes(value)) {
      return;
    }
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('ordering', value);
      params.set('page', '1');
      return params;
    });
  };

  const handlePageSizeChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page_size', value);
      params.set('page', '1');
      return params;
    });
  };

  const handlePageChange = useCallback((newPage) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', newPage.toString());
      return params;
    });
  }, [setSearchParams]);

  const replacePage = useCallback((newPage) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', newPage.toString());
      return params;
    }, { replace: true });
  }, [setSearchParams]);

  const clearFilters = () => {
    setSearch('');
    setSearchParams({ ordering: sortBy });
    onClearSelection();
  };

  const openCreateAction = () => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('action', 'create');
      return params;
    });
  };

  const closeAction = () => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('action');
      return params;
    });
  };

  return {
    search,
    tab,
    category,
    supplier,
    location,
    sortBy,
    page,
    pageSize,
    debouncedSearch,
    queryParams: {
      page,
      page_size: pageSize,
      ordering: sortBy,
      ...(debouncedSearch && { search: debouncedSearch }),
      ...(tab !== 'all' && { status: tab }),
      ...(category && { category }),
      ...(supplier && { supplier }),
      ...(location && { location }),
    },
    hasActiveFilters: debouncedSearch
      || tab !== 'all'
      || category
      || supplier
      || location,
    isCreateAction: searchParams.get('action') === 'create',
    handleSearchChange,
    handleTabChange,
    handleCategoryChange,
    handleSupplierChange,
    handleSortChange,
    handlePageSizeChange,
    handlePageChange,
    replacePage,
    clearFilters,
    openCreateAction,
    closeAction,
  };
}

/**
 * ItemsPage - Inventory items catalog page
 */
export default function ItemsPage() {
  const { scope, canRead } = useStorageLocationAccess();
  return <ItemsWorkspace key={scope} scope={scope} canReadLocations={canRead} />;
}

function ItemsWorkspace({ scope, canReadLocations }) {
  const rememberSelection = useRequisitionSelection();
  const canPurchase = usePurchaseRequestAccess();
  const navigate = useNavigate();
  const location = useLocation();
  const rustV2Mode = isRustV2ApiMode();
  const itemMutationsAvailable = !rustV2Mode;

  // Selection state for bulk actions
  const [selectedItems, setSelectedItems] = useState(() => new Map());

  const handleClearSelection = useCallback(() => {
    setSelectedItems(new Map());
  }, []);

  const {
    search,
    tab,
    category,
    supplier,
    location: locationFilter,
    sortBy,
    page,
    pageSize,
    debouncedSearch,
    queryParams,
    hasActiveFilters,
    isCreateAction,
    handleSearchChange,
    handleTabChange,
    handleCategoryChange,
    handleSupplierChange,
    handleSortChange,
    handlePageSizeChange,
    handlePageChange,
    replacePage,
    clearFilters,
    openCreateAction,
    closeAction,
  } = useInventoryItemsUrlState({
    onClearSelection: handleClearSelection,
    sortOptions: rustV2Mode ? RUST_V2_SORT_OPTIONS : SORT_OPTIONS,
  });

  const isCreateOpen = itemMutationsAvailable && isCreateAction;

  const searchPending = search !== debouncedSearch;
  const {
    data: itemsData,
    isLoading: loadingItems,
    error,
    refetch,
  } = useInventoryItems(searchPending ? null : queryParams, { scope });
  const isLoading = loadingItems || searchPending;

  const { data: categoriesData } = useInventoryCategories();
  const { data: suppliersData } = useSuppliers();

  const items = useMemo(() => itemsData?.results || [], [itemsData]);
  const totalCount = itemsData?.count || 0;
  const countExact = itemsData?.count_exact ?? true;
  const resolvedPage = Number(itemsData?.page || page);
  const totalPages = itemsData?.total_pages
    || (countExact ? Math.ceil(totalCount / pageSize) : Math.max(1, resolvedPage));
  const hasNextPage = Boolean(itemsData?.next);

  useEffect(() => {
    if (itemsData?.cursor_missing && resolvedPage !== page) {
      replacePage(resolvedPage);
    }
  }, [itemsData?.cursor_missing, page, replacePage, resolvedPage]);

  const categories = categoriesData?.results || categoriesData || [];
  const suppliers = suppliersData?.results || suppliersData || [];
  // Defer the initial mount once. Keep the search field focused and usable
  // while subsequent requests are pending so typing can cancel stale fetches.
  const showItemsBody = useAfterInitialPaint({
    minimumDelayMs: 200,
    timeoutMs: 450,
  });

  // A search can hide previously selected items. Keep the selection explicit
  // and scope Select page to this page, even with a partially selected page.
  const pageById = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const selectedRows = [...selectedItems.values()].map(item => pageById.get(item.id) ?? item);
  const hiddenItems = selectedRows.filter(item => !pageById.has(item.id));
  const selectedHere = selectedItems.size - hiddenItems.length;
  const selectAll = selectedHere > 0 && (selectedHere === items.length || 'indeterminate');
  const selectionError = rustV2Mode && requisitionSelectionError(selectedRows);

  const toggleItemSelection = useCallback((item) => {
    setSelectedItems((previous) => {
      const next = new Map(previous);
      if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, item);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback((checked) => {
    setSelectedItems((previous) => {
      const next = new Map(previous);
      for (const item of items) {
        if (checked) next.set(item.id, item);
        else next.delete(item.id);
      }
      return next;
    });
  }, [items]);

  const clearHidden = () => {
    setSelectedItems(new Map(items.filter(item => selectedItems.has(item.id)).map(item => [item.id, item])));
  };

  const createRequisition = useCallback((rows) => {
    if (!rows.length || (rustV2Mode && requisitionSelectionError(rows))) return;
    const ids = rows.map(item => item.id);
    if (rustV2Mode) {
      const path = purchaseRequestPath(ids);
      if (!canPurchase || !path) return;
      rememberSelection(rows);
      navigate(path);
      return;
    }
    navigate(`/inventory/requisitions?action=create&items=${ids.join(',')}`);
  }, [canPurchase, navigate, rememberSelection, rustV2Mode]);

  const handleBulkReorder = () => {
    createRequisition(selectedRows);
  };

  // Navigate to item
  const handleItemClick = useCallback((itemId) => {
    navigate(`/inventory/items/${itemId}`, {
      state: {
        returnTo: createReturnToLocation(location),
      },
    });
  }, [location, navigate]);

  const handleEditItem = useCallback((itemId) => {
    if (!itemMutationsAvailable) {
      return;
    }
    navigate(`/inventory/items/${itemId}?action=edit`);
  }, [itemMutationsAvailable, navigate]);

  const handleCreateItem = () => {
    if (!itemMutationsAvailable) {
      return;
    }
    openCreateAction();
  };

  const handleCreateOrder = useCallback(item => createRequisition([item]), [createRequisition]);

  const itemColumns = useMemo(() => {
    if (!showItemsBody) {
      return [];
    }

    return createItemColumns({
      selectAll,
      selectedItems,
      itemMutationsAvailable,
      onSelectAll: handleSelectAll,
      onToggleItemSelection: toggleItemSelection,
      onViewItem: handleItemClick,
      onEditItem: handleEditItem,
      onCreateOrder: itemMutationsAvailable || canPurchase ? handleCreateOrder : null,
    });
  }, [
    canPurchase,
    handleCreateOrder,
    handleSelectAll,
    handleItemClick,
    handleEditItem,
    itemMutationsAvailable,
    selectAll,
    selectedItems,
    showItemsBody,
    toggleItemSelection,
  ]);

  const handleCloseSheet = () => {
    closeAction();
  };

  const handleCreateSuccess = () => {
    handleCloseSheet();
    refetch();
  };

  // Loading state (only show skeleton on initial load, not on refetches)
  if (isLoading && !itemsData && !showItemsBody) {
    return <ItemsLoadingState />;
  }

  // Error state
  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Items"
        description={error.message}
        action={() => refetch()}
      />
    );
  }

  return (
    <PageShell>
      <div data-perf-ready={itemsData && !searchPending ? 'inventory-items' : undefined}>
        <ItemsHeader
          countExact={countExact}
          pageCount={items.length}
          hasActiveFilters={hasActiveFilters}
          locationFilter={locationFilter}
          locationScope={rustV2Mode && canReadLocations ? scope : null}
          totalCount={totalCount}
          isLoading={isLoading}
          itemMutationsAvailable={itemMutationsAvailable}
          onRefresh={refetch}
          onCreateItem={handleCreateItem}
        />
      </div>

      {showItemsBody ? (
        <div className="@container min-w-0 space-y-3 p-4 lg:p-6">
          <StatusTabs tab={tab} onTabChange={handleTabChange} />

          <ItemsFilters
            search={search}
            category={category}
            supplier={supplier}
            sortBy={sortBy}
            categories={categories}
            suppliers={suppliers}
            sortOptions={rustV2Mode ? RUST_V2_SORT_OPTIONS : SORT_OPTIONS}
            hasActiveFilters={hasActiveFilters}
            onSearchChange={handleSearchChange}
            onCategoryChange={handleCategoryChange}
            onSupplierChange={handleSupplierChange}
            onSortChange={handleSortChange}
            onClearFilters={clearFilters}
          />

          {isLoading ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoadingSpinner />
              Loading items…
            </div>
          ) : (
            <>
              <ItemsBulkToolbar
                hiddenItems={hiddenItems}
                selectionError={selectionError}
                onClearHidden={clearHidden}
                items={items}
                selectedItems={selectedItems}
                selectAll={selectAll}
                pageSize={pageSize}
                onSelectAll={handleSelectAll}
                onBulkReorder={itemMutationsAvailable || canPurchase ? handleBulkReorder : null}
                onClearSelection={handleClearSelection}
                onPageSizeChange={handlePageSizeChange}
              />

              <ItemsDisplay
                items={items}
                itemColumns={itemColumns}
                selectedItems={selectedItems}
                hasActiveFilters={hasActiveFilters}
                itemMutationsAvailable={itemMutationsAvailable}
                onItemClick={handleItemClick}
                onCreateItem={handleCreateItem}
              />

              <ItemsPagination
                canJumpToPage={!rustV2Mode}
                countExact={countExact}
                hasNextPage={hasNextPage}
                page={resolvedPage}
                pageSize={pageSize}
                totalPages={totalPages}
                totalCount={totalCount}
                onPageChange={handlePageChange}
              />
            </>
          )}

          {!itemMutationsAvailable && <RustV2InventoryNotice />}

          <CreateItemSheet
            isOpen={isCreateOpen}
            onClose={handleCloseSheet}
            onSuccess={handleCreateSuccess}
          />
        </div>
      ) : (
        <ItemsBodyPlaceholder />
      )}
    </PageShell>
  );
}
