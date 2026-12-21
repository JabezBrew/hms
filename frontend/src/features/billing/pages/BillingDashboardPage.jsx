import DollarSign from 'lucide-react/dist/esm/icons/dollar-sign.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Receipt from 'lucide-react/dist/esm/icons/receipt.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import CreditCard from 'lucide-react/dist/esm/icons/credit-card.js';
import TrendingUp from 'lucide-react/dist/esm/icons/trending-up.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import FileSpreadsheet from 'lucide-react/dist/esm/icons/file-spreadsheet.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Layers from 'lucide-react/dist/esm/icons/layers.js';
import Link2 from 'lucide-react/dist/esm/icons/link-2.js';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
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

const GHS_CURRENCY_FORMATTER = new Intl.NumberFormat('en-GH', {
  style: 'currency',
  currency: 'GHS',
  minimumFractionDigits: 2,
});

export default function BillingDashboardPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const rustV2 = isRustV2ApiMode();

  // Fetch dashboard data
  const {
    data: metrics,
    isLoading: metricsLoading,
    error: metricsError,
    refetch: refetchMetrics,
  } = useBillingDashboardMetrics();

  const {
    data: recentInvoices,
    isLoading: invoicesLoading,
  } = useRecentInvoices({ limit: 5 });

  const {
    data: recentPayments,
    isLoading: paymentsLoading,
  } = useRecentPayments({ limit: 5 });

  // Rust V2 gets the eligible drawers from the scoped opening form.
  const { data: settingsRows } = useActiveFacilityBillingSettings({ enabled: !rustV2 });
  const billingSettings = Array.isArray(settingsRows) ? settingsRows[0] : null;
  const cashControlEnabled = rustV2 || !!billingSettings?.cash_control_enabled;
  const sessionQuery = useCurrentCashSession({ enabled: cashControlEnabled });
  const currentSession = sessionQuery.isError ? null : sessionQuery.data?.session || null;
  const { data: currentTotalsData } = useCashSessionTotals(currentSession?.id, { enabled: !!currentSession?.id });
  const closeCashSessionMutation = useCloseCashSession();
  const [closingSessionId, setClosingSessionId] = useState(null);

  const isLoading = metricsLoading || invoicesLoading || paymentsLoading;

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

  if (isLoading) {
    return <BillingDashboardLoading />;
  }

  if (metricsError) {
    return (
      <PageState
        variant="error"
        title="Error Loading Dashboard"
        description={metricsError.message}
        action={() => refetchMetrics()}
      />
    );
  }

  const todayDate = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  return (
    <PageShell>
      <BillingDashboardHeader
        todayDate={todayDate}
        onCreateInvoice={() => navigate('/billing/invoices/new')}
        onRefresh={refetchMetrics}
      />

      <div className="@container p-3 sm:px-5 sm:py-4 space-y-4">
        <MetricsSection metrics={metrics} />
        <QuickStatsSection metrics={metrics} />
        <CashSessionSection
          cashControlEnabled={cashControlEnabled}
          currentSession={currentSession}
          currentTotalsData={currentTotalsData}
          scope={scope}
          sessionQuery={sessionQuery}
          rustV2={rustV2}
          isClosing={closeCashSessionMutation.isPending}
          onPrepareCloseSession={handlePrepareCloseSession}
          onViewSessions={() => navigate('/billing/cash-sessions')}
        />
        <RecentActivitySection
          recentInvoices={recentInvoices}
          recentPayments={recentPayments}
          onViewInvoices={() => navigate('/billing/invoices')}
          onViewPayments={() => navigate('/billing/payments')}
          onOpenInvoice={(invoiceId) => navigate(`/billing/invoices/${invoiceId}`)}
        />
        <BillingQuickActions onNavigate={navigate} />
      </div>

      {closingSessionId && currentSession?.id === closingSessionId && (
        <CloseCashSessionDialog
          drawerCode={currentSession.drawer_code}
          expected={currentTotalsData?.expected_cash_amount == null
            ? 'Unavailable' : formatCurrency(currentTotalsData.expected_cash_amount)}
          isClosing={closeCashSessionMutation.isPending}
          onCloseSession={handleCloseCashSession}
          onCancel={() => setClosingSessionId(null)}
        />
      )}
    </PageShell>
  );
}

