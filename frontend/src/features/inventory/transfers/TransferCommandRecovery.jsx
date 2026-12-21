import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, assertWriteRecoveryReadCurrent, getNonAuditWriteUncertaintySnapshot, stockTransferCommandRecoveryCandidate, stockTransferExceptionCommandRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { readStockTransferReceipt } from './commandApi';
import { TransferCommandReceipt } from './TransferCommandReview';
import { readStockTransferExceptionReceipt } from './exceptionApi';
import { TransferExceptionReceipt } from './TransferExceptionReceipt';

export function TransferCommandRecovery({ scope, onRecorded, exception = false }) {
  const capture = useScopedNotifications(scope);
  const operation = useRef(null);
  const [state, setState] = useState({ phase: 'idle' });
  useEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
  }, []);

  const find = async () => {
    if (operation.current) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ phase: 'finding' });
    const current = () => operation.current === controller && !controller.signal.aborted && lease.isCurrent();
    try {
      const candidate = await (exception ? stockTransferExceptionCommandRecoveryCandidate() : stockTransferCommandRecoveryCandidate());
      if (!current()) return;
      if (!candidate) throw new Error('Original transfer command unavailable');
      const read = exception ? readStockTransferExceptionReceipt : readStockTransferReceipt;
      const result = await read(candidate.requestId, controller.signal);
      if (!current()) return;
      assertWriteRecoveryReadCurrent(result.response);
      if (!getNonAuditWriteUncertaintySnapshot().entries.some(entry => entry.id === candidate.reviewId && entry.reviewed)) throw new Error('Transfer receipt differs from the original action');
      setState({ phase: 'review', ...result, reviewId: candidate.reviewId, lease });
      onRecorded(result.receipt);
    } catch {
      if (current()) setState({ phase: 'error', message: 'The original transfer action could not be confirmed. The recovery notice remains open.' });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  };

  const acknowledge = async () => {
    if (operation.current || state.phase !== 'review' || !state.lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    const current = () => operation.current === controller && state.lease.isCurrent();
    try {
      assertWriteRecoveryReadCurrent(state.response);
      await acknowledgeWriteReview(state.reviewId, currentNetworkPrincipal());
    } catch {
      if (current()) setState({ phase: 'error', message: 'Current access changed. Check the original transfer action again.' });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  };

  return <section aria-label="Transfer recovery" className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
    <h2 className="font-semibold">Review an unconfirmed transfer action</h2>
    {state.phase === 'review' && state.lease.isCurrent() && <>
      {exception ? <TransferExceptionReceipt receipt={state.receipt} /> : <TransferCommandReceipt receipt={state.receipt} />}
      <div><Button type="button" onClick={acknowledge}>Acknowledge original transfer action</Button></div>
    </>}
    {state.phase === 'error' && <p role="alert">{state.message}</p>}
    {state.phase !== 'review' && <div><Button type="button" variant="outline" disabled={state.phase === 'finding'} onClick={find}>{state.phase === 'finding' ? 'Checking original action…' : 'Find original transfer action'}</Button></div>}
  </section>;
}
