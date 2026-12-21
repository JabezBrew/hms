import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import CreditCard from 'lucide-react/dist/esm/icons/credit-card.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import DollarSign from 'lucide-react/dist/esm/icons/dollar-sign.js';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useNavigate } from 'react-router-dom';
import { usePatientInvoices } from '@/features/billing/hooks';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { currentNetworkReadOwnerValue, subscribeNetworkOwner } from '@/lib/api/v2/networkAccessGuard';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

const GHS_CURRENCY_FORMATTER = new Intl.NumberFormat('en-GH', {
  style: 'currency',
  currency: 'GHS',
  minimumFractionDigits: 2,
});

/**
 * InvoiceChronicleCard - Billing summary card for patient chronicle
 *
 * Shows:
 * - Outstanding balance
 * - Number of pending invoices
 * - Quick actions to view invoices or record payment
 */
function sameInvoiceFacts(left, right) {
  return left === right || (Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((value, index) => Array.isArray(value) ? sameInvoiceFacts(value, right[index]) : Object.is(value, right[index])));
}
const copiedFacts = value => Array.isArray(value) ? [...value].sort() : [];

export default function InvoiceChronicleCard({ patientId, className }) {
  const { user, sessionReady, getSessionBudget, getAccessToken } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const networkOwner = useSyncExternalStore(subscribeNetworkOwner, currentNetworkReadOwnerValue, currentNetworkReadOwnerValue);
  const rustV2Mode = isRustV2ApiMode();
  const budget = typeof getSessionBudget === 'function' ? getSessionBudget() : null;
  // Raw authority facts stay in RAM only. Hashes partition queries; they do
  // not establish whether this observer still belongs to the same owner.
  const token = rustV2Mode && typeof getAccessToken === 'function' ? getAccessToken() : null;
  const access = user?.accessContext;
  const capabilities = copiedFacts(user?.adminAccess?.capabilities || user?.admin_access?.capabilities);
  const features = copiedFacts(access?.features), visibility = copiedFacts(access?.patient_visibility);
  const canRead = !rustV2Mode || Boolean(typeof token === 'string' && token.length > 0 && user?.id && user.accessContext?.facility_id && user.accessContext.active_profile
    && sessionReady === true && Number.isFinite(budget?.remaining) && budget.remaining > 0
    && Number.isFinite(budget.localRemaining) && budget.localRemaining > 0 && !budget.checking
    && features.includes('billing') && visibility.includes('demographics')
    && capabilities.includes('billing.view') && capabilities.includes('patient.demographics.view')
    && network?.networkConfirmed === true && network.canRead === true);
  const scope = hashQueryValue(JSON.stringify([requestAuthorizationScope(user, transport), networkOwner]));
  const decision = network?.networkDecision;
  const facts = rustV2Mode ? [user?.id, user?.facilityCode, access?.facility_id, access?.active_profile,
    access?.session_version, access?.permission_version, capabilities, features, visibility, token, transport,
    networkOwner, decision?.classification, decision?.mode, decision?.policy_version, decision?.read_only,
    decision?.access_allowed, patientId, canRead] : null;
  const [lifetime, setLifetime] = useState(() => ({ facts, generation: 0 }));
  const current = sameInvoiceFacts(lifetime.facts, facts);
  useLayoutEffect(() => {
    if (!current) setLifetime(previous => sameInvoiceFacts(previous.facts, facts) ? previous
      : { facts, generation: previous.generation + 1 });
  }, [current, facts]);
  // Conceal and disable before the next observer mounts, including when opaque
  // key hashes collide. The generation is a local lifetime, never permission.
  return <ScopedInvoiceChronicleCard key={rustV2Mode ? lifetime.generation : 'legacy'}
    patientId={patientId} className={className} user={user} rustV2Mode={rustV2Mode} scope={scope} canRead={canRead && (!rustV2Mode || current)} />;
}

