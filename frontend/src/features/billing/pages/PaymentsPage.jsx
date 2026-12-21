import Search from 'lucide-react/dist/esm/icons/search.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import Printer from 'lucide-react/dist/esm/icons/printer.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import { formatBillingListCount } from '../billingListCount';
import { formatInvoiceAmount } from '../invoiceMoney';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useEffect, useMemo, useCallback, useState } from 'react';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { useAuth } from '@/lib/auth';
import { SlideOver } from '@/components/ui/SlideOver';
import { BillingPatientRecords } from '../components/InvoicePatientDetails';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { VirtualizedTable } from '@/components/ui/VirtualizedTable';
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
import { useNavigate } from 'react-router-dom';
import { BillingPagination } from '@/features/billing/components/BillingPagination';
import { usePayments } from '@/features/billing/hooks';
import { useDebounce } from '@/hooks/use-debounce';
import { useReceiptPrint } from '@/hooks/useReceiptPrint';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useBillingListParams } from '../hooks/useBillingListParams';

const LEGACY_PAYMENT_METHODS = [
  { value: 'all', label: 'All Methods' },
  { value: 'cash', label: 'Cash' },
  { value: 'credit_card', label: 'Credit Card' },
  { value: 'debit_card', label: 'Debit Card' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'mobile_money', label: 'Mobile Money' },
  { value: 'insurance', label: 'Insurance' },
];

const RUST_V2_PAYMENT_METHODS = [
  { value: 'all', label: 'All Methods' },
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile Money' },
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
];

const PAYMENTS_PAGE_SIZE = 20;

