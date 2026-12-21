import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import Filter from 'lucide-react/dist/esm/icons/funnel.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { useEffect, useState } from 'react';
import { formatInvoiceAmount } from '../invoiceMoney';
import { cn } from '@/lib/utils';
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
import { DateRangePicker } from '@/components/ui/date-range-picker';
import { useLocation, useNavigate } from 'react-router-dom';
import { formatBillingListCount } from '../billingListCount';
import { BillingPagination } from '@/features/billing/components/BillingPagination';
import { useInvoices } from '@/features/billing/hooks';
import { useDebounce } from '@/hooks/use-debounce';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { useAuth } from '@/lib/auth';
import { userHasCapability } from '@/shared/lib/access';
import { useBillingListParams } from '../hooks/useBillingListParams';
import { createReturnToLocation } from '@/shared/lib/returnTo';
import format from 'date-fns/format';
import parseISO from 'date-fns/parseISO';

import { usePatientDemographics } from '@/features/patients/hooks/usePatientQueries';
import { InvoicePatientDetails } from '../components/InvoicePatientDetails';

const LEGACY_STATUS_OPTIONS = [
  { value: 'all', label: 'All Status' },
  { value: 'draft', label: 'Draft' },
  { value: 'pending', label: 'Pending' },
  { value: 'partially_paid', label: 'Partially Paid' },
  { value: 'paid', label: 'Paid' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'cancelled', label: 'Cancelled' },
];

const RUST_V2_STATUS_OPTIONS = [
  { value: 'all', label: 'All Status' },
  { value: 'issued', label: 'Issued' },
  { value: 'partially_paid', label: 'Partially Paid' },
  { value: 'paid', label: 'Paid' },
  { value: 'void', label: 'Void' },
];

const STATUS_STYLES = {
  issued: 'badge-chronicle-amber',
  draft: 'border-border bg-muted text-muted-foreground',
  pending: 'badge-chronicle-amber',
  partially_paid: 'badge-chronicle-sky',
  paid: 'badge-chronicle-emerald',
  overdue: 'badge-chronicle-rose',
  cancelled: 'border-border bg-muted text-muted-foreground',
  void: 'border-border bg-muted text-muted-foreground',
};

function useInvoiceFilters({ statusOptions }) {
  const [searchParams, setSearchParams, { search, patientId }] = useBillingListParams(
    'billing:invoicesPrivateFilters', { includePatient: true },
  );

  const rawStatus = searchParams.get('status') || 'all';
  const status = statusOptions.some((option) => option.value === rawStatus) ? rawStatus : 'all';
  const dateFrom = searchParams.get('date_from') || '';
  const dateTo = searchParams.get('date_to') || '';
  const page = parseInt(searchParams.get('page') || '1', 10);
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

  const handleDateRangeChange = ({ from, to }) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (from && to) {
        params.set('date_from', format(from, 'yyyy-MM-dd'));
        params.set('date_to', format(to, 'yyyy-MM-dd'));
      } else {
        params.delete('date_from');
        params.delete('date_to');
      }
      params.set('page', '1');
      return params;
    });
  };

  const handleStatusChange = (value) => {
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
  };

  const handleSearchChange = (value) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', '1');
      return params;
    }, { filters: { search: value } });
  };

  const handlePageChange = (newPage) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', newPage.toString());
      return params;
    });
  };

  const clearFilters = () => {
    setSearchParams({}, { filters: { search: '', patientId: '' } });
  };

  const clearPatientFilter = () => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('page', '1');
      return params;
    }, { filters: { patientId: '' } });
  };

  return {
    search,
    status,
    dateFrom,
    dateTo,
    page,
    patientId,
    queryParams: {
      page,
      page_size: 20,
      ...(debouncedSearch && { search: debouncedSearch }),
      ...(status !== 'all' && { status }),
      ...(dateFrom && { date_from: dateFrom }),
      ...(dateTo && { date_to: dateTo }),
      ...(patientId && { patient: patientId }),
    },
    hasActiveFilters: Boolean(patientId || status !== 'all' || dateFrom || dateTo || debouncedSearch),
    handleSearchChange,
    handleDateRangeChange,
    handleStatusChange,
    handlePageChange,
    clearFilters,
    clearPatientFilter,
  };
}

function useFilteredPatientName(patientId, canRead) {
  const { data: patient, isError } = usePatientDemographics(patientId, { enabled: !!patientId && canRead });

  if (!patientId) {
    return '';
  }
  if (!canRead || isError || (isRustV2ApiMode() && patient && patient.id !== patientId)) {
    return 'Patient';
  }
  if (!patient) {
    return '';
  }

  return patient?.user_details
    ? `${patient.user_details.first_name || ''} ${patient.user_details.last_name || ''}`.trim()
    : patient?.name || 'Patient';
}

