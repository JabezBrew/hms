/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import Filter from 'lucide-react/dist/esm/icons/funnel.js';
import { useLayoutEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  usePatientInsurances,
  useDeletePatientInsurance,
} from '@/features/billing/hooks';
import { formatBillingListCount } from '../billingListCount';
import { BillingPagination } from '@/features/billing/components/BillingPagination';
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { focusWorkspaceTarget } from '@/features/patients/components/workspaceDialogFocus';
import { InsuranceLifecycleCatalog } from '../components/InsuranceLifecycleCatalog';
import { InsuranceLifecycleDialog } from '../components/InsuranceLifecycleDialog';
import { InsuranceLifecycleRecovery } from '../components/InsuranceLifecycleRecovery';
import { useInsuranceLifecycleAccess } from '../hooks/useInsuranceLifecycleAccess';
import { insuranceId } from '../api/insuranceLifecycle';
import { useBillingListParams } from '../hooks/useBillingListParams';
import format from 'date-fns/format';
import parseISO from 'date-fns/parseISO';
import { toast } from 'sonner';

import PatientInsuranceFormSlideOver from '@/components/billing/PatientInsuranceFormSlideOver';

const STATUS_OPTIONS = [
  { value: 'all', label: 'All Status' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

function createInsuranceColumns({
  insuranceMutationsAvailable,
  onReviewPolicy,
  onDelete,
  onEdit,
}) {
  return [
    {
      key: 'patient',
      header: 'Patient',
      width: '180px',
      render: (insurance) => (
        <div className="min-w-0">
          <p className="[overflow-wrap:anywhere] font-medium text-foreground">{insurance.patient_name || 'Unknown Patient'}</p>
          <p className="[overflow-wrap:anywhere] text-xs text-muted-foreground">Policy: {insurance.policy_number || '—'}</p>
        </div>
      ),
    },
    {
      key: 'coverage',
      header: 'Coverage',
      width: '240px',
      render: (insurance) => (
        <div className="min-w-0">
          <p className="truncate text-sm text-foreground">{insurance.provider_name || insurance.plan_name || '—'}</p>
          <p className="truncate text-xs text-muted-foreground">{insurance.plan_name || 'No plan name'}</p>
        </div>
      ),
    },
    ...(insuranceMutationsAvailable ? [{
      key: 'member',
      header: 'Member ID',
      width: '160px',
      render: (insurance) => (
        <span className="font-mono text-sm text-muted-foreground">
          {insurance.member_id || insurance.subscriber_number || '—'}
        </span>
      ),
    }] : []),
    {
      key: 'validity',
      header: 'Validity',
      width: '220px',
      render: (insurance) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDate(insurance.valid_from)}
          {insurance.valid_until ? ` - ${formatDate(insurance.valid_until)}` : ' - No expiry'}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '120px',
      render: (insurance) => (
        <Badge
          variant="outline"
          className={insurance.is_active
            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 text-xs'
            : 'text-xs'
          }
        >
          {insurance.is_active ? 'Active' : 'Inactive'}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: '',
      width: '160px',
      render: (insurance) => (
        insuranceMutationsAvailable ? (
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs"
              onClick={(event) => {
                event.stopPropagation();
                onEdit(insurance);
              }}
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs text-destructive"
              onClick={(event) => {
                event.stopPropagation();
                onDelete(insurance);
              }}
            >
              Delete
            </Button>
          </div>
        ) : onReviewPolicy && insuranceId(insurance.id) ? (
          <Button type="button" variant="outline" size="sm" onClick={(event) => onReviewPolicy(insurance, event.currentTarget)}>Review reported policy</Button>
        ) : null
      ),
    },
  ];
}

function InsuranceHeader({ insuranceMutationsAvailable, onAddInsurance }) {
  return (
    <PageHeader
      title={(
        <span className="flex items-center gap-3">
          <Shield className="size-7 text-[oklch(0.70_0.15_230)]" />
          Patient Insurance
        </span>
      )}
      description="Manage patient insurance records and coverage"
      actions={insuranceMutationsAvailable ? (
        <Button onClick={onAddInsurance} className="font-mono text-xs">
          <Plus className="size-4 mr-2" />
          Add Insurance
        </Button>
      ) : null}
    />
  );
}

function InsurancePolicyNotice({ canWrite, onRecord }) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
      <div><h2 className="font-display text-lg">Reported patient policies</h2><p className="text-sm text-muted-foreground">Eligibility is unverified.</p>
        <p className="text-sm text-muted-foreground">Member and subscriber IDs are hidden in this list.{canWrite && ' Review a policy to see its identifiers.'}</p>
      </div>
      {canWrite && <Button type="button" onClick={(event) => onRecord(event.currentTarget)}>Record reported policy</Button>}
    </section>
  );
}

