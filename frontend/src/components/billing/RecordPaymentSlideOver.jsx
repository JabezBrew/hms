/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import X from 'lucide-react/dist/esm/icons/x.js';
import CreditCard from 'lucide-react/dist/esm/icons/credit-card.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import DollarSign from 'lucide-react/dist/esm/icons/dollar-sign.js';
import Receipt from 'lucide-react/dist/esm/icons/receipt.js';
import Smartphone from 'lucide-react/dist/esm/icons/smartphone.js';
import ExternalLink from 'lucide-react/dist/esm/icons/external-link.js';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import {
  useActiveFacilityBillingSettings,
  useCurrentCashSession,
  useOwnedOpenCashSessions,
  useOpenCashSession,
  useRecordPayment,
  useCreatePaymentIntent,
} from '@/features/billing/hooks';
import { CashDrawerSelect } from '@/features/billing/components/CashDrawerSelect';
import { OpenCashDrawerForm } from '@/features/billing/components/OpenCashDrawerForm';
import { PaymentCommandRecovery } from '@/features/billing/components/PaymentCommandRecovery';
import { usePaymentCommandRecovery } from '@/features/billing/hooks/usePaymentCommandRecovery';
import { paymentOutcomeUnconfirmed } from '@/features/billing/paymentCommand';
import { toast } from 'sonner';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

const GHS_CURRENCY_FORMATTER = new Intl.NumberFormat('en-GH', {
  style: 'currency',
  currency: 'GHS',
  minimumFractionDigits: 2,
});

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'mobile_money', label: 'Mobile Money' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'credit_card', label: 'Credit Card' },
  { value: 'debit_card', label: 'Debit Card' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
];
const V2_PAYMENT_METHODS = [
  ...PAYMENT_METHODS.slice(0, 3),
  { value: 'card', label: 'Card' },
];

function requiresPatientShare(invoice) {
  return isRustV2ApiMode() && Boolean(invoice?.admission_case_id || invoice?.encounter_id || invoice?.visit_id);
}

function getInitialPaymentForm(invoice) {
  return {
    amount: requiresPatientShare(invoice) ? '' : invoice?.balance_due?.toString() || '',
    payment_method: 'cash',
    reference_number: '',
    notes: '',
  };
}

function getPaymentFormKey(invoice) {
  if (!invoice) return 'closed';
  return `${invoice.id}:${invoice.balance_due ?? ''}:${invoice.patient_phone ?? ''}`;
}

function formatGhsCurrency(amount) {
  return GHS_CURRENCY_FORMATTER.format(amount || 0);
}

/**
 * RecordPaymentSlideOver - Slide-over panel for recording invoice payments
 *
 * Features:
 * - Slides in from right without backdrop
 * - Payment amount with validation
 * - Payment method selection
 * - Optional reference number
 * - Optional receipt generation
 */
export default function RecordPaymentSlideOver({
  open,
  onClose,
  invoice,
  onRefreshInvoice,
}) {
  return (
    <div
      className={cn(
        'fixed inset-y-0 right-0 z-[100] w-full lg:w-[480px] bg-background border-l border-border',
        'transform transition-transform duration-300 ease-in-out',
        'flex flex-col shadow-2xl',
        open ? 'translate-x-0' : 'translate-x-full'
      )}
    >
      {open && invoice ? (
        <RecordPaymentSlideOverContent
          key={getPaymentFormKey(invoice)}
          invoice={invoice}
          onClose={onClose}
          onRefreshInvoice={onRefreshInvoice}
        />
      ) : null}
    </div>
  );
}

function RecordPaymentHeader({ invoice, isRecording, onClose }) {
  return (
    <header className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-[oklch(0.70_0.17_155_/_0.1)]">
          <CreditCard className="size-5 text-[oklch(0.70_0.17_155)]" />
        </div>
        <div>
          <h2 className="font-display text-xl text-foreground">Record Payment</h2>
          <p className="font-mono text-xs text-muted-foreground">
            {invoice?.invoice_number}
          </p>
        </div>
      </div>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Close payment"
        disabled={isRecording}
        onClick={onClose}
        className="font-mono text-xs"
      >
        <X className="size-4" />
      </Button>
    </header>
  );
}