function InvoicesLoadingState() {
  return (
    <PageState variant="loading" title="Loading invoices" fullHeight={false}>
      <div className="space-y-3">
        {[...Array(8)].map((_, i) => (
          <Skeleton key={i} className="h-20 rounded-xl" />
        ))}
      </div>
    </PageState>
  );
}

function InvoicesHeader({
  countLabel,
  patientId,
  patientName,
  onClearPatientFilter,
  onCreateInvoice,
}) {
  return (
    <PageHeader
      title="Invoices"
      description={(countLabel || patientName) && (
        <div className="flex flex-wrap items-center gap-2">
          {countLabel && <p className="text-muted-foreground">{countLabel}</p>}
          {patientId && patientName && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-xl bg-secondary px-2 text-sm text-secondary-foreground">
              <User aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{patientName}</span>
              <button
                type="button"
                onClick={onClearPatientFilter}
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                title="Clear patient filter"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </span>
          )}
        </div>
      )}
      actions={onCreateInvoice && (
        <Button
          onClick={onCreateInvoice}
          className="w-full sm:w-auto"
        >
          <Plus aria-hidden="true" />
          New Invoice
        </Button>
      )}
    />
  );
}

function InvoiceFilters({
  search,
  status,
  statusOptions,
  dateFrom,
  dateTo,
  hasActiveFilters,
  onSearchChange,
  onStatusChange,
  onDateRangeChange,
  onClearFilters,
}) {
  return (
    <div className="@container border-b border-border px-4 py-3 sm:px-6">
      <div className="flex flex-col @4xl:flex-row @4xl:items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col @lg:flex-row gap-3">
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              type="search"
              aria-label="Search by invoice number or patient"
              placeholder="Invoice number or patient"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              className="pl-9 text-sm"
            />
          </div>
          <Select value={status} onValueChange={onStatusChange}>
            <SelectTrigger aria-label="Invoice status" className="w-full @lg:w-44 text-sm">
              <Filter aria-hidden="true" className="size-4 mr-2 text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} className="text-sm">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col @lg:flex-row items-start @lg:items-center gap-3">
          <span className="text-sm text-muted-foreground whitespace-nowrap">Date range</span>
          <div className="flex flex-wrap items-center gap-2">
            <DateRangePicker
              from={dateFrom ? parseISO(dateFrom) : null}
              to={dateTo ? parseISO(dateTo) : null}
              onChange={onDateRangeChange}
              className="flex-wrap"
              pickerClassName="w-[140px] font-mono text-xs"
            />
            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onClearFilters}
                className="h-10 text-muted-foreground hover:text-foreground"
              >
                Clear filters
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function createInvoiceColumns({ onOpenInvoice, onPatientContext, expanded }) {
  return [
    {
      key: 'invoice',
      header: 'Invoice / Patient',
      width: '166px',
      render: (invoice) => (
        <div className="min-w-0">
          <p className="font-mono text-sm font-medium text-primary break-words">
            {invoice.invoice_number || invoice.number}
          </p>
          <p className="text-sm text-foreground break-words">
            {invoice.patient_mrn && invoice.patient_mrn === invoice.patient_name
              ? `MRN ${invoice.patient_mrn}`
              : invoice.patient_name || 'Name unavailable'}
          </p>
          <p className="text-xs text-muted-foreground">{invoice.invoice_type_display || invoice.invoice_type}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '130px',
      render: (invoice) => (
        <Badge variant="outline" className={cn('text-xs capitalize', STATUS_STYLES[invoice.status] || STATUS_STYLES.draft)}>
          {(invoice.status || 'draft').replaceAll('_', ' ')}
        </Badge>
      ),
    },
    {
      key: 'amounts',
      header: 'Amounts',
      headerClassName: 'text-right',
      width: '160px',
      render: (invoice) => (
        <div className="text-right">
          <p className="font-mono text-sm font-semibold text-foreground">
            {formatInvoiceAmount(invoice.total_amount ?? invoice.amount, invoice.currency)}
          </p>
          <p className="font-mono text-xs text-muted-foreground">
            Balance: {formatInvoiceAmount(invoice.balance_due ?? invoice.balance, invoice.currency)}
          </p>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Issued',
      width: '120px',
      render: (invoice) => (
        <span className="text-sm text-muted-foreground tabular-nums">
          {formatDate(invoice.issued_at || invoice.created_at)}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      headerClassName: 'text-right',
      width: '166px',
      render: (invoice) => (
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-10 px-2"
            aria-expanded={expanded(invoice)}
            disabled={!invoice.patient}
            onClick={(event) => {
              event.stopPropagation();
              onPatientContext(invoice);
            }}
          >
            Patient
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-10 px-2"
            onClick={(event) => {
              event.stopPropagation();
              onOpenInvoice(invoice.id);
            }}
          >
            View
          </Button>
        </div>
      ),
    },
  ];
}

function InvoicesTable({ invoices, hasActiveFilters, onOpenInvoice }) {
  const [selected, setSelected] = useState(null);
  const expanded = invoice => selected !== null && selected.id === invoice.id && selected.patient === invoice.patient;
  const columns = createInvoiceColumns({
    onOpenInvoice,
    expanded,
    onPatientContext: invoice => setSelected(expanded(invoice) ? null : { id: invoice.id, patient: invoice.patient }),
  });

  if (invoices.length === 0) {
    return (
      <PageState
        fullHeight={false}
        variant="empty"
        title={hasActiveFilters ? 'No invoices match these filters' : 'No invoices yet'}
      />
    );
  }

  return (
    <VirtualizedTable
      aria-label="Invoices"
      stickyColumn={1}
      rows={invoices}
      rowKey={(invoice) => invoice.id}
      rowHeight={68}
      columns={columns}
      onRowClick={(invoice) => onOpenInvoice(invoice.id)}
      rowClassName="hover:bg-muted/30"
      headerClassName="font-sans text-sm font-medium"
      renderRowDetails={invoice => expanded(invoice) && <InvoicePatientDetails invoice={invoice} />}
    />
  );
}

export default function InvoicesPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const rustV2Mode = isRustV2ApiMode();
  const statusOptions = rustV2Mode ? RUST_V2_STATUS_OPTIONS : LEGACY_STATUS_OPTIONS;
  const {
    search,
    status,
    dateFrom,
    dateTo,
    page,
    patientId,
    queryParams,
    hasActiveFilters,
    handleSearchChange,
    handleDateRangeChange,
    handleStatusChange,
    handlePageChange,
    clearFilters,
    clearPatientFilter,
  } = useInvoiceFilters({ statusOptions });
  const patientName = useFilteredPatientName(patientId, !rustV2Mode || (
    canAccessPath(user, '/patients/:id/profile') && canAccessPath(user, '/billing')
  ));

  const {
    data: invoicesData,
    isLoading,
    error,
    refetch,
  } = useInvoices(queryParams);

  const invoices = invoicesData?.results || [];

  const handleOpenInvoice = (invoiceId) => navigate(`/billing/invoices/${invoiceId}`, {
    state: {
      returnTo: createReturnToLocation(location),
    },
  });
  const handleCreateInvoice = () => navigate('/billing/invoices/new', {
    state: patientId ? { 'billing:invoicesPrivateFilters': { patientId } } : null,
  });
  return (
    <PageShell>
      <InvoicesHeader
        countLabel={error ? null : isLoading ? 'Loading invoices…' : formatBillingListCount(invoicesData, 'invoice')}
        patientId={patientId}
        patientName={patientName}
        onClearPatientFilter={clearPatientFilter}
        onCreateInvoice={!rustV2Mode || userHasCapability(user, 'billing.manage') ? handleCreateInvoice : undefined}
      />

      <InvoiceFilters
        search={search}
        status={status}
        statusOptions={statusOptions}
        dateFrom={dateFrom}
        dateTo={dateTo}
        hasActiveFilters={hasActiveFilters}
        onSearchChange={handleSearchChange}
        onStatusChange={handleStatusChange}
        onDateRangeChange={handleDateRangeChange}
        onClearFilters={clearFilters}
      />

      {error ? (
        <PageState variant="error" fullHeight={false} title="Invoices unavailable" action={() => refetch()} />
      ) : isLoading ? <InvoicesLoadingState /> : (
        <div className="min-w-0 px-4 py-3 sm:px-6">
          <InvoicesTable
            invoices={invoices}
            key={location.key}
            hasActiveFilters={hasActiveFilters}
            onOpenInvoice={handleOpenInvoice}
          />

          <BillingPagination
            canJumpToPage={!rustV2Mode}
            data={invoicesData}
            itemLabel="invoices"
            page={page}
            pageSize={20}
            onPageChange={handlePageChange}
          />
        </div>
      )}
    </PageShell>
  );
}

// Utility functions
function formatDate(dateString) {
  if (!dateString) return '';
  return new Date(dateString).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
