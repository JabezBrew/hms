/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { billingKeys } from '@/hooks/useBillingQueries';
import { BillingCatalogCategoryDirectory } from '../components/BillingCatalogCategoryDirectory';
import { BillingCatalogChangeRecovery } from '../components/BillingCatalogChangeRecovery';
import { BillingCatalogMetadataDialog } from '../components/BillingCatalogMetadataDialog';
import { billingCatalogMetadataKeys } from '../hooks/useBillingCatalogMetadata';
import { useBillingConfigurationAccess } from '../hooks/useInsuranceLifecycleAccess';
import { toast } from 'sonner';

import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAuth } from '@/lib/auth';
import { userHasCapability } from '@/shared/lib/access';
import { ServicePriceVersionDialog } from '@/features/billing/components/ServicePriceVersionDialog';
import { useDebounce } from '@/hooks/use-debounce';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { useRouteTableState } from '@/shared/hooks/useRouteTableState';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { ServiceCatalogTable, ServiceCategoryTable } from '@/features/billing/components/ServiceCatalogTables';
import { TablePagination } from '@/components/ui/table-pagination';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import {
  useServiceCategories,
  useCreateServiceCategory,
  useUpdateServiceCategory,
  useServices,
  useCreateService,
  useUpdateService,
} from '@/features/billing/hooks';

const SERVICE_CATALOG_TABS = ['services', 'categories'];
const SERVICE_TARGET_PARAMS = ['service'];

function normalizeResults(data) {
  if (!data) return { results: [], count: 0 };
  if (Array.isArray(data)) return { results: data, count: data.length };
  return { results: data.results || [], count: data.count || (data.results ? data.results.length : 0) };
}

function ServiceCatalogHeader({
  catalogMutationsAvailable,
  canCreateCategory,
  onNewCategory,
  onNewService,
  onRefresh,
  tab,
}) {
  return (
    <PageHeader
      title="Service Catalog"
      description="Manage billable services, categories, and base pricing"
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="font-mono text-xs"
            onClick={onRefresh}
          >
            <RefreshCw className="size-4 mr-2" />
            Refresh
          </Button>
          {canCreateCategory && tab === 'categories' ? (
            <Button
              size="sm"
              className="font-mono text-xs"
              onClick={onNewCategory}
            >
              <Plus className="size-4 mr-2" />
              New Category
            </Button>
          ) : null}
          {catalogMutationsAvailable && tab !== 'categories' ? (
            <Button
              size="sm"
              className="font-mono text-xs"
              onClick={onNewService}
            >
              <Plus className="size-4 mr-2" />
              New Service
            </Button>
          ) : null}
        </div>
      )}
    />
  );
}

function ServicesTab({
  loading,
  activeFilter,
  onEditService,
  onReviewPrice,
  serviceData,
  serviceSearch,
  services,
  targetServiceId,
  setServicePage,
  setActiveFilter,
  setServiceSearch,
}) {
  const servicePage = Number(serviceData?.page || 1);
  const serviceCount = Number(serviceData?.count || services.length);
  const servicePageSize = Number(serviceData?.page_size || 25);
  const serviceCountExact = serviceData?.count_exact !== false && serviceData?.total_is_lower_bound !== true;

  return (
    <TabsContent value="services" className="mt-4 space-y-3">
      <div className="flex flex-col @md:flex-row gap-2">
        <div className="relative min-w-0 flex-1 max-w-xl">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            value={serviceSearch}
            onChange={(event) => setServiceSearch(event.target.value)}
            aria-label="Search services"
            placeholder="Service name, code or category"
            className="pl-9 text-sm"
          />
        </div>
        <Select value={activeFilter} onValueChange={setActiveFilter}>
          <SelectTrigger aria-label="Service status" className="w-full @md:w-44 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active" className="font-mono text-sm">Active Only</SelectItem>
            <SelectItem value="all" className="font-mono text-sm">All</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading || !services.length ? (
        <p role="status" className="py-6 text-sm text-muted-foreground">
          {loading ? 'Loading services…' : 'No services match these filters.'}
        </p>
      ) : (
        <ServiceCatalogTable rows={services} targetServiceId={targetServiceId} onEdit={onEditService} onReviewPrice={onReviewPrice} />
      )}

      {!loading && (services.length > 0 || servicePage > 1) && (
        <TablePagination
          currentPage={servicePage}
          totalCount={serviceCount}
          pageSize={servicePageSize}
          countExact={serviceCountExact}
          totalPages={serviceData?.total_pages}
          hasNextPage={Boolean(serviceData?.next)}
          hasPrevPage={servicePage > 1}
          canJumpToPage={false}
          onPageChange={setServicePage}
          itemLabel="services"
        />
      )}
    </TabsContent>
  );
}

