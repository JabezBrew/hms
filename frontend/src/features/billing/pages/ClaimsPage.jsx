import FileSpreadsheet from 'lucide-react/dist/esm/icons/file-spreadsheet.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Filter from 'lucide-react/dist/esm/icons/funnel.js';
import { useEffect } from 'react';
import { cn } from '@/lib/utils';
import { SlideOver } from '@/components/ui/SlideOver';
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
import { useClaim, useClaims } from '@/features/billing/hooks';
import { NhisClaimReceivables } from '@/features/billing/components/NhisClaimReceivables';
import { useNhisClaimReview } from '@/features/billing/hooks/useNhisClaimReview';
import { formatBillingListCount } from '../billingListCount';
import { BillingPagination } from '@/features/billing/components/BillingPagination';
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useBillingListParams } from '../hooks/useBillingListParams';

const GHS_CURRENCY_FORMATTER = new Intl.NumberFormat('en-GH', {
  style: 'currency',
  currency: 'GHS',
  minimumFractionDigits: 2,
});

const LEGACY_STATUS_OPTIONS = [
  { value: 'all', label: 'All Status' },
  { value: 'draft', label: 'Draft' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'pending', label: 'Pending Review' },
  { value: 'approved', label: 'Approved' },
  { value: 'partially_approved', label: 'Partially Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'paid', label: 'Paid' },
];

const RUST_V2_STATUS_OPTIONS = [
  { value: 'all', label: 'All Status' },
  { value: 'draft', label: 'Draft' },
  { value: 'ready', label: 'Ready' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'remitted', label: 'Remitted' },
  { value: 'rejected', label: 'Rejected' },
];

const CLAIM_STATUS_BADGES = {
  submitted: 'badge-chronicle-sky',
  ready: 'badge-chronicle-sky',
  pending: 'badge-chronicle-amber',
  approved: 'badge-chronicle-emerald',
  partially_approved: 'badge-chronicle-sky',
  rejected: 'badge-chronicle-rose',
  paid: 'badge-chronicle-emerald',
  remitted: 'badge-chronicle-emerald',
};

function ClaimStatus({ status }) {
  return (
    <Badge variant="outline" className={cn('text-xs capitalize', CLAIM_STATUS_BADGES[status] || 'bg-muted text-muted-foreground')}>
      {(status || 'Unknown').replaceAll('_', ' ')}
    </Badge>
  );
}

export default function ClaimsPage() {
  const [searchParams, setSearchParams, { search }] = useBillingListParams('billing:claimsPrivateFilters');
  const rustV2Mode = isRustV2ApiMode();
  const statusOptions = rustV2Mode ? RUST_V2_STATUS_OPTIONS : LEGACY_STATUS_OPTIONS;
  const targetClaimId = searchParams.get('claim') || null;

  // Filters from URL
  const rawStatus = searchParams.get('status') || 'all';
  const status = statusOptions.some((option) => option.value === rawStatus) ? rawStatus : 'all';
  const page = parseInt(searchParams.get('page') || '1', 10);

  // Debounced search
  const debouncedSearch = useDebounce(search, 300);

  useEffect(() => {
    if (rawStatus === status) return;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('status');
      params.set('page', '1');
      return params;
    });
  }, [rawStatus, setSearchParams, status]);

  // Build query params using debounced search
  const queryParams = {
    page,
    page_size: 20,
    ...(debouncedSearch && { search: debouncedSearch }),
    ...(status !== 'all' && { status }),
  };

  const {
    data: claimsData,
    isLoading,
    error,
    refetch,
  } = useClaims(queryParams);
  const claims = claimsData?.results || [];
  const loadingClaims = isLoading || search !== debouncedSearch;
  function selectClaim(id) {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (id) params.set('claim', id);
      else params.delete('claim');
      return params;
    });
  }

  const claimColumns = [
    {
      key: 'claim_number',
      header: 'Claim / Patient',
      width: '158px',
      render: (claim) => (
        <div className="[overflow-wrap:anywhere]">
          <p className="font-mono text-sm font-medium text-primary">{claim.claim_number}</p>
          <p className="font-medium text-foreground">{claim.patient_name}</p>
        </div>
      ),
    },
    {
      key: 'invoice',
      header: 'Invoice / Insurer',
      width: '145px',
      render: (claim) => (
        <div className="[overflow-wrap:anywhere]">
          <p>{claim.invoice_number || 'No invoice linked'}</p>
          <p className="text-xs text-muted-foreground">{claim.insurance_provider || '—'}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '165px',
      render: (claim) => (
        <div className="space-y-1">
          <ClaimStatus status={claim.status} />
          {claim.submitted_at ? (
            <p className="text-xs text-muted-foreground">Submitted {formatDate(claim.submitted_at)}</p>
          ) : claim.created_at && (
            <p className="text-xs text-muted-foreground">Created {formatDate(claim.created_at)}</p>
          )}
        </div>
      ),
    },
    {
      key: 'amounts',
      header: 'Claimed',
      headerClassName: 'text-right',
      width: '130px',
      render: (claim) => (
        <div className="text-right [overflow-wrap:anywhere]">
          <p className="font-mono text-sm font-semibold text-foreground">
            {formatCurrency(claim.claimed_amount)}
          </p>
          {(rustV2Mode ? claim.approved_amount_minor : claim.approved_amount) != null && (
            <p className="font-mono text-xs text-muted-foreground">
              Approved: {formatCurrency(claim.approved_amount)}
            </p>
          )}
        </div>
      ),
    },
  ];

  // Update search input
  const handleSearchChange = (e) => {
    const value = e.target.value;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('claim');
      params.set('page', '1');
      return params;
    }, { filters: { search: value } });
  };

  const handleStatusChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('claim');
      if (value !== 'all') {
        params.set('status', value);
      } else {
        params.delete('status');
      }
      params.set('page', '1');
      return params;
    });
  };

  const handlePageChange = (newPage) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('claim');
      params.set('page', newPage.toString());
      return params;
    });
  };

  // Error state
  if (error) {
    return (
      <PageState
        variant="error"
        title="Error Loading Claims"
        description="Claims could not be loaded."
        action={() => refetch()}
      />
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Insurance Claims"
        description={loadingClaims ? 'Loading claims…' : formatBillingListCount(claimsData, 'claim')}
        actions={(
          <Button
            variant="outline"
            onClick={() => refetch()}
            className="text-xs"
          >
            <RefreshCw className="size-4 mr-2" />
            Refresh
          </Button>
        )}
      />

      <div className="px-4 pt-4 sm:px-6">
        {targetClaimId && (rustV2Mode
          ? <NhisSelectedClaim claimId={targetClaimId} onClose={() => selectClaim(null)} />
          : <LegacySelectedClaim claimId={targetClaimId} onClose={() => selectClaim(null)} />)}
        <div className="flex flex-wrap gap-3">
          <div className="relative min-w-0 flex-[1_1_16rem]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              aria-label="Search claims"
              placeholder="Claim number or patient"
              value={search}
              onChange={handleSearchChange}
              className="pl-9 font-mono text-sm"
            />
          </div>
          <Select value={status} onValueChange={handleStatusChange}>
            <SelectTrigger aria-label="Claim status" className="w-full sm:w-[180px] text-sm">
              <Filter className="size-4 mr-2 text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className="font-mono text-sm">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Claims List */}
      <div className="p-4 sm:px-6">
        {loadingClaims ? (
          <Skeleton className="h-32 w-full" />
        ) : claims.length > 0 ? (
          <VirtualizedTable
            stickyColumn={1}
            rows={claims}
            rowKey={(claim) => claim.id}
            rowHeight={68}
            columns={claimColumns}
            getRowClassName={(claim) => (
              claim.id === targetClaimId ? 'ring-2 ring-primary/50 bg-primary/5' : undefined
            )}
            onRowClick={(claim) => selectClaim(claim.id)}
            rowClassName="hover:bg-muted/30"
            headerClassName="bg-muted/50 border-b border-border"
          />
        ) : (
          <div className="bg-card/50 border border-border rounded-2xl p-12 text-center">
            <div className="size-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4">
              <FileSpreadsheet className="size-8 text-muted-foreground" />
            </div>
            <h3 className="font-display text-xl text-foreground mb-2">No Claims Found</h3>
            <p className="text-muted-foreground text-sm">
              {search || status !== 'all'
                ? 'Try adjusting your filters'
                : 'Claims are generated from invoices with insurance coverage'}
            </p>
          </div>
        )}

        {!loadingClaims && <BillingPagination
          canJumpToPage={!rustV2Mode}
          data={claimsData}
          itemLabel="claims"
          onPageChange={handlePageChange}
          page={page}
          pageSize={20}
        />}
      </div>
    </PageShell>
  );
}