function BillingDashboardLoading() {
  return (
    <PageState variant="loading">
      <div className="space-y-2">
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="grid grid-cols-2 @[45rem]:grid-cols-4 gap-2 @lg:gap-3">
        {[...Array(4)].map((_, i) => (
          <Skeleton key={i} className="h-32 rounded-2xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 @[45rem]:grid-cols-2 gap-4">
        <Skeleton className="h-80 rounded-2xl" />
        <Skeleton className="h-80 rounded-2xl" />
      </div>
    </PageState>
  );
}

function BillingDashboardHeader({ todayDate, onCreateInvoice, onRefresh }) {
  return (
    <PageHeader
      title="Billing Dashboard"
      meta={todayDate}
      actions={(
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onCreateInvoice}
            className="font-mono text-xs"
          >
            <Plus className="size-4 mr-2" />
            New Invoice
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            className="font-mono text-xs"
          >
            <RefreshCw className="size-4 mr-2" />
            Refresh
          </Button>
        </div>
      )}
    />
  );
}

function MetricsSection({ metrics }) {
  return (
    <section className="grid grid-cols-2 @[45rem]:grid-cols-4 gap-2 @lg:gap-3">
      <MetricCard
        title="Revenue Today"
        value={formatCurrency(metrics?.revenue_today || 0)}
        icon={DollarSign}
        color="amber"
        index={0}
      />
      <MetricCard
        title="This Week"
        value={formatCurrency(metrics?.revenue_this_week || 0)}
        icon={TrendingUp}
        color="emerald"
        index={1}
      />
      <MetricCard
        title="Outstanding"
        value={formatCurrency(metrics?.outstanding_amount || 0)}
        subtitle={`${metrics?.outstanding_invoices || 0} invoices`}
        icon={FileText}
        color="rose"
        index={2}
      />
      <MetricCard
        title="Pending Claims"
        value={metrics?.pending_claims || 0}
        subtitle={formatCurrency(metrics?.pending_claims_amount || 0)}
        icon={FileSpreadsheet}
        color="sky"
        index={3}
      />
    </section>
  );
}

function QuickStatsSection({ metrics }) {
  return (
    <section className="grid grid-cols-2 @[45rem]:grid-cols-4 gap-3 px-3 @lg:px-4">
      <QuickStat
        label="Invoices Today"
        value={metrics?.invoices_created_today || 0}
        icon={FileText}
      />
      <QuickStat
        label="Payments Today"
        value={metrics?.payments_received_today || 0}
        icon={CreditCard}
      />
      <QuickStat
        label="Patients Billed"
        value={metrics?.unique_patients_billed || 0}
        icon={Users}
      />
      <QuickStat
        label="Avg Invoice"
        value={formatCurrency(metrics?.average_invoice_amount || 0)}
        icon={Receipt}
      />
    </section>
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
  const CashIcon = cashControlEnabled ? Clock : AlertTriangle;

  return (
    <section className="bg-card border border-border rounded-2xl p-3 @lg:p-4">
      <header className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-muted">
            <CashIcon className={cn("size-5", cashControlEnabled ? "text-muted-foreground" : "text-destructive")} />
          </div>
          <div>
            <h2 className="font-display text-xl text-foreground [overflow-wrap:anywhere]">
              Cash Session{currentSession?.drawer_code ? ` · ${currentSession.drawer_code}` : ''}
            </h2>
            {!rustV2 && (
              <p className="text-sm text-muted-foreground">
                {cashControlEnabled ? 'Cash controls are enabled for this facility.' : 'Cash controls are disabled for this facility.'}
              </p>
            )}
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onViewSessions}
          className="font-mono text-xs text-muted-foreground hover:text-foreground"
        >
          View Sessions
          <ChevronRight className="size-3 ml-1" />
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
      Enable cash controls to require cashier sessions and compute close-of-day variance.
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
    <div className="grid grid-cols-1 @3xl:grid-cols-3 gap-4">
      <div className="rounded-xl bg-muted/20 border border-border/50 p-4">
        <p className="text-xs font-medium text-muted-foreground mb-1">Opened At</p>
        <p className="font-mono text-sm text-foreground">{formatDate(currentSession.opened_at)}</p>
        <p className="font-mono text-xs text-muted-foreground mt-2">
          Float: {formatCurrency(currentSession.opening_float_amount)}
        </p>
      </div>
      <div className="rounded-xl bg-muted/20 border border-border/50 p-4">
        <p className="text-xs font-medium text-muted-foreground mb-1">Expected Cash So Far</p>
        <p className="font-display text-2xl text-foreground">
          {expectedCashAmount == null ? 'Unavailable' : formatCurrency(expectedCashAmount)}
        </p>
        <p className="font-mono text-xs text-muted-foreground mt-1">
          Includes float + movements + cash payments
        </p>
      </div>
      <div className="rounded-xl bg-muted/20 border border-border/50 p-4 flex flex-col justify-between">
        <div>
          <p className="text-xs font-medium text-muted-foreground mb-1">Closeout</p>
          <p className="text-sm text-foreground">
            Enter counted cash to close and record variance.
          </p>
        </div>
        <Button
          className="mt-4 font-mono text-xs"
          onClick={onPrepareCloseSession}
          disabled={isClosing}
        >
          Close Session
        </Button>
      </div>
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
        className="font-mono text-xs"
        disabled={isOpening}
        onClick={handleOpenCashSession}
      >
        {isOpening ? 'Opening…' : 'Open Session'}
      </Button>
    </div>
  );
}

function RecentActivitySection({
  recentInvoices,
  recentPayments,
  onViewInvoices,
  onViewPayments,
  onOpenInvoice,
}) {
  return (
    <div className="grid grid-cols-1 @[45rem]:grid-cols-2 gap-4">
      <RecentInvoicesPanel
        recentInvoices={recentInvoices}
        onViewInvoices={onViewInvoices}
        onOpenInvoice={onOpenInvoice}
      />
      <RecentPaymentsPanel
        recentPayments={recentPayments}
        onViewPayments={onViewPayments}
      />
    </div>
  );
}

function RecentInvoicesPanel({ recentInvoices, onViewInvoices, onOpenInvoice }) {
  return (
    <section className="bg-card border border-border rounded-2xl overflow-hidden">
      <header className="flex flex-wrap items-center justify-between px-4 py-3 border-b border-border">
        <div className="flex items-center gap-3">
          <FileText className="size-5 text-primary" />
          <h2 className="font-display text-lg text-foreground">Recent Invoices</h2>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onViewInvoices}
          className="font-mono text-xs text-muted-foreground hover:text-foreground"
        >
          View All
          <ChevronRight className="size-3 ml-1" />
        </Button>
      </header>
      <div className="divide-y divide-border">
        {recentInvoices && recentInvoices.length > 0 ? (
          recentInvoices.map((invoice, index) => (
            <InvoiceRow
              key={invoice.id}
              invoice={invoice}
              index={index}
              onClick={() => onOpenInvoice(invoice.id)}
            />
          ))
        ) : (
          <EmptyState icon={FileText} message="No recent invoices" />
        )}
      </div>
    </section>
  );
}

function RecentPaymentsPanel({ recentPayments, onViewPayments }) {
  return (
    <section className="bg-card border border-border rounded-2xl overflow-hidden">
      <header className="flex flex-wrap items-center justify-between px-4 py-3 border-b border-border">
        <div className="flex items-center gap-3">
          <CreditCard className="size-5 text-emerald-700 dark:text-emerald-400" />
          <h2 className="font-display text-lg text-foreground">Recent Payments</h2>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onViewPayments}
          className="font-mono text-xs text-muted-foreground hover:text-foreground"
        >
          View All
          <ChevronRight className="size-3 ml-1" />
        </Button>
      </header>
      <div className="divide-y divide-border">
        {recentPayments && recentPayments.length > 0 ? (
          recentPayments.map((payment, index) => (
            <PaymentRow
              key={payment.id}
              payment={payment}
              index={index}
            />
          ))
        ) : (
          <EmptyState icon={CreditCard} message="No recent payments" />
        )}
      </div>
    </section>
  );
}