function InsuranceFilters({
  rustV2Mode,
  activeFilter,
  clearFilters,
  handleSearchChange,
  handleStatusChange,
  hasActiveFilters,
  search,
}) {
  return (
    <div className="flex flex-wrap gap-3">
      <div className="relative min-w-0 flex-[1_1_16rem]">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          aria-label="Search insurance policies"
          placeholder={rustV2Mode ? "Patient, provider or plan" : "Patient or policy number"}
          value={search}
          onChange={handleSearchChange}
          className="pl-10 font-mono text-sm"
        />
      </div>

      <Select value={activeFilter} onValueChange={handleStatusChange}>
        <SelectTrigger aria-label="Policy status" className="w-full sm:w-40">
          <SelectValue placeholder="Status" />
        </SelectTrigger>
        <SelectContent>
          {STATUS_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value} className="font-mono text-sm">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {hasActiveFilters && (
        <Button variant="ghost" onClick={clearFilters} className="font-mono text-xs">
          <Filter className="size-4 mr-2" />
          Clear Filters
        </Button>
      )}
    </div>
  );
}

function InsuranceEmptyState({
  hasActiveFilters,
  insuranceMutationsAvailable,
  onAddInsurance,
}) {
  return (
    <div className="text-center py-12">
      <Shield className="size-12 text-muted-foreground/50 mx-auto mb-4" />
      <h3 className="font-display text-lg text-foreground mb-2">No insurance records found</h3>
      <p className="text-muted-foreground text-sm mb-4">
        {hasActiveFilters
          ? 'Try adjusting your filters'
          : 'Get started by adding a patient insurance record'}
      </p>
      {!hasActiveFilters && insuranceMutationsAvailable && (
        <Button onClick={onAddInsurance} className="font-mono text-xs">
          <Plus className="size-4 mr-2" />
          Add Insurance
        </Button>
      )}
    </div>
  );
}

function InsuranceResults({
  columns,
  handlePageChange,
  hasActiveFilters,
  insurancesData,
  insuranceMutationsAvailable,
  insurances,
  onAddInsurance,
  page,
}) {
  return (
    <>
      <div className="flex items-center justify-between">
        <p className="font-mono text-xs text-muted-foreground">
          {formatBillingListCount(insurancesData, 'record')}
        </p>
      </div>

      {insurances.length === 0 ? (
        <InsuranceEmptyState
          hasActiveFilters={hasActiveFilters}
          insuranceMutationsAvailable={insuranceMutationsAvailable}
          onAddInsurance={onAddInsurance}
        />
      ) : (
        <VirtualizedTable
          stickyColumn={1}
          rows={insurances}
          rowKey={(insurance) => insurance.id}
          rowHeight={68}
          columns={columns}
          rowClassName="hover:bg-muted/30"
          headerClassName="bg-muted/50 border-b border-border"
        />
      )}

      <BillingPagination
        canJumpToPage
        data={insurancesData}
        itemLabel="insurance records"
        onPageChange={handlePageChange}
        page={page}
        pageSize={20}
      />
    </>
  );
}

