import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { userHasCapability } from '@/shared/lib/access';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { OpenCashDrawerForm } from '../components/OpenCashDrawerForm';
import { CloseCashSessionDialog } from '../components/CloseCashSessionDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageState } from '@/shared/components/page/PageState';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  useBillingDashboardMetrics,
  useRecentInvoices,
  useRecentPayments,
  useActiveFacilityBillingSettings,
  useCurrentCashSession,
  useCashSessionTotals,
  useOpenCashSession,
  useCloseCashSession,
} from '@/features/billing/hooks';
import { formatInvoiceAmount } from '../invoiceMoney';

export default function BillingDashboardPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const rustV2 = isRustV2ApiMode();
  const canManage = !rustV2 || userHasCapability(user, 'billing.manage');

  const metrics = useBillingDashboardMetrics();
  const recentInvoices = useRecentInvoices({ limit: 5 });
  const recentPayments = useRecentPayments({ limit: 5 });

  // Rust V2 gets the eligible drawers from the scoped opening form.
  const { data: settingsRows } = useActiveFacilityBillingSettings({ enabled: !rustV2 });
  const billingSettings = Array.isArray(settingsRows) ? settingsRows[0] : null;
  const cashControlEnabled = rustV2 || !!billingSettings?.cash_control_enabled;
  const sessionQuery = useCurrentCashSession({ enabled: cashControlEnabled });
  const currentSession = sessionQuery.isError ? null : sessionQuery.data?.session || null;
  const { data: currentTotalsData } = useCashSessionTotals(currentSession?.id, { enabled: !!currentSession?.id });
  const closeCashSessionMutation = useCloseCashSession();
  const [closingSessionId, setClosingSessionId] = useState(null);

  const handlePrepareCloseSession = () => {
    setClosingSessionId(currentSession?.id ?? null);
  };

  const handleCloseCashSession = async (countedCash) => {
    if (!closingSessionId || closingSessionId !== currentSession?.id) return;
    try {
      await closeCashSessionMutation.mutateAsync({
        sessionId: closingSessionId,
        data: { counted_cash_amount: countedCash },
      });
      toast.success('Session closed');
      setClosingSessionId(null);
    } catch (err) {
      toast.error(err.message || 'Failed to close session');
    }
  };

  const todayDate = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  return (
    <PageShell>
      <BillingDashboardHeader
        todayDate={todayDate}
        onCreateInvoice={canManage ? () => navigate('/billing/invoices/new') : undefined}
        onRefresh={() => metrics.refetch()}
        refreshing={metrics.isFetching}
      />

      <div className="@container divide-y divide-border px-4 sm:px-6">
        <DashboardSection query={metrics} label="Billing totals">
          <MetricsSection metrics={metrics.data} />
        </DashboardSection>
        <CashSessionSection
          cashControlEnabled={cashControlEnabled}
          currentSession={currentSession}
          currentTotalsData={currentTotalsData}
          scope={scope}
          sessionQuery={sessionQuery}
          rustV2={rustV2}
          isClosing={closeCashSessionMutation.isPending}
          onPrepareCloseSession={canManage ? handlePrepareCloseSession : undefined}
          onViewSessions={() => navigate('/billing/cash-sessions')}
        />
        <div className="grid gap-x-6 divide-y divide-border @[45rem]:grid-cols-2 @[45rem]:divide-y-0">
          <RecentActivity title="Recent invoices" action="All invoices" query={recentInvoices} onViewAll={() => navigate('/billing/invoices')}>
            {recentInvoices.data?.map(invoice => (
              <InvoiceRow key={invoice.id} invoice={invoice} onClick={() => navigate(`/billing/invoices/${invoice.id}`)} />
            ))}
          </RecentActivity>
          <RecentActivity title="Recent payments" action="All payments" query={recentPayments} onViewAll={() => navigate('/billing/payments')}>
            {recentPayments.data?.map(payment => <PaymentRow key={payment.id} payment={payment} />)}
          </RecentActivity>
        </div>
        {!rustV2 && <BillingQuickActions onNavigate={navigate} />}
      </div>

      {canManage && closingSessionId && currentSession?.id === closingSessionId && (
        <CloseCashSessionDialog
          drawerCode={currentSession.drawer_code}
          expected={currentTotalsData?.expected_cash_amount == null
            ? 'Unavailable' : formatInvoiceAmount(currentTotalsData.expected_cash_amount)}
          isClosing={closeCashSessionMutation.isPending}
          onCloseSession={handleCloseCashSession}
          onCancel={() => setClosingSessionId(null)}
        />
      )}
    </PageShell>
  );
}

function DashboardSection({ label, query, children }) {
  if (query.isLoading) {
    return (
      <PageState variant="loading" title={`Loading ${label.toLowerCase()}`} fullHeight={false} className="px-0 sm:px-0">
        <Skeleton className="h-24" />
      </PageState>
    );
  }
  if (query.error) {
    return (
      <PageState
        variant="error"
        fullHeight={false}
        title={`${label} unavailable`}
        action={() => query.refetch()}
      />
    );
  }
  return children;
}