function BillingQuickActions({ onNavigate }) {
  const actions = [
    { icon: Plus, label: 'Create Invoice', path: '/billing/invoices/new' },
    { icon: FileSpreadsheet, label: 'View Claims', path: '/billing/claims' },
    { icon: Receipt, label: 'Payment History', path: '/billing/payments' },
    { icon: CreditCard, label: 'PSP', path: '/billing/psp' },
    { icon: FileSpreadsheet, label: 'NHIS + AR', path: '/billing/nhis' },
    { icon: Shield, label: 'Insurance', path: '/billing/insurance' },
    { icon: Layers, label: 'Catalog', path: '/billing/catalog' },
    { icon: Link2, label: 'NHIS Mappings', path: '/billing/nhis/mappings' },
  ];

  return (
    <section className="bg-card border border-border rounded-2xl p-3 @lg:p-4">
      <h2 className="font-display text-xl text-foreground mb-4">Quick Actions</h2>
      <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-2">
        {actions.map((action) => (
          <QuickActionButton
            key={action.path}
            icon={action.icon}
            label={action.label}
            onClick={() => onNavigate(action.path)}
          />
        ))}
      </div>
    </section>
  );
}

function MetricCard({ title, value, subtitle, icon: Icon, color, index }) {
  const colorClasses = {
    amber: 'bg-primary/10 text-primary',
    emerald: 'bg-[oklch(0.70_0.17_155_/_0.1)] text-emerald-700 dark:text-emerald-400',
    rose: 'bg-destructive/10 text-destructive',
    sky: 'bg-[oklch(0.70_0.15_230_/_0.1)] text-sky-700 dark:text-sky-400',
  };

  return (
    <div
      className={cn(
        "min-w-0 bg-card border border-border rounded-2xl p-3 @3xl:p-4",
        "animate-chronicle-enter"
      )}
      style={{ animationDelay: `${index * 50}ms` }}
    >
      <div className="flex items-center gap-2 mb-1">
        <span className={cn("hidden @md:block p-1.5 rounded-lg", colorClasses[color])}>
          <Icon className="size-4" />
        </span>
        <p className="text-sm font-medium text-muted-foreground">{title}</p>
      </div>
      <p className="font-display text-xl @3xl:text-2xl text-foreground tracking-tight tabular-nums [overflow-wrap:anywhere]">
        {value}
      </p>
      {subtitle && (
        <p className="font-mono text-xs text-muted-foreground mt-1">{subtitle}</p>
      )}
    </div>
  );
}