function ScopedInvoiceChronicleCard({ patientId, className, user, rustV2Mode, scope, canRead }) {
  const navigate = useNavigate();
  // Partition this optional observer without changing the shared billing hook.
  // The Rust adapter constructs its existing body; these opaque values stay in
  // the query key. A new mount must not reuse an earlier observer's invoices.
  const [observer] = useState(() => crypto.randomUUID());
  const params = rustV2Mode ? { authorization_scope: scope, observer_scope: observer } : {};
  const query = usePatientInvoices(patientId, params, { enabled: canRead });
  if (!canRead) return null; // Disabled queries can still expose retained data.
  const { data: invoicesData, isLoading, error, isFetching, isFetchedAfterMount } = query;
  const confirming = rustV2Mode && (!isFetchedAfterMount || isFetching);
  const invoices = confirming || error ? [] : invoicesData?.results || invoicesData || [];
  const userRole = user?.role || user?.user_type;
  const canManageBilling = ['admin', 'billing'].includes(userRole);

  // Calculate summary
  const summary = invoices.reduce(
    (acc, invoice) => {
      if (invoice.status === 'pending' || invoice.status === 'partially_paid' || invoice.status === 'overdue') {
        acc.outstanding += invoice.balance_due || 0;
        acc.pendingCount += 1;
        if (invoice.status === 'overdue') {
          acc.overdueCount += 1;
        }
      }
      acc.total += invoice.total_amount || 0;
      return acc;
    },
    { outstanding: 0, pendingCount: 0, overdueCount: 0, total: 0 }
  );

  if (isLoading || confirming) {
    return (
      <div className={cn("bg-card border border-border rounded-xl p-4", className)}>
        <Skeleton className="h-6 w-32 mb-3" />
        <Skeleton className="h-8 w-24 mb-2" />
        <Skeleton className="h-4 w-48" />
      </div>
    );
  }

  if (error) {
    return null; // Silently fail - billing info is optional
  }

  // Don't show if no invoices
  if (invoices.length === 0) {
    return (
      <div className={cn(
        "bg-card/50 border border-border rounded-xl p-4",
        className
      )}>
        <div className="flex items-center gap-2 mb-2">
          <CreditCard className="size-4 text-muted-foreground" />
          <span className="font-mono text-xs text-muted-foreground uppercase tracking-wider">
            Billing
          </span>
        </div>
        <p className="text-sm text-muted-foreground">No billing history</p>
      </div>
    );
  }

  const hasOutstanding = summary.outstanding > 0;
  const hasOverdue = summary.overdueCount > 0;

  return (
    <div className={cn(
      "bg-card border rounded-xl p-4 transition-colors",
      hasOverdue ? "border-destructive/50" : hasOutstanding ? "border-primary/30" : "border-border",
      className
    )}>
      {/* Header */}
      <div className="invoice-heading flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <CreditCard className={cn(
            "size-4",
            hasOverdue ? "text-destructive" : hasOutstanding ? "text-primary" : "text-muted-foreground"
          )} />
          <span className="font-mono text-xs text-muted-foreground uppercase tracking-wider">
            Billing
          </span>
        </div>
        {hasOverdue && (
          <span className="badge-chronicle-rose text-[10px] flex items-center gap-1">
            <AlertTriangle className="size-3" />
            Overdue
          </span>
        )}
        {!hasOverdue && hasOutstanding && (
          <span className="badge-chronicle-amber text-[10px] flex items-center gap-1">
            <Clock className="size-3" />
            Pending
          </span>
        )}
        {!hasOutstanding && (
          <span className="badge-chronicle-emerald text-[10px] flex items-center gap-1">
            <CheckCircle className="size-3" />
            Settled
          </span>
        )}
      </div>

      {/* Outstanding Amount */}
      {hasOutstanding ? (
        <div className="mb-3">
          <p className="font-mono text-xs text-muted-foreground mb-1">Outstanding Balance</p>
          <p className={cn(
            "font-display text-2xl tracking-tight",
            hasOverdue ? "text-destructive" : "text-primary"
          )}>
            {formatCurrency(summary.outstanding)}
          </p>
          <p className="font-mono text-xs text-muted-foreground mt-1">
            {summary.pendingCount} invoice{summary.pendingCount !== 1 ? 's' : ''} pending
            {summary.overdueCount > 0 && (
              <span className="text-destructive">
                {' '}({summary.overdueCount} overdue)
              </span>
            )}
          </p>
        </div>
      ) : (
        <div className="mb-3">
          <p className="font-mono text-xs text-muted-foreground mb-1">Total Billed</p>
          <p className="font-display text-2xl tracking-tight text-[oklch(0.70_0.17_155)]">
            {formatCurrency(summary.total)}
          </p>
          <p className="font-mono text-xs text-muted-foreground mt-1">
            All invoices settled
          </p>
        </div>
      )}

      {/* Recent Invoices Preview - prioritize unpaid, exclude drafts */}
      {invoices.length > 0 && (() => {
        // Filter out drafts and cancelled - they shouldn't be shown
        const visibleInvoices = invoices.filter(
          inv => inv.status !== 'draft' && inv.status !== 'cancelled'
        );

        // Separate unpaid vs paid
        const unpaidStatuses = ['pending', 'partially_paid', 'overdue'];
        const unpaidInvoices = visibleInvoices.filter(inv => unpaidStatuses.includes(inv.status));
        const paidInvoices = visibleInvoices.filter(inv => inv.status === 'paid');

        // Show up to 2: prioritize unpaid, fill with paid if needed
        const previewInvoices = [
          ...unpaidInvoices.slice(0, 2),
          ...paidInvoices.slice(0, Math.max(0, 2 - unpaidInvoices.length))
        ].slice(0, 2);

        if (previewInvoices.length === 0) return null;

        return (
          <div className="invoice-preview space-y-2 mb-3">
            {previewInvoices.map((invoice) => (
              canManageBilling ? (
                <button
                  type="button"
                  key={invoice.id}
                  className="flex w-full items-center justify-between text-sm rounded-lg p-2 -mx-2 transition-colors text-left hover:bg-muted/30"
                  onClick={() => navigate(`/billing/invoices/${invoice.id}`)}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="size-3.5 text-muted-foreground flex-shrink-0" />
                    <span className="font-mono text-xs text-primary truncate">
                      {invoice.invoice_number}
                    </span>
                    <StatusBadge status={invoice.status} />
                  </div>
                  <span className="font-mono text-xs text-foreground">
                    {formatCurrency(invoice.status === 'paid' ? invoice.total_amount : invoice.balance_due)}
                  </span>
                </button>
              ) : (
                <div
                  key={invoice.id}
                  className="flex items-center justify-between text-sm rounded-lg p-2 -mx-2 transition-colors"
                >
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="size-3.5 text-muted-foreground flex-shrink-0" />
                  <span className="font-mono text-xs text-primary truncate">
                    {invoice.invoice_number}
                  </span>
                  <StatusBadge status={invoice.status} />
                </div>
                <span className="font-mono text-xs text-foreground">
                  {formatCurrency(invoice.status === 'paid' ? invoice.total_amount : invoice.balance_due)}
                </span>
                </div>
              )
            ))}
          </div>
        );
      })()}

      {/* Actions */}
      {canManageBilling && (
        <div className="invoice-actions flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/billing/invoices?patient=${patientId}`)}
            className="flex-1 font-mono text-xs"
          >
            View All
            <ChevronRight className="size-3 ml-1" />
          </Button>
          {hasOutstanding && (
            <Button
              size="sm"
              onClick={() => navigate(`/billing/invoices/${invoices.find(i => i.balance_due > 0)?.id}`)}
              className="font-mono text-xs"
            >
              <DollarSign className="size-3 mr-1" />
              Pay
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }) {
  const statusMap = {
    draft: { class: 'bg-muted text-muted-foreground', label: 'Draft' },
    pending: { class: 'bg-primary/10 text-primary', label: 'Due' },
    partially_paid: { class: 'bg-[oklch(0.70_0.15_230_/_0.1)] text-[oklch(0.70_0.15_230)]', label: 'Partial' },
    paid: { class: 'bg-[oklch(0.70_0.17_155_/_0.1)] text-[oklch(0.70_0.17_155)]', label: 'Paid' },
    overdue: { class: 'bg-destructive/10 text-destructive', label: 'Overdue' },
    cancelled: { class: 'bg-muted text-muted-foreground', label: 'Void' },
  };

  const badge = statusMap[status] || { class: 'bg-muted text-muted-foreground', label: status };

  return (
    <span className={cn("text-[9px] px-1.5 py-0.5 rounded uppercase", badge.class)}>
      {badge.label}
    </span>
  );
}

function formatCurrency(amount) {
  return GHS_CURRENCY_FORMATTER.format(amount || 0);
}
