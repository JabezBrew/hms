import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { billingApi } from '@/features/billing/api';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview } from '@/lib/api/v2/writeUncertainty';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { usePaymentCommandRecovery } from '../hooks/usePaymentCommandRecovery';

export function InvoicePaymentRecovery({ invoiceId, onRecovered }) {
  const recovery = usePaymentCommandRecovery(invoiceId);
  return <PaymentCommandRecovery invoiceId={invoiceId} recovery={recovery} onRecovered={onRecovered} />;
}

export function PaymentCommandRecovery({ invoiceId, recovery, attempt, isRecording, onRetry, onRecovered }) {
  const { candidate, actorId, scope, checking, unavailable } = recovery;
  if (!candidate) {
    if (checking) return <p role="status" className="text-sm">Looking up the original payment request…</p>;
    if (unavailable) return <p role="alert" className="text-sm">Payment recovery is unavailable.</p>;
    return attempt ? <p role="status" className="text-sm">The payment could not be confirmed. Review the original request before recording another payment.</p> : null;
  }

  return (
    <PaymentCommandReview
      key={`${scope}:${candidate.entryId}`}
      invoiceId={invoiceId}
      candidate={candidate}
      actorId={actorId}
      retryAllowed={candidate.requestId === attempt?.data.client_request_id && actorId === attempt?.actorId}
      isRecording={isRecording}
      onRetry={onRetry}
      onRecovered={onRecovered}
    />
  );
}

function PaymentCommandReview({ invoiceId, candidate, actorId, retryAllowed, isRecording, onRetry, onRecovered }) {
  const captureScope = useScopedNotifications(hashQueryValue(invoiceId));
  const operation = useRef(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState(null);
  useLayoutEffect(() => () => operation.current?.abort(), []);

  async function review(acknowledge = false) {
    if (operation.current || isRecording || currentNetworkPrincipal()?.id !== actorId) return;
    const lease = captureScope();
    if (!lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    const current = () => !controller.signal.aborted && lease.isCurrent();
    setPending(true);
    setError(null);
    setMissing(false);
    try {
      if (acknowledge) {
        await acknowledgeWriteReview(candidate.entryId, currentNetworkPrincipal());
        if (current()) onRecovered();
      } else {
        setSaved(null);
        const receipt = await billingApi.getRecordedPaymentCommand(invoiceId, candidate, { actorId, signal: controller.signal });
        if (current()) setSaved(receipt.result);
      }
    } catch (failure) {
      if (current()) {
        const notFound = !acknowledge && failure.status === 404 && failure.data?.error?.code === 'payment_command_not_found';
        setMissing(notFound);
        setError(notFound ? 'No saved result was found for this request.'
          : acknowledge ? 'The review could not be acknowledged. Check the original payment again.'
            : 'The original payment could not be confirmed.');
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const busy = pending || isRecording;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Payment requiring review">
      {saved ? <p role="status" className="text-sm">Original payment posting confirmed. Receipt {saved.receipt_number}.</p>
        : <p className="text-sm">The payment could not be confirmed.</p>}
      {error ? <p role="alert" className="text-sm text-muted-foreground">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => review()}>
          {pending ? 'Checking…' : 'Check original payment'}
        </Button>
        {saved ? <Button type="button" disabled={busy} onClick={() => review(true)}>Acknowledge payment</Button> : null}
        {retryAllowed && missing ? (
          <Button type="button" disabled={busy} onClick={() => { setMissing(false); setError(null); onRetry(); }}>
            Retry original payment
          </Button>
        ) : null}
      </div>
    </section>
  );
}