function getPaymentColumns({ navigate, printReceipt, printingId, onSelect }) {
  return [
    {
      key: 'patient',
      header: 'Patient / Invoice',
      width: '170px',
      render: (payment) => (
        <div className="grid gap-1 break-words">
          <button
            type="button"
            onClick={() => onSelect(payment.id)}
            aria-haspopup="dialog"
            disabled={!payment.patient_id}
            className="min-h-6 text-left transition-colors enabled:hover:text-primary"
          >
            <span className="text-sm text-foreground">{payment.patient_name}</span>
            {payment.patient_mrn && payment.patient_mrn !== payment.patient_name && (
              <span className="block font-mono text-xs text-muted-foreground">{payment.patient_mrn}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => navigate(`/billing/invoices/${payment.invoice}`)}
            disabled={!payment.invoice}
            className="min-h-6 text-left font-mono text-xs text-primary enabled:hover:underline"
          >
            {payment.invoice_number}
          </button>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Date',
      width: '160px',
      render: (payment) => (
        <div>
          <p className="font-mono text-sm text-foreground">
            {formatDate(payment.payment_date)}
          </p>
          <p className="font-mono text-xs text-muted-foreground">
            {formatTime(payment.created_at)}
          </p>
        </div>
      ),
    },
    {
      key: 'method',
      header: 'Method',
      width: '120px',
      render: (payment) => (
        <span className="text-sm text-foreground">
          {formatPaymentMethod(payment.payment_method)}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      width: '140px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (payment) => (
        <span className="font-mono text-sm font-medium text-foreground">
          {formatInvoiceAmount(payment.amount, payment.currency)}
        </span>
      ),
    },
    {
      key: 'receipt',
      header: 'Receipt',
      width: '140px',
      render: (payment) => (
        payment.receipt_number ? (
          <div className="flex items-center gap-1">
            <FileText aria-hidden="true" className="size-3 text-muted-foreground" />
            <span className="break-all font-mono text-xs text-muted-foreground">
              {payment.receipt_number}
            </span>
          </div>
        ) : (
          <span className="font-mono text-xs text-muted-foreground">-</span>
        )
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '104px',
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (payment) => (
        payment.receipt_number ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => printReceipt(payment)}
            disabled={printingId === payment.id}
            className="h-10 px-2"
          >
            {printingId === payment.id ? (
              <>
                <LoadingSpinner className="size-3 mr-1" />
                Loading…
              </>
            ) : (
              <>
                <Printer aria-hidden="true" />
                Print
              </>
            )}
          </Button>
        ) : null
      ),
    },
  ];
}

export default function PaymentsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams, { search }] = useBillingListParams('billing:paymentsPrivateFilters');
  const rustV2Mode = isRustV2ApiMode();
  const paymentMethodOptions = rustV2Mode ? RUST_V2_PAYMENT_METHODS : LEGACY_PAYMENT_METHODS;

  // Get filter values from URL
  const currentPage = parseInt(searchParams.get('page') || '1', 10);
  const rawPaymentMethod = searchParams.get('payment_method') || 'all';
  const paymentMethod = paymentMethodOptions.some((option) => option.value === rawPaymentMethod)
    ? rawPaymentMethod
    : 'all';
  const dateFrom = searchParams.get('date_from') || '';
  const dateTo = searchParams.get('date_to') || '';

  // Debounce search value
  const debouncedSearch = useDebounce(search, 300);

  useEffect(() => {
    if (rawPaymentMethod === paymentMethod) return;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete('payment_method');
      params.set('page', '1');
      return params;
    });
  }, [paymentMethod, rawPaymentMethod, setSearchParams]);

  // Build filters object for API
  const filters = useMemo(() => {
    const params = { page: currentPage, page_size: PAYMENTS_PAGE_SIZE };
    if (debouncedSearch) params.search = debouncedSearch;
    if (paymentMethod && paymentMethod !== 'all') params.payment_method = paymentMethod;
    if (dateFrom) params.date_from = dateFrom;
    if (dateTo) params.date_to = dateTo;
    return params;
  }, [currentPage, debouncedSearch, paymentMethod, dateFrom, dateTo]);

  const {
    data: paymentsData,
    isLoading,
    error,
    refetch,
  } = usePayments(filters);

  const handleSearchChange = (e) => {
    const value = e.target.value;
    setSearchParams((prev) => {
      const newParams = new URLSearchParams(prev);
      newParams.set('page', '1');
      return newParams;
    }, { filters: { search: value } });
  };

  const handleFilterChange = useCallback((key, value) => {
    setSearchParams((prev) => {
      const newParams = new URLSearchParams(prev);
      if (value) {
        newParams.set(key, value);
      } else {
        newParams.delete(key);
      }
      newParams.set('page', '1'); // Reset to first page on filter change
      return newParams;
    });
  }, [setSearchParams]);

  const handlePageChange = useCallback((newPage) => {
    setSearchParams((prev) => {
      const newParams = new URLSearchParams(prev);
      newParams.set('page', newPage.toString());
      return newParams;
    });
  }, [setSearchParams]);

  // Receipt printing hook
  const { printReceipt, printingId } = useReceiptPrint();

  const [selectedId, setSelectedId] = useState(null);
  const columns = useMemo(
    () => getPaymentColumns({ navigate, printReceipt, printingId, onSelect: setSelectedId }),
    [navigate, printReceipt, printingId]
  );

  // Pagination calculations
  const payments = paymentsData?.results || [];
  const { user } = useAuth();
  const selected = selectedId && canAccessPath(user, '/billing') && !error && !isLoading && search === debouncedSearch
    ? payments.find(row => row.id === selectedId) : null;
  const countLabel = error ? null : isLoading ? 'Loading payments…' : formatBillingListCount(paymentsData, 'payment');
  const hasActiveFilters = Boolean(debouncedSearch || (paymentMethod && paymentMethod !== 'all') || dateFrom || dateTo);

  const handleClearFilters = () => {
    setSearchParams({}, { filters: { search: '' } });
  };

  return (
    <PageShell>
      <PaymentsPageHeader
        countLabel={countLabel}
        onBack={() => navigate('/billing')}
        onRefresh={() => refetch()}
      />

      <div className="min-w-0 space-y-3 px-4 py-3 sm:px-6">
        <PaymentsFilters
          search={search}
          paymentMethod={paymentMethod}
          paymentMethodOptions={paymentMethodOptions}
          dateFrom={dateFrom}
          dateTo={dateTo}
          onSearchChange={handleSearchChange}
          onFilterChange={handleFilterChange}
        />
        {error ? (
          <PageState variant="error" title="Payments unavailable" fullHeight={false} action={() => refetch()} />
        ) : isLoading ? <PaymentsLoadingState /> : (
          <PaymentsTableSection
            payments={payments}
            paymentsData={paymentsData}
            canJumpToPage={!rustV2Mode}
            columns={columns}
            currentPage={currentPage}
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            onPageChange={handlePageChange}
          />
        )}
      </div>
      {selected?.patient_id && (
        <SlideOver open title="Payment details" onClose={() => setSelectedId(null)}>
          <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
            <div>
              <h3 className="font-heading font-semibold">{selected.patient_name}</h3>
              {selected.patient_mrn && selected.patient_mrn !== selected.patient_name && <p className="font-mono">MRN {selected.patient_mrn}</p>}
              <p className="mt-1">{selected.invoice_number} · {formatInvoiceAmount(selected.amount, selected.currency)} · {formatDate(selected.payment_date)}</p>
            </div>
            <BillingPatientRecords key={selected.patient_id} patientId={selected.patient_id} />
          </div>
        </SlideOver>
      )}
    </PageShell>
  );
}