function CashSessionRequiredPanel({
  isOpening,
  openingFloat,
  onOpeningFloatChange,
  onOpenSession,
}) {
  return (
    <div className="mb-6 rounded-xl border border-border bg-muted/20 p-4">
      <p className="text-sm text-foreground mb-4">
        Open a cash session to record payments.
      </p>
      <div className="flex items-end gap-2">
        <div className="flex-1 space-y-2">
          <Label htmlFor="opening_float" className="font-mono text-xs uppercase tracking-wider">
            Opening Float (GHS)
          </Label>
          <Input
            id="opening_float"
            type="number"
            step="0.01"
            min="0"
            value={openingFloat}
            onChange={(e) => onOpeningFloatChange(e.target.value)}
            className="font-mono"
          />
        </div>
        <Button
          type="button"
          className="font-mono text-xs"
          disabled={isOpening}
          onClick={onOpenSession}
        >
          Open Session
        </Button>
      </div>
    </div>
  );
}

function PaymentCashDrawer({ cashSessions, sessions, selectedId, onSelect, isRecording }) {
  if (cashSessions.isPending) {
    return <p role="status" className="text-sm text-muted-foreground">Loading your cash sessions…</p>;
  }
  if (cashSessions.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-destructive">Your cash sessions could not be loaded.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => cashSessions.refetch()}>Retry</Button>
      </div>
    );
  }
  if (!sessions.length && !cashSessions.hasNextPage) {
    return (
      <div className="space-y-3 rounded-xl border border-border p-4">
        <p className="text-sm text-foreground">Open a cash session to record cash payments.</p>
        <OpenCashDrawerForm key={cashSessions.scope} onOpened={onSelect} />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <CashDrawerSelect
        items={sessions.map((session) => ({ id: session.id, label: session.drawer_code }))}
        selectedId={selectedId}
        onSelect={onSelect}
        disabled={isRecording || !sessions.length}
      />
      {cashSessions.hasNextPage && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isRecording || cashSessions.isFetchingNextPage}
          onClick={() => cashSessions.fetchNextPage()}
        >
          {cashSessions.isFetchingNextPage ? 'Loading…' : 'Load more cash sessions'}
        </Button>
      )}
    </div>
  );
}