function LegacySelectedClaim({ claimId, onClose }) {
  const query = useClaim(claimId);
  return <TargetClaimPanel onClose={onClose} claim={query.error ? null : query.data} isLoading={query.isLoading} targetClaimId={claimId} />;
}

function NhisSelectedClaim({ claimId, onClose }) {
  const { claim, canRead, isLoading, refetch } = useNhisClaimReview(claimId);
  return (
    <SlideOver open title="Claim details" onClose={onClose} customLayout>
      <TargetClaimPanel onClose={onClose} claim={claim} isLoading={isLoading} targetClaimId={claimId} onRefresh={canRead ? () => refetch() : undefined}>
        {claim && (
          <>
            {claim.nhis_service_code && <p className="text-sm">NHIS service code <span className="font-mono">{claim.nhis_service_code}</span></p>}
            <NhisClaimReceivables claim={claim} />
          </>
        )}
      </TargetClaimPanel>
    </SlideOver>
  );
}

function TargetClaimPanel({ claim, isLoading, targetClaimId, onRefresh, onClose, children }) {
  return (
    <section className="mb-4 space-y-3 overflow-y-auto px-4 py-3" data-omni-target="true" aria-label="Selected claim">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {claim ? (
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium text-foreground [overflow-wrap:anywhere]">{claim.claim_number || targetClaimId}</p>
              <ClaimStatus status={claim.status} />
              {!children && <span className="font-mono text-sm text-foreground">{formatCurrency(claim.claimed_amount)}</span>}
            </div>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{claim.patient_name || claim.patient_mrn || 'Patient claim'}</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground" role="status">
            {isLoading ? 'Loading selected claim…' : 'Claim unavailable.'}
          </p>
        )}
        <div className="flex gap-2">
          {onRefresh && <Button type="button" size="sm" variant="outline" aria-label="Refresh selected claim" disabled={isLoading} onClick={onRefresh}>Refresh</Button>}
          <Button type="button" size="sm" variant="ghost" aria-label="Close selected claim" onClick={onClose}>Close</Button>
        </div>
      </div>
      {children}
    </section>
  );
}

// Utility functions
function formatCurrency(amount) {
  return GHS_CURRENCY_FORMATTER.format(amount || 0);
}

function formatDate(dateString) {
  if (!dateString) return '';
  return new Date(dateString).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