function QuickStat({ label, value, icon: Icon }) {
  return (
    <div className="flex items-center gap-2 min-w-0 [overflow-wrap:anywhere]">
      <div className="hidden @lg:block">
        <Icon className="size-4 text-muted-foreground" />
      </div>
      <div>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-display text-lg text-foreground">{value}</p>
      </div>
    </div>
  );
}

function InvoiceRow({ invoice, index, onClick }) {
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
      className={cn(
        "w-full px-4 py-3 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-muted/30 cursor-pointer transition-colors",
        "animate-chronicle-enter"
      )}
      style={{ animationDelay: `${(index + 4) * 50}ms` }}
      onClick={onClick}
    >
      <div className="flex items-center justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="font-mono text-xs text-primary [overflow-wrap:anywhere]">
              {invoice.invoice_number}
            </span>
            <span className={cn("text-[10px] px-1.5 py-0.5 rounded", badge.class)}>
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
        <div className="text-right pl-4">
          <p className="font-mono text-sm text-foreground">
            {formatCurrency(invoice.total_amount)}
          </p>
          {invoice.balance_due > 0 && invoice.balance_due !== invoice.total_amount && (
            <p className="font-mono text-xs text-muted-foreground">
              Due: {formatCurrency(invoice.balance_due)}
            </p>
          )}
        </div>
      </div>
    </button>
  );
}

function PaymentRow({ payment, index }) {
  return (
    <article
      className={cn(
        "px-4 py-3 animate-chronicle-enter"
      )}
      style={{ animationDelay: `${(index + 4) * 50}ms` }}
    >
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
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
              {formatPaymentMethod(payment.payment_method)}
            </span>
          </div>
        </div>
        <div className="text-right pl-4">
          <p className="font-mono text-sm text-emerald-700 dark:text-emerald-400">
            +{formatCurrency(payment.amount)}
          </p>
        </div>
      </div>
    </article>
  );
}

function EmptyState({ icon: Icon, message }) {
  return (
    <div className="px-6 py-12 text-center">
      <div className="size-12 rounded-full bg-muted flex items-center justify-center mx-auto mb-3">
        <Icon className="size-6 text-muted-foreground" />
      </div>
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

function QuickActionButton({ icon: Icon, label, onClick }) {
  return (
    <Button
      variant="outline"
      className="h-auto py-3 whitespace-normal flex flex-col items-center gap-2 text-sm hover:border-primary/30"
      onClick={onClick}
    >
      <Icon className="size-5" />
      {label}
    </Button>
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