function MobileMoneyCollectionPanel({
  hasPendingIntent,
  intent,
  isPending,
  mobileNumber,
  onCreateIntent,
  onMobileNumberChange,
  onRefreshInvoice,
}) {
  return (
    <div className="mb-6 rounded-xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-[oklch(0.70_0.15_230_/_0.1)]">
            <Smartphone className="size-5 text-[oklch(0.70_0.15_230)]" />
          </div>
          <div>
            <p className="font-mono text-xs text-muted-foreground uppercase tracking-wider">
              Hubtel Collection
            </p>
            <p className="text-sm text-foreground">
              Send a MoMo prompt and auto-post payment on confirmation.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="font-mono text-xs"
          disabled={isPending || hasPendingIntent}
          onClick={onCreateIntent}
        >
          {isPending ? (
            <>
              <LoadingSpinner className="size-4 mr-2" />
              Sending…
            </>
          ) : (
            'Send Prompt'
          )}
        </Button>
      </div>

      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="momo_number" className="font-mono text-xs uppercase tracking-wider">
            Mobile Number
          </Label>
          <Input
            id="momo_number"
            value={mobileNumber}
            onChange={(e) => onMobileNumberChange(e.target.value)}
            placeholder="e.g., 0240000000"
            className="font-mono"
          />
          <p className="text-xs text-muted-foreground">
            Use the payer’s MoMo number (MTN/Telecel/AT).
          </p>
        </div>
        <div className="rounded-xl bg-muted/20 border border-border/50 p-3">
          <p className="font-mono text-[10px] text-muted-foreground uppercase tracking-wider mb-1">
            Status
          </p>
          {intent ? (
            <>
              <p className="font-mono text-xs text-foreground">
                {intent.status}
              </p>
              <p className="font-mono text-xs text-muted-foreground mt-2">
                Ref: {intent.provider_reference || '—'}
              </p>
              {intent.checkout_url && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="font-mono text-xs"
                    onClick={() => window.open(intent.checkout_url, '_blank', 'noopener,noreferrer')}
                  >
                    <ExternalLink className="size-4 mr-2" />
                    Open Checkout
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="font-mono text-xs"
                    onClick={() => onRefreshInvoice?.()}
                  >
                    Refresh Invoice
                  </Button>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Not started
            </p>
          )}
        </div>
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        If you have no connectivity, skip Hubtel and record Mobile Money manually with the transaction reference.
      </p>
    </div>
  );
}

function ManualMobileMoneyNotice() {
  return (
    <div className="mb-6 rounded-xl border border-border bg-muted/30 p-4">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-lg bg-[oklch(0.70_0.15_230_/_0.1)]">
          <Smartphone className="size-5 text-[oklch(0.70_0.15_230)]" />
        </div>
        <div>
          <p className="font-mono text-xs text-muted-foreground uppercase tracking-wider">
            Rust V2 manual Mobile Money
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Hubtel payment prompts are not available in Rust V2 mode yet. Record the Mobile Money payment manually with the transaction reference.
          </p>
        </div>
      </div>
    </div>
  );
}

function InvoiceSummary({ invoice }) {
  return (
    <div className="bg-muted/30 rounded-xl p-4 mb-6">
      <div className="flex items-center gap-2 mb-3">
        <DollarSign className="size-4 text-muted-foreground" />
        <span className="font-mono text-xs text-muted-foreground uppercase tracking-wider">
          Invoice Summary
        </span>
      </div>
      <div className="space-y-2">
        <div className="flex justify-between">
          <span className="text-sm text-muted-foreground">Total Amount</span>
          <span className="font-mono text-sm text-foreground">
            {formatGhsCurrency(invoice?.total_amount)}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-sm text-muted-foreground">Amount Paid</span>
          <span className="font-mono text-sm text-[oklch(0.70_0.17_155)]">
            {formatGhsCurrency(invoice?.amount_paid)}
          </span>
        </div>
        <div className="flex justify-between pt-2 border-t border-border">
          <span className="text-sm font-medium text-foreground">{requiresPatientShare(invoice) ? 'Invoice balance' : 'Balance Due'}</span>
          <span className="font-mono text-lg font-medium text-primary">
            {formatGhsCurrency(invoice?.balance_due)}
          </span>
        </div>
      </div>
    </div>
  );
}

function PaymentAmountField({ error, invoice, value, onChange }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="amount" className="font-mono text-xs uppercase tracking-wider">
        Payment Amount <span className="text-destructive">*</span>
      </Label>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground font-mono text-sm">
          GHS
        </span>
        <Input
          id="amount"
          type="number"
          step="0.01"
          min="0"
          max={invoice?.balance_due || 0}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            'pl-12 font-mono',
            error && 'border-destructive'
          )}
          placeholder="0.00"
        />
      </div>
      {error && (
        <p className="text-xs text-destructive">{error}</p>
      )}
      {requiresPatientShare(invoice) ? (
        <p className="text-sm text-muted-foreground">Enter only the verified patient share. The invoice may include insurer charges.</p>
      ) : (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange(invoice?.balance_due?.toString() || '')}
            className="font-mono text-xs"
          >
            Full Amount
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange(((invoice?.balance_due || 0) / 2).toFixed(2))}
            className="font-mono text-xs"
          >
            50%
          </Button>
        </div>
      )}
    </div>
  );
}