function BillingDashboardHeader({ todayDate, onCreateInvoice, onRefresh, refreshing }) {
  return (
    <PageHeader
      title="Billing Dashboard"
      meta={todayDate}
      actions={(
        <>
          {onCreateInvoice && <Button onClick={onCreateInvoice}>
            <Plus aria-hidden="true" />
            New Invoice
          </Button>}
          <Button variant="outline" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw aria-hidden="true" />
            {refreshing ? 'Updating totals…' : 'Refresh totals'}
          </Button>
        </>
      )}
    />
  );
}

function MetricsSection({ metrics }) {
  const totals = [
    ['Revenue today', formatInvoiceAmount(metrics?.revenue_today)],
    ['Revenue this week', formatInvoiceAmount(metrics?.revenue_this_week)],
    ['Outstanding', formatInvoiceAmount(metrics?.outstanding_amount), `${metrics?.outstanding_invoices ?? 0} invoices`],
    ['Pending claims', metrics?.pending_claims, formatInvoiceAmount(metrics?.pending_claims_amount)],
    ['Invoices today', metrics?.invoices_created_today],
    ['Payments today', metrics?.payments_received_today],
    ['Patients billed', metrics?.unique_patients_billed],
    ['Average invoice', formatInvoiceAmount(metrics?.average_invoice_amount)],
  ];

  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 py-4 @[45rem]:grid-cols-4">
      {totals.map(([label, value, detail]) => (
        <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {value ?? 'Unavailable'}
            {detail && <span className="block text-xs font-normal text-muted-foreground">{detail}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CashSessionSection({
  cashControlEnabled,
  currentSession,
  currentTotalsData,
  scope,
  sessionQuery,
  rustV2,
  isClosing,
  onPrepareCloseSession,
  onViewSessions,
}) {
  return (
    <section className="py-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 font-heading text-lg font-semibold [overflow-wrap:anywhere]">
          Cash session{currentSession?.drawer_code ? ` · ${currentSession.drawer_code}` : ''}
        </h2>
        <Button variant="ghost" onClick={onViewSessions}>
          View sessions
          <ChevronRight aria-hidden="true" />
        </Button>
      </header>

      {!cashControlEnabled ? (
        <CashSessionDisabledNotice />
      ) : sessionQuery.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">Checking current session…</p>
      ) : sessionQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">Current session could not be confirmed.</p>
          <Button variant="outline" size="sm" onClick={() => sessionQuery.refetch()}>Retry</Button>
        </div>
      ) : currentSession ? (
        <ActiveCashSessionSummary
          currentSession={currentSession}
          expectedCashAmount={currentTotalsData?.expected_cash_amount}
          isClosing={isClosing}
          onPrepareCloseSession={onPrepareCloseSession}
        />
      ) : !onPrepareCloseSession ? (
        <p className="text-sm text-muted-foreground">No open cash session</p>
      ) : rustV2 ? (
        <OpenCashDrawerForm key={scope} />
      ) : (
        <LegacyOpenCashSessionForm key={scope} />
      )}
    </section>
  );
}

function CashSessionDisabledNotice() {
  return (
    <p className="text-sm text-muted-foreground">
      Cash controls are disabled for this facility. Enable them to require sessions and calculate variance.
    </p>
  );
}

function ActiveCashSessionSummary({
  currentSession,
  expectedCashAmount,
  isClosing,
  onPrepareCloseSession,
}) {
  return (
    <div className="grid items-center gap-3 [overflow-wrap:anywhere] @2xl:grid-cols-[1fr_1fr_auto]">
      <div>
        <p className="text-sm text-muted-foreground">Opened at</p>
        <p className="font-mono text-sm">{formatDate(currentSession.opened_at)}</p>
        <p className="text-sm tabular-nums">Float: {formatInvoiceAmount(currentSession.opening_float_amount)}</p>
      </div>
      <div>
        <p className="text-sm text-muted-foreground">Expected cash</p>
        <p className="text-lg font-semibold tabular-nums">{formatInvoiceAmount(expectedCashAmount)}</p>
        <p className="text-xs text-muted-foreground">Includes float, movements and cash payments</p>
      </div>
      {onPrepareCloseSession && <Button variant="outline" onClick={onPrepareCloseSession} disabled={isClosing}>
        Close Session
      </Button>}
    </div>
  );
}

function LegacyOpenCashSessionForm() {
  const openCashSessionMutation = useOpenCashSession();
  const [openingFloat, setOpeningFloat] = useState('0.00');
  const isOpening = openCashSessionMutation.isPending;
  const handleOpenCashSession = async () => {
    try {
      await openCashSessionMutation.mutateAsync({
        opening_float_amount: parseFloat(openingFloat || 0),
      });
      toast.success('Cash session opened');
    } catch (err) {
      toast.error(err.message || 'Failed to open cash session');
    }
  };

  return (
    <div className="flex flex-col @md:flex-row gap-3 @md:items-end">
      <div className="flex-1 space-y-2">
        <Label htmlFor="opening-float">Opening Float (GHS)</Label>
        <Input
          id="opening-float"
          type="number"
          step="0.01"
          min="0"
          value={openingFloat}
          onChange={(e) => setOpeningFloat(e.target.value)}
          className="font-mono"
        />
      </div>
      <Button
        disabled={isOpening}
        onClick={handleOpenCashSession}
      >
        {isOpening ? 'Opening…' : 'Open Session'}
      </Button>
    </div>
  );
}

function RecentActivity({ title, action, query, onViewAll, children }) {
  return (
    <section className="min-w-0 py-3">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <h2 className="font-heading text-lg font-semibold">{title}</h2>
        <Button variant="ghost" onClick={onViewAll}>
          {action}
          <ChevronRight aria-hidden="true" />
        </Button>
      </header>
      <DashboardSection query={query} label={title}>
        {query.data?.length ? (
          <div className="divide-y divide-border">{children}</div>
        ) : (
          <p className="py-4 text-sm text-muted-foreground">No {title.toLowerCase()}</p>
        )}
      </DashboardSection>
    </section>
  );
}

function BillingQuickActions({ onNavigate }) {
  const actions = [
    ['Claims', '/billing/claims'],
    ['PSP collections', '/billing/psp'],
    ['NHIS + AR', '/billing/nhis'],
    ['Insurance', '/billing/insurance'],
    ['Catalog', '/billing/catalog'],
    ['NHIS mappings', '/billing/nhis/mappings'],
  ];

  return (
    <nav aria-label="More billing tools" className="flex flex-wrap gap-2 py-3">
      {actions.map(([label, path]) => (
        <Button key={path} variant="outline" onClick={() => onNavigate(path)}>{label}</Button>
      ))}
    </nav>
  );
}

function InvoiceRow({ invoice, onClick }) {
  const getStatusBadge = (status) => {
    const statusMap = {
      issued: { class: 'badge-chronicle-amber', label: 'Issued' },
      void: { class: 'bg-muted text-muted-foreground', label: 'Void' },
      draft: { class: 'bg-muted text-muted-foreground', label: 'Draft' },
      pending: { class: 'badge-chronicle-amber', label: 'Pending' },
      partially_paid: { class: 'badge-chronicle-sky', label: 'Partial' },
      paid: { class: 'badge-chronicle-emerald', label: 'Paid' },
      overdue: { class: 'badge-chronicle-rose', label: 'Overdue' },
      cancelled: { class: 'bg-muted text-muted-foreground', label: 'Cancelled' },
    };
    return statusMap[status] || { class: 'bg-muted text-muted-foreground', label: status };
  };

  const badge = getStatusBadge(invoice.status);

  return (
    <button
      type="button"
      className="w-full py-3 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-muted"
      onClick={onClick}
    >
      <div className="flex items-center justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="font-mono text-xs text-primary [overflow-wrap:anywhere]">
              {invoice.invoice_number}
            </span>
            <span className={cn("text-xs px-1.5 py-0.5 rounded", badge.class)}>
              {badge.label}
            </span>
          </div>
          <p className="text-sm text-foreground [overflow-wrap:anywhere]">
            {invoice.patient_mrn && invoice.patient_mrn === invoice.patient_name
              ? `MRN ${invoice.patient_mrn}`
              : invoice.patient_name}
          </p>
          <p className="font-mono text-xs text-muted-foreground">
            {formatDate(invoice.created_at)}
          </p>
        </div>
        <div className="min-w-0 max-w-[50%] pl-3 text-right [overflow-wrap:anywhere]">
          <p className="font-mono text-sm text-foreground">
            {formatInvoiceAmount(invoice.total_amount, invoice.currency)}
          </p>
          {invoice.balance_due > 0 && invoice.balance_due !== invoice.total_amount && (
            <p className="font-mono text-xs text-muted-foreground">
              Due: {formatInvoiceAmount(invoice.balance_due, invoice.currency)}
            </p>
          )}
        </div>
      </div>
    </button>
  );
}

function PaymentRow({ payment }) {
  return (
    <article className="py-3">
      <div className="flex items-center justify-between">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground [overflow-wrap:anywhere]">
            {payment.patient_mrn && payment.patient_mrn === payment.patient_name
              ? `MRN ${payment.patient_mrn}`
              : payment.patient_name}
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-1">
            <span className="font-mono text-xs text-muted-foreground">
              {formatDate(payment.payment_date)}
            </span>
            <span className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
              {formatPaymentMethod(payment.payment_method)}
            </span>
          </div>
        </div>
        <div className="min-w-0 max-w-[50%] pl-3 text-right [overflow-wrap:anywhere]">
          <p className="font-mono text-sm text-foreground">
            +{formatInvoiceAmount(payment.amount, payment.currency)}
          </p>
        </div>
      </div>
    </article>
  );
}

function formatDate(dateString) {
  if (!dateString) return '';
  return new Date(dateString).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatPaymentMethod(method) {
  const methods = {
    cash: 'Cash',
    credit_card: 'Credit',
    debit_card: 'Debit',
    mobile_money: 'MoMo',
    bank_transfer: 'Bank',
    insurance: 'Insurance',
  };
  return methods[method] || method;
}