function PaymentsLoadingState() {
  return (
    <PageState variant="loading" title="Loading payments" fullHeight={false} className="px-0 sm:px-0">
      <div className="space-y-2">
        {[...Array(10)].map((_, i) => (
          <Skeleton key={i} className="h-16 rounded-lg" />
        ))}
      </div>
    </PageState>
  );
}

function PaymentsPageHeader({ countLabel, onBack, onRefresh }) {
  return (
    <PageHeader
      title="Payment History"
      description={countLabel}
      actions={(
        <>
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft aria-hidden className="size-4" />
            Back to Billing
          </Button>
          <Button variant="outline" onClick={onRefresh}>
            <RefreshCw aria-hidden className="size-4" />
            Refresh
          </Button>
        </>
      )}
    />
  );
}

function PaymentsFilters({
  search,
  paymentMethod,
  paymentMethodOptions,
  dateFrom,
  dateTo,
  onSearchChange,
  onFilterChange,
}) {
  return (
    <section aria-label="Payment filters" className="@container">
      <div className="grid grid-cols-2 items-end gap-3 @[32rem]:grid-cols-3 @[52rem]:grid-cols-[minmax(16rem,1fr)_10rem_10rem_10rem]">
        <div className="relative col-span-full @[52rem]:col-span-1">
          <Search aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search payments by patient, invoice or receipt"
            placeholder="Patient, invoice or receipt"
            value={search}
            onChange={onSearchChange}
            className="pl-10 text-sm"
          />
        </div>
        <Select
          value={paymentMethod}
          onValueChange={(value) => onFilterChange('payment_method', value)}
        >
          <SelectTrigger aria-label="Payment method" className="col-span-full w-full text-sm @[32rem]:col-span-1">
            <SelectValue placeholder="Payment Method" />
          </SelectTrigger>
          <SelectContent>
            {paymentMethodOptions.map((method) => (
              <SelectItem key={method.value} value={method.value}>
                {method.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          From
          <Input type="date" value={dateFrom} onChange={(e) => onFilterChange('date_from', e.target.value)}
            className="min-w-0 px-2 text-sm text-foreground" />
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          To
          <Input type="date" value={dateTo} onChange={(e) => onFilterChange('date_to', e.target.value)}
            className="min-w-0 px-2 text-sm text-foreground" />
        </label>
      </div>
    </section>
  );
}

function PaymentsTableSection({
  payments,
  paymentsData,
  canJumpToPage,
  columns,
  currentPage,
  hasActiveFilters,
  onClearFilters,
  onPageChange,
}) {
  return (
    <section className="min-w-0">
      {payments.length === 0 ? (
        <PaymentsEmptyState
          hasActiveFilters={hasActiveFilters}
          onClearFilters={onClearFilters}
        />
      ) : (
        <VirtualizedTable
          aria-label="Payments"
          rows={payments}
          rowKey={(payment) => payment.id}
          rowHeight={72}
          columns={columns}
          stickyColumn={1}
          headerClassName="font-sans text-sm font-medium text-muted-foreground"
          rowClassName="hover:bg-muted/20 transition-colors"
        />
      )}

      <BillingPagination
        canJumpToPage={canJumpToPage}
        data={paymentsData}
        itemLabel="payments"
        page={currentPage}
        pageSize={PAYMENTS_PAGE_SIZE}
        onPageChange={onPageChange}
      />
    </section>
  );
}

function PaymentsEmptyState({ hasActiveFilters, onClearFilters }) {
  return (
    <PageState
      variant="empty"
      fullHeight={false}
      title={hasActiveFilters ? 'No payments match these filters' : 'No payments found'}
      action={hasActiveFilters && <Button variant="outline" onClick={onClearFilters}>Clear filters</Button>}
    />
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

function formatTime(dateString) {
  if (!dateString) return '';
  return new Date(dateString).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatPaymentMethod(method) {
  const methods = {
    cash: 'Cash',
    card: 'Card',
    credit_card: 'Card',
    debit_card: 'Debit',
    bank_transfer: 'Bank',
    mobile_money: 'MoMo',
    insurance: 'Insurance',
    other: 'Other',
  };
  return methods[method] || method;
}