function PaymentMethodField({ error, methods, value, onChange }) {
  return (
    <div className="space-y-2">
      <Label className="font-mono text-xs uppercase tracking-wider">
        Payment Method <span className="text-destructive">*</span>
      </Label>
      <Select
        value={value}
        onValueChange={onChange}
      >
        <SelectTrigger className={cn(error && 'border-destructive')}>
          <SelectValue placeholder="Select method" />
        </SelectTrigger>
        <SelectContent className="z-[200]">
          {methods.map((method) => (
            <SelectItem key={method.value} value={method.value} className="font-mono text-sm">
              {method.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error && (
        <p className="text-xs text-destructive">{error}</p>
      )}
    </div>
  );
}

function ReferenceNumberField({ value, onChange }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="reference_number" className="font-mono text-xs uppercase tracking-wider">
        Reference Number
      </Label>
      <Input
        id="reference_number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g., Transaction ID, Check #"
        className="font-mono"
      />
      <p className="text-xs text-muted-foreground">
        Card transaction ID, mobile money reference, or check number
      </p>
    </div>
  );
}

function PaymentNotesField({ value, onChange }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="notes" className="font-mono text-xs uppercase tracking-wider">
        Notes
      </Label>
      <Textarea
        id="notes"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Any additional notes..."
        rows={3}
      />
    </div>
  );
}

function GenerateReceiptField({ checked, onCheckedChange }) {
  return (
    <div className="flex items-center gap-3 p-3 bg-muted/30 rounded-lg">
      <Checkbox
        id="generate_receipt"
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
      <div className="flex-1">
        <Label htmlFor="generate_receipt" className="text-sm font-medium cursor-pointer">
          Generate Receipt
        </Label>
        <p className="text-xs text-muted-foreground">
          Automatically create a payment receipt
        </p>
      </div>
      <Receipt className="size-5 text-muted-foreground" />
    </div>
  );
}

function PaymentFormFields({
  cashDrawer,
  errors,
  formData,
  generateReceipt,
  invoice,
  legacyExtras,
  methods,
  onFieldChange,
  onGenerateReceiptChange,
}) {
  return (
    <>
      <PaymentAmountField
        error={errors.amount}
        invoice={invoice}
        value={formData.amount}
        onChange={(value) => onFieldChange('amount', value)}
      />

      <PaymentMethodField
        error={errors.payment_method}
        methods={methods}
        value={formData.payment_method}
        onChange={(value) => onFieldChange('payment_method', value)}
      />

      {cashDrawer}

      {legacyExtras ? (
        <>
          <ReferenceNumberField
            value={formData.reference_number}
            onChange={(value) => onFieldChange('reference_number', value)}
          />
          <PaymentNotesField
            value={formData.notes}
            onChange={(value) => onFieldChange('notes', value)}
          />
          <GenerateReceiptField
            checked={generateReceipt}
            onCheckedChange={onGenerateReceiptChange}
          />
        </>
      ) : null}
    </>
  );
}

function RecordPaymentFooter({
  cannotRecord,
  hasPendingIntent,
  isPaymentIntentPending,
  isRecording,
  onClose,
  onSubmit,
}) {
  return (
    <footer className="border-t border-border bg-card px-6 py-4 flex items-center justify-between">
      <Button
        variant="outline"
        onClick={onClose}
        disabled={isRecording || isPaymentIntentPending}
        className="font-mono text-xs"
      >
        Cancel
      </Button>
      <Button
        onClick={onSubmit}
        disabled={cannotRecord || isRecording || isPaymentIntentPending || hasPendingIntent}
        className="font-mono text-xs bg-[oklch(0.70_0.17_155)] hover:bg-[oklch(0.65_0.17_155)]"
      >
        {isRecording ? (
          <>
            <LoadingSpinner className="size-4 mr-2" />
            Recording…
          </>
        ) : hasPendingIntent ? (
          <>
            <LoadingSpinner className="size-4 mr-2" />
            Awaiting Confirmation
          </>
        ) : (
          <>
            <CreditCard className="size-4 mr-2" />
            Record Payment (Manual)
          </>
        )}
      </Button>
    </footer>
  );
}

function RecordPaymentSlideOverContent({
  invoice,
  onClose,
  onRefreshInvoice,
}) {
  const recordPaymentMutation = useRecordPayment();
  const openCashSessionMutation = useOpenCashSession();
  const createPaymentIntentMutation = useCreatePaymentIntent();
  const rustV2 = isRustV2ApiMode();
  const captureScope = useScopedNotifications(hashQueryValue(invoice.id));
  const recovery = usePaymentCommandRecovery(invoice.id, rustV2);
  const submitting = useRef(false);
  const { data: settingsRows } = useActiveFacilityBillingSettings({ enabled: !rustV2 });
  const { data: currentSessionData } = useCurrentCashSession({ enabled: !rustV2 });
  const billingSettings = Array.isArray(settingsRows) ? settingsRows[0] : null;
  const cashControlEnabled = !!billingSettings?.cash_control_enabled;
  const currentSession = currentSessionData?.session || null;

  // Form state
  const [formData, setFormData] = useState(() => getInitialPaymentForm(invoice));
  const [mobileNumber, setMobileNumber] = useState(() => invoice.patient_phone || '');
  const [intent, setIntent] = useState(null);
  const [generateReceipt, setGenerateReceipt] = useState(true);
  const [openingFloat, setOpeningFloat] = useState('0.00');
  const [errors, setErrors] = useState({});
  const [unconfirmed, setUnconfirmed] = useState(null);
  const [drawerSelection, setDrawerSelection] = useState(null);
  const isV2Cash = rustV2 && formData.payment_method === 'cash';
  const cashSessions = useOwnedOpenCashSessions({ enabled: isV2Cash });
  const currency = invoice.currency || 'GHS';
  const eligibleSessions = cashSessions.sessions.filter((session) => session.currency === currency);
  const selectedSession = cashSessions.isSuccess && drawerSelection && drawerSelection.scope === cashSessions.scope
    ? eligibleSessions.find((session) => session.id === drawerSelection.id)
    : null;
  const missingLegacyCashSession = !rustV2 && cashControlEnabled && !currentSession;
  const needsPaymentReview = Boolean(unconfirmed || recovery.candidate || recovery.checking || recovery.unavailable);
  const cannotRecord = needsPaymentReview || missingLegacyCashSession || (isV2Cash && !selectedSession);
  const paymentIntentsAvailable = !rustV2;
  const paymentIntentPending = paymentIntentsAvailable && createPaymentIntentMutation.isPending;
  const hasPendingIntent = paymentIntentsAvailable && !!intent && intent.status === 'pending';

  const handleChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: null }));
    }
  };

  const validate = () => {
    const newErrors = {};

    if (!formData.amount || parseFloat(formData.amount) <= 0
      || (rustV2 && !/^\d+(?:\.\d{1,2})?$/.test(formData.amount))) {
      newErrors.amount = 'Please enter a valid amount';
    } else if (parseFloat(formData.amount) > (invoice?.balance_due || 0)) {
      newErrors.amount = 'Amount cannot exceed balance due';
    }

    if (!formData.payment_method) {
      newErrors.payment_method = 'Please select a payment method';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (cannotRecord || recordPaymentMutation.isPending || paymentIntentPending || hasPendingIntent) return;
    if (!validate()) return;

    const actorId = rustV2 ? currentNetworkPrincipal()?.id : null;
    if (rustV2 && !actorId) return;
    const common = { amount: parseFloat(formData.amount), payment_method: formData.payment_method };
    const request = rustV2 ? {
      invoiceId: invoice.id,
      actorId,
      data: {
        ...common,
        client_request_id: crypto.randomUUID(),
        ...(isV2Cash ? { cash_session_id: selectedSession.id } : {}),
      },
    } : {
      invoiceId: invoice.id,
      data: {
        ...common,
        reference_number: formData.reference_number || null,
        notes: formData.notes || null,
        generate_receipt: generateReceipt,
      },
    };
    await postPayment(request);
  };

  async function postPayment(request, isRetry = false) {
    if (submitting.current) return;
    const lease = captureScope();
    if (rustV2 && (!lease.isCurrent() || currentNetworkPrincipal()?.id !== request.actorId)) return;
    submitting.current = true;
    try {
      const payment = await recordPaymentMutation.mutateAsync(request);
      if (rustV2 && !lease.isCurrent()) return;
      if (rustV2 && payment?.status === 'void') {
        toast.info('The original payment was recorded and has since been voided.');
      } else {
        toast.success('Payment recorded successfully');
      }
      onClose();
    } catch (err) {
      if (rustV2 && !lease.isCurrent()) return;
      if (rustV2 && (isRetry || paymentOutcomeUnconfirmed(err))) {
        setUnconfirmed(request);
      } else {
        toast.error(err.message || 'Failed to record payment');
      }
    } finally {
      submitting.current = false;
    }
  }

  function closePayment() {
    if (!submitting.current) onClose();
  }

  function finishPaymentReview() {
    closePayment();
    onRefreshInvoice();
  }

  const handleCreateIntent = async () => {
    if (!validate()) return;
    if (!mobileNumber) {
      toast.error('Enter a mobile number for Mobile Money collection');
      return;
    }
    if (cashControlEnabled && !currentSession) {
      toast.error('Open a cash session before initiating collection');
      return;
    }

    try {
      const created = await createPaymentIntentMutation.mutateAsync({
        invoice_id: invoice.id,
        amount: parseFloat(formData.amount),
        payment_method: formData.payment_method,
        mobile_number: mobileNumber,
      });

      setIntent(created);
      toast.success('MoMo prompt initiated. Await confirmation.');
    } catch (err) {
      toast.error(err.message || 'Failed to initiate Mobile Money collection');
    }
  };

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
    <>
      <RecordPaymentHeader invoice={invoice} isRecording={recordPaymentMutation.isPending} onClose={closePayment} />

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {missingLegacyCashSession && (
          <CashSessionRequiredPanel
            isOpening={openCashSessionMutation.isPending}
            openingFloat={openingFloat}
            onOpeningFloatChange={setOpeningFloat}
            onOpenSession={handleOpenCashSession}
          />
        )}

        {formData.payment_method === 'mobile_money' && paymentIntentsAvailable && (
          <MobileMoneyCollectionPanel
            hasPendingIntent={hasPendingIntent}
            intent={intent}
            isPending={paymentIntentPending}
            mobileNumber={mobileNumber}
            onCreateIntent={handleCreateIntent}
            onMobileNumberChange={setMobileNumber}
            onRefreshInvoice={onRefreshInvoice}
          />
        )}

        {formData.payment_method === 'mobile_money' && !paymentIntentsAvailable && (
          <ManualMobileMoneyNotice />
        )}

        <InvoiceSummary invoice={invoice} />

        {/* Form */}
        {needsPaymentReview ? (
          <PaymentCommandRecovery
            invoiceId={invoice.id}
            recovery={recovery}
            attempt={unconfirmed}
            isRecording={recordPaymentMutation.isPending}
            onRetry={() => { if (unconfirmed) void postPayment(unconfirmed, true); }}
            onRecovered={finishPaymentReview}
          />
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <PaymentFormFields
              cashDrawer={isV2Cash ? (
                <PaymentCashDrawer
                  cashSessions={cashSessions}
                  sessions={eligibleSessions}
                  selectedId={selectedSession?.id ?? null}
                  onSelect={(id) => setDrawerSelection({ id, scope: cashSessions.scope })}
                  isRecording={recordPaymentMutation.isPending}
                />
              ) : null}
              errors={errors}
              formData={formData}
              generateReceipt={generateReceipt}
              invoice={invoice}
              legacyExtras={!rustV2}
              methods={rustV2 ? V2_PAYMENT_METHODS : PAYMENT_METHODS}
              onFieldChange={handleChange}
              onGenerateReceiptChange={setGenerateReceipt}
            />
          </form>
        )}
      </div>

      <RecordPaymentFooter
        cannotRecord={cannotRecord}
        hasPendingIntent={hasPendingIntent}
        isPaymentIntentPending={paymentIntentPending}
        isRecording={recordPaymentMutation.isPending}
        onClose={closePayment}
        onSubmit={handleSubmit}
      />
    </>
  );
}