function InsuranceMutations({
  deleteDialogOpen,
  deleteMutation,
  editingInsurance,
  handleConfirmDelete,
  insuranceMutationsAvailable,
  insuranceToDelete,
  setDeleteDialogOpen,
  setEditingInsurance,
  setShowFormSlideOver,
  showFormSlideOver,
}) {
  if (!insuranceMutationsAvailable) {
    return null;
  }

  return (
    <>
      <PatientInsuranceFormSlideOver
        open={showFormSlideOver}
        onClose={() => {
          setShowFormSlideOver(false);
          setEditingInsurance(null);
        }}
        insurance={editingInsurance}
      />

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Insurance Record</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this insurance record for{' '}
              <strong>{insuranceToDelete?.patient_name}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteMutation.isPending ? 'Deleting...' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function InsuranceManagementPage() {
  const [searchParams, setSearchParams, { search }] = useBillingListParams('billing:insurancePrivateFilters');
  const rustV2Mode = isRustV2ApiMode();
  const insuranceMutationsAvailable = !rustV2Mode;
  const lifecycleAccess = useInsuranceLifecycleAccess();
  const [lifecycleSelection, setLifecycleSelection] = useState(null);
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  useLayoutEffect(() => { setLifecycleSelection(null); }, [lifecycleAccess.scope, lifecycleAccess.canWrite]);

  const activeFilter = searchParams.get('is_active') || 'all';
  const page = parseInt(searchParams.get('page') || '1', 10);

  const [showFormSlideOver, setShowFormSlideOver] = useState(false);
  const [editingInsurance, setEditingInsurance] = useState(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [insuranceToDelete, setInsuranceToDelete] = useState(null);

  const debouncedSearch = useDebounce(search, 300);
  const deleteMutation = useDeletePatientInsurance();

  const queryParams = {
    page,
    page_size: 20,
    ...(debouncedSearch && { search: debouncedSearch }),
    ...(activeFilter !== 'all' && { is_active: activeFilter === 'active' }),
  };

  const {
    data: insurancesData,
    isLoading,
    error,
    refetch,
  } = usePatientInsurances(queryParams);

  const insurances = insurancesData?.results || [];
  const openRecord = (kind, row, opener) => {
    if (lifecycleAccess.canWrite) setLifecycleSelection({ kind, row, opener, scope: lifecycleAccess.scope });
  };
  const refreshInsurance = () => { setCatalogRefresh((value) => value + 1); void refetch(); };

  const handleSearchChange = (event) => {
    const value = event.target.value;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', '1');
      return params;
    }, { filters: { search: value } });
  };

  const handleStatusChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (value !== 'all') {
        params.set('is_active', value);
      } else {
        params.delete('is_active');
      }
      params.set('page', '1');
      return params;
    });
  };

  const clearFilters = () => {
    setSearchParams({}, { filters: { search: '' } });
  };

  const hasActiveFilters = Boolean(activeFilter !== 'all' || debouncedSearch);

  const handlePageChange = (newPage) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', newPage.toString());
      return params;
    });
  };

  const handleAddInsurance = () => {
    setEditingInsurance(null);
    setShowFormSlideOver(true);
  };

  const handleEditInsurance = (insurance) => {
    setEditingInsurance(insurance);
    setShowFormSlideOver(true);
  };

  const handleDeleteClick = (insurance) => {
    setInsuranceToDelete(insurance);
    setDeleteDialogOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!insuranceToDelete) return;

    try {
      await deleteMutation.mutateAsync(insuranceToDelete.id);
      toast.success('Patient insurance deleted successfully');
      setDeleteDialogOpen(false);
      setInsuranceToDelete(null);
    } catch (err) {
      toast.error(err.message || 'Failed to delete patient insurance');
    }
  };

  const insuranceColumns = createInsuranceColumns({
    insuranceMutationsAvailable,
    onReviewPolicy: lifecycleAccess.canWrite ? (row, opener) => openRecord('patient_policy', row, opener) : null,
    onDelete: handleDeleteClick,
    onEdit: handleEditInsurance,
  });

  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Insurance Records"
        description={error.message}
        action={() => refetch()}
      />
    );
  }

  return (
    <PageShell>
      <InsuranceHeader
        insuranceMutationsAvailable={insuranceMutationsAvailable}
        onAddInsurance={handleAddInsurance}
      />

      <div className="p-4 sm:p-6 space-y-6">
        {lifecycleAccess.canRead && <InsuranceLifecycleCatalog key={`catalog-${lifecycleAccess.scope}`} access={lifecycleAccess} onOpen={openRecord} refresh={catalogRefresh} />}
        {lifecycleAccess.canManage && <InsuranceLifecycleRecovery key={`recovery-${lifecycleAccess.scope}`} access={lifecycleAccess} onSaved={refreshInsurance} />}
        {rustV2Mode && <InsurancePolicyNotice canWrite={lifecycleAccess.canWrite} onRecord={(opener) => openRecord('patient_policy', null, opener)} />}

        <InsuranceFilters
          rustV2Mode={rustV2Mode}
          activeFilter={activeFilter}
          clearFilters={clearFilters}
          handleSearchChange={handleSearchChange}
          handleStatusChange={handleStatusChange}
          hasActiveFilters={hasActiveFilters}
          search={search}
        />

        {isLoading || search !== debouncedSearch ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <InsuranceResults
            columns={insuranceColumns}
            handlePageChange={handlePageChange}
            hasActiveFilters={hasActiveFilters}
            insurancesData={insurancesData}
            insuranceMutationsAvailable={insuranceMutationsAvailable}
            insurances={insurances}
            onAddInsurance={handleAddInsurance}
            page={page}
          />
        )}
      </div>

      {lifecycleAccess.canWrite && lifecycleSelection?.scope === lifecycleAccess.scope && <InsuranceLifecycleDialog
        key={`${lifecycleAccess.scope}/${lifecycleSelection.kind}/${lifecycleSelection.row?.id ?? 'new'}`}
        access={lifecycleAccess}
        selection={lifecycleSelection}
        onClose={() => setLifecycleSelection(null)}
        onSaved={refreshInsurance}
        returnFocus={() => focusWorkspaceTarget(lifecycleSelection.opener)}
      />}

      <InsuranceMutations
        deleteDialogOpen={deleteDialogOpen}
        deleteMutation={deleteMutation}
        editingInsurance={editingInsurance}
        handleConfirmDelete={handleConfirmDelete}
        insuranceMutationsAvailable={insuranceMutationsAvailable}
        insuranceToDelete={insuranceToDelete}
        setDeleteDialogOpen={setDeleteDialogOpen}
        setEditingInsurance={setEditingInsurance}
        setShowFormSlideOver={setShowFormSlideOver}
        showFormSlideOver={showFormSlideOver}
      />
    </PageShell>
  );
}

function formatDate(dateString) {
  if (!dateString) return '-';
  return format(parseISO(dateString), 'MMM d, yyyy');
}