function CategoriesTab({
  loading,
  categories,
  onEditCategory,
  categorySearch,
  setCategorySearch,
}) {
  return (
    <TabsContent value="categories" className="mt-4 space-y-3">
      <div className="relative min-w-0 flex-1 max-w-xl">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          value={categorySearch}
          onChange={(event) => setCategorySearch(event.target.value)}
          aria-label="Search categories"
          placeholder="Search categories"
          className="pl-9 text-sm"
        />
      </div>

      {loading || !categories.length ? (
        <p role="status" className="py-6 text-sm text-muted-foreground">
          {loading ? 'Loading categories…' : 'No categories found.'}
        </p>
      ) : (
        <ServiceCategoryTable rows={categories} onEdit={onEditCategory} />
      )}
    </TabsContent>
  );
}

function CategoryDialog({
  categoryDialog,
  categoryForm,
  createCategoryMutation,
  onCategoryDialogChange,
  onCategoryFormChange,
  onSaveCategory,
  updateCategoryMutation,
}) {
  return (
    <Dialog open={categoryDialog.open} onOpenChange={onCategoryDialogChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-display">
            {categoryDialog.mode === 'create' ? 'New Category' : 'Edit Category'}
          </DialogTitle>
          <DialogDescription>
            Categories help keep services organized (consultation, lab, imaging, pharmacy).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="font-mono text-xs uppercase tracking-wider">Name</Label>
            <Input
              value={categoryForm.name}
              onChange={(event) => onCategoryFormChange((prev) => ({ ...prev, name: event.target.value }))}
              className="font-mono"
            />
          </div>
          <div className="space-y-2">
            <Label className="font-mono text-xs uppercase tracking-wider">Description</Label>
            <Input
              value={categoryForm.description}
              onChange={(event) => onCategoryFormChange((prev) => ({ ...prev, description: event.target.value }))}
              className="font-mono"
            />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 p-3">
            <div>
              <p className="font-mono text-xs text-muted-foreground uppercase tracking-wider">Status</p>
              <p className="text-sm text-foreground">{categoryForm.is_active ? 'Active' : 'Inactive'}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              className="font-mono text-xs"
              onClick={() => onCategoryFormChange((prev) => ({ ...prev, is_active: !prev.is_active }))}
            >
              Toggle
            </Button>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            className="font-mono text-xs"
            onClick={() => onCategoryDialogChange(false)}
          >
            Cancel
          </Button>
          <Button
            className="font-mono text-xs"
            disabled={createCategoryMutation.isPending || updateCategoryMutation.isPending}
            onClick={onSaveCategory}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ServiceDialog({
  categories,
  createServiceMutation,
  onSaveService,
  onServiceDialogChange,
  onServiceFormChange,
  serviceDialog,
  serviceForm,
  updateServiceMutation,
}) {
  return (
    <Dialog open={serviceDialog.open} onOpenChange={onServiceDialogChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-display">
            {serviceDialog.mode === 'create' ? 'New Service' : 'Edit Service'}
          </DialogTitle>
          <DialogDescription>
            Services are billable items used on invoices. Keep `code` stable for NHIS mapping.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label className="font-mono text-xs uppercase tracking-wider">Code</Label>
              <Input
                value={serviceForm.code}
                onChange={(event) => onServiceFormChange((prev) => ({ ...prev, code: event.target.value }))}
                className="font-mono"
                placeholder="e.g. LAB-FBC"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-mono text-xs uppercase tracking-wider">Category</Label>
              <Select
                value={serviceForm.category}
                onValueChange={(value) => onServiceFormChange((prev) => ({ ...prev, category: value }))}
              >
                <SelectTrigger className="font-mono text-sm">
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  {categories.reduce((activeCategories, category) => {
                    if (category.is_active) {
                      activeCategories.push(
                        <SelectItem key={category.id} value={category.id} className="font-mono text-sm">
                          {category.name}
                        </SelectItem>
                      );
                    }
                    return activeCategories;
                  }, [])}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label className="font-mono text-xs uppercase tracking-wider">Name</Label>
            <Input
              value={serviceForm.name}
              onChange={(event) => onServiceFormChange((prev) => ({ ...prev, name: event.target.value }))}
              className="font-mono"
            />
          </div>
          <div className="space-y-2">
            <Label className="font-mono text-xs uppercase tracking-wider">Description</Label>
            <Input
              value={serviceForm.description}
              onChange={(event) => onServiceFormChange((prev) => ({ ...prev, description: event.target.value }))}
              className="font-mono"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label className="font-mono text-xs uppercase tracking-wider">Base Price (GHS)</Label>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={serviceForm.base_price}
                onChange={(event) => onServiceFormChange((prev) => ({ ...prev, base_price: event.target.value }))}
                className="font-mono"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-mono text-xs uppercase tracking-wider">Tax Rate (%)</Label>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={serviceForm.tax_rate}
                onChange={(event) => onServiceFormChange((prev) => ({ ...prev, tax_rate: event.target.value }))}
                className="font-mono"
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-border bg-muted/20 p-3">
            <div>
              <p className="font-mono text-xs text-muted-foreground uppercase tracking-wider">Status</p>
              <p className="text-sm text-foreground">{serviceForm.is_active ? 'Active' : 'Inactive'}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              className="font-mono text-xs"
              onClick={() => onServiceFormChange((prev) => ({ ...prev, is_active: !prev.is_active }))}
            >
              Toggle
            </Button>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            className="font-mono text-xs"
            onClick={() => onServiceDialogChange(false)}
          >
            Cancel
          </Button>
          <Button
            className="font-mono text-xs"
            disabled={createServiceMutation.isPending || updateServiceMutation.isPending}
            onClick={onSaveService}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ServiceCatalogPage() {
  const { user } = useAuth();
  const priceScope = useAuthScope(user);
  const [selectedPriceService, setSelectedPriceService] = useState(null);
  const canReviewPrice = isRustV2ApiMode() && userHasCapability(user, 'billing.manage');
  const [tab, setUrlTab, searchParams] = useUrlEnumParam({
    param: 'tab',
    values: SERVICE_CATALOG_TABS,
    defaultValue: 'services',
    resetParams: SERVICE_TARGET_PARAMS,
  });
  const targetServiceId = tab === 'services' ? searchParams.get('service') : null;
  const [catalogState, setCatalogState, tableNavigation] = useRouteTableState('billingServiceCatalog', {
    categorySearch: '',
    serviceSearch: '',
    activeFilter: 'active',
    categoryPage: 1,
    servicePage: 1,
  });
  const {
    categorySearch,
    serviceSearch,
    activeFilter: savedFilter,
    categoryPage,
    servicePage,
  } = catalogState;
  const activeFilter = targetServiceId ? 'all' : savedFilter;
  const catalogMutationsAvailable = !isRustV2ApiMode();
  const access = useBillingConfigurationAccess();
  const queryClient = useQueryClient();
  const [metadataTarget, setMetadataTarget] = useState(null);
  const returnFocus = useRef(null);
  const activeMetadata = metadataTarget?.scope === access.scope && access.canWrite ? metadataTarget : null;

  function openMetadata(mode, id, trigger) {
    returnFocus.current = trigger;
    setMetadataTarget({ mode, id, scope: access.scope });
  }

  function refreshMetadata() {
    void queryClient.invalidateQueries({ queryKey: billingCatalogMetadataKeys.lists() });
    void queryClient.invalidateQueries({ queryKey: billingKeys.services() });
  }

  // Categories query
  const debouncedCategorySearch = useDebounce(categorySearch, 250);
  const categoriesQuery = useServiceCategories({
    page: categoryPage,
    page_size: 25,
    ...(debouncedCategorySearch ? { search: debouncedCategorySearch } : {}),
  }, { enabled: catalogMutationsAvailable });

  // Services query
  const debouncedServiceSearch = useDebounce(serviceSearch, 250);
  const serviceQueryParams = useMemo(() => {
    if (targetServiceId) {
      return { page: 1, page_size: 1, service_id: targetServiceId };
    }
    return {
      page: servicePage,
      page_size: 25,
      ...(debouncedServiceSearch ? { search: debouncedServiceSearch } : {}),
      ...(activeFilter === 'active' ? { is_active: true } : {}),
    };
  }, [activeFilter, debouncedServiceSearch, servicePage, targetServiceId]);
  const servicesQuery = useServices(serviceQueryParams);

  const createCategoryMutation = useCreateServiceCategory();
  const updateCategoryMutation = useUpdateServiceCategory();
  const createServiceMutation = useCreateService();
  const updateServiceMutation = useUpdateService();

  const categories = normalizeResults(categoriesQuery.data).results;
  const services = normalizeResults(servicesQuery.data).results;

  // Dialog state
  const [categoryDialog, setCategoryDialog] = useState({ open: false, mode: 'create', row: null });
  const [serviceDialog, setServiceDialog] = useState({ open: false, mode: 'create', row: null });

  // Category form
  const [categoryForm, setCategoryForm] = useState({ name: '', description: '', is_active: true });
  // Service form
  const [serviceForm, setServiceForm] = useState({
    name: '',
    code: '',
    category: '',
    description: '',
    base_price: '',
    tax_rate: '0.00',
    is_active: true,
  });

  const error = (catalogMutationsAvailable ? categoriesQuery.error : null) || servicesQuery.error;

  const handleRefresh = async () => {
    if (!catalogMutationsAvailable) refreshMetadata();
    await Promise.allSettled(catalogMutationsAvailable
      ? [categoriesQuery.refetch(), servicesQuery.refetch()]
      : [servicesQuery.refetch()]);
    toast.success('Refreshed');
  };

  const setTab = (nextTab) => {
    setUrlTab(nextTab, tableNavigation({}));
  };

  const setCategorySearch = (nextSearch) => {
    setCatalogState({ categorySearch: nextSearch, categoryPage: 1 });
  };

  const updateServiceFilters = (patch) => {
    const next = { ...patch, servicePage: 1 };
    if (targetServiceId) setUrlTab('services', tableNavigation(next));
    else setCatalogState(next);
  };

  const setServiceSearch = (serviceSearch) => updateServiceFilters({ serviceSearch });
  const setActiveFilter = (activeFilter) => updateServiceFilters({ activeFilter });

  const setServicePage = (nextPage) => {
    setCatalogState({ servicePage: nextPage });
  };

  const openNewCategoryDialog = () => {
    setCategoryForm({ name: '', description: '', is_active: true });
    setCategoryDialog({ open: true, mode: 'create', row: null });
  };

  const openEditCategoryDialog = (row) => {
    setCategoryForm({
      name: row.name || '',
      description: row.description || '',
      is_active: !!row.is_active,
    });
    setCategoryDialog({ open: true, mode: 'edit', row });
  };

  const openNewServiceDialog = () => {
    setServiceForm({
      name: '',
      code: '',
      category: '',
      description: '',
      base_price: '',
      tax_rate: '0.00',
      is_active: true,
    });
    setServiceDialog({ open: true, mode: 'create', row: null });
  };

  const openEditServiceDialog = (row) => {
    setServiceForm({
      name: row.name || '',
      code: row.code || '',
      category: row.category || '',
      description: row.description || '',
      base_price: row.base_price?.toString?.() || String(row.base_price ?? ''),
      tax_rate: row.tax_rate?.toString?.() || String(row.tax_rate ?? '0.00'),
      is_active: !!row.is_active,
    });
    setServiceDialog({ open: true, mode: 'edit', row });
  };

  const handleCategoryDialogOpenChange = (open) => {
    setCategoryDialog((prev) => ({ ...prev, open }));
  };

  const handleServiceDialogOpenChange = (open) => {
    setServiceDialog((prev) => ({ ...prev, open }));
  };

  const handleSaveCategory = async () => {
    if (!categoryForm.name.trim()) {
      toast.error('Category name is required');
      return;
    }
    try {
      if (categoryDialog.mode === 'create') {
        await createCategoryMutation.mutateAsync({
          name: categoryForm.name.trim(),
          description: categoryForm.description.trim() || null,
          is_active: categoryForm.is_active,
        });
        toast.success('Category created');
      } else {
        await updateCategoryMutation.mutateAsync({
          id: categoryDialog.row.id,
          data: {
            name: categoryForm.name.trim(),
            description: categoryForm.description.trim() || null,
            is_active: categoryForm.is_active,
          },
        });
        toast.success('Category updated');
      }
      setCategoryDialog({ open: false, mode: 'create', row: null });
    } catch (err) {
      toast.error(err.message || 'Failed to save category');
    }
  };

  const handleSaveService = async () => {
    if (!serviceForm.code.trim()) {
      toast.error('Service code is required');
      return;
    }
    if (!serviceForm.name.trim()) {
      toast.error('Service name is required');
      return;
    }
    if (!serviceForm.category) {
      toast.error('Category is required');
      return;
    }
    const base = Number(serviceForm.base_price);
    if (!Number.isFinite(base) || base < 0) {
      toast.error('Base price must be a valid number');
      return;
    }
    const tax = Number(serviceForm.tax_rate);
    if (!Number.isFinite(tax) || tax < 0) {
      toast.error('Tax rate must be a valid number');
      return;
    }
    try {
      const payload = {
        code: serviceForm.code.trim(),
        name: serviceForm.name.trim(),
        category: serviceForm.category,
        description: serviceForm.description.trim() || null,
        base_price: base.toFixed(2),
        tax_rate: tax.toFixed(2),
        is_active: serviceForm.is_active,
      };
      if (serviceDialog.mode === 'create') {
        await createServiceMutation.mutateAsync(payload);
        toast.success('Service created');
      } else {
        await updateServiceMutation.mutateAsync({ id: serviceDialog.row.id, data: payload });
        toast.success('Service updated');
      }
      setServiceDialog({ open: false, mode: 'create', row: null });
    } catch (err) {
      toast.error(err.message || 'Failed to save service');
    }
  };

  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Catalog"
        description={error.message}
        action={() => handleRefresh()}
      />
    );
  }

  return (
    <PageShell>
      <ServiceCatalogHeader
        catalogMutationsAvailable={catalogMutationsAvailable}
        canCreateCategory={catalogMutationsAvailable || access.canWrite}
        onNewCategory={catalogMutationsAvailable ? openNewCategoryDialog
          : (event) => openMetadata('new-category', null, event.currentTarget)}
        onNewService={openNewServiceDialog}
        onRefresh={handleRefresh}
        tab={tab}
      />

      <div className="@container p-3 sm:p-5 space-y-4">
        {!catalogMutationsAvailable && <BillingCatalogChangeRecovery key={access.scope} access={access} onSaved={refreshMetadata} />}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="services" className="font-mono text-xs">Services</TabsTrigger>
            <TabsTrigger value="categories" className="font-mono text-xs">Categories</TabsTrigger>
          </TabsList>

          <ServicesTab
            loading={servicesQuery.isLoading}
            activeFilter={activeFilter}
            onEditService={catalogMutationsAvailable ? openEditServiceDialog
              : access.canWrite ? (service, trigger) => openMetadata('service', service.id, trigger) : undefined}
            onReviewPrice={canReviewPrice ? (service) => setSelectedPriceService({ id: service.id, scope: priceScope }) : undefined}
            serviceData={servicesQuery.data}
            serviceSearch={serviceSearch}
            services={services}
            targetServiceId={targetServiceId}
            setServicePage={setServicePage}
            setActiveFilter={setActiveFilter}
            setServiceSearch={setServiceSearch}
          />

          {catalogMutationsAvailable ? (
            <CategoriesTab loading={categoriesQuery.isLoading} categories={categories} onEditCategory={openEditCategoryDialog}
              categorySearch={categorySearch} setCategorySearch={setCategorySearch} />
          ) : (
            <TabsContent value="categories" className="mt-4">
              <BillingCatalogCategoryDirectory key={access.scope} access={access}
                onEdit={access.canWrite ? (category, trigger) => openMetadata('category', category.id, trigger) : undefined} />
            </TabsContent>
          )}
        </Tabs>
      </div>

      {canReviewPrice && selectedPriceService?.scope === priceScope ? (
        <ServicePriceVersionDialog
          key={selectedPriceService.id}
          serviceId={selectedPriceService.id}
          scope={priceScope}
          onClose={() => setSelectedPriceService(null)}
        />
      ) : null}
      {activeMetadata ? (
        <BillingCatalogMetadataDialog key={`${access.scope}:${activeMetadata.id ?? activeMetadata.mode}`}
          access={access} target={activeMetadata} onClose={() => setMetadataTarget(null)}
          returnFocus={() => returnFocus.current?.focus()} onSaved={refreshMetadata} />
      ) : null}
      <CategoryDialog
        categoryDialog={categoryDialog}
        categoryForm={categoryForm}
        createCategoryMutation={createCategoryMutation}
        onCategoryDialogChange={handleCategoryDialogOpenChange}
        onCategoryFormChange={setCategoryForm}
        onSaveCategory={handleSaveCategory}
        updateCategoryMutation={updateCategoryMutation}
      />

      <ServiceDialog
        categories={categories}
        createServiceMutation={createServiceMutation}
        onSaveService={handleSaveService}
        onServiceDialogChange={handleServiceDialogOpenChange}
        onServiceFormChange={setServiceForm}
        serviceDialog={serviceDialog}
        serviceForm={serviceForm}
        updateServiceMutation={updateServiceMutation}
      />
    </PageShell>
  );
}
