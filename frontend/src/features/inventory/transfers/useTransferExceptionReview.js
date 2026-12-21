import { useEffect, useRef, useState } from 'react';
import { getNonAuditWriteUncertaintySnapshot, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { same } from '../catalog/model';
import { readReturnCredential, readStockTransferException, writeStockTransferException } from './exceptionApi';
import { prepareIsolation, prepareSourceReturn } from './exceptionModel';

const unknown = 'The result may have been recorded. Check the original transfer action.';
const stale = 'The transfer changed or current access expired. Refresh it and review again.';
const confirmation = 'Confirm current credentials and reopen this review before releasing stock.';

export function useTransferExceptionReview({ row, scope, onRecorded, onReadState }) {
  const capture = useScopedNotifications(scope);
  const operation = useRef(null);
  const [state, setState] = useState({ phase: 'loading' });
  const [, tick] = useState(0);

  useEffect(() => {
    const controller = new AbortController(), lease = capture();
    operation.current = controller;
    const current = () => !controller.signal.aborted && operation.current === controller && lease.isCurrent();
    const load = async () => {
      try {
        if (!current()) return;
        const review = await readStockTransferException(row, controller.signal);
        let proof = null;
        if (review.reason === 'quantity_discrepancy' && !review.recorded_by_current_actor
          && review.lots.some(lot => lot.isolated_at_source > 0 && !lot.source_return_released && lot.expires_on)) {
          proof = await readReturnCredential(controller.signal);
        }
        if (current()) setState({ phase: 'ready', review, proof, lease });
      } catch {
        if (current()) setState({ phase: 'failed', message: stale });
        else if (!controller.signal.aborted) onReadState?.();
      } finally {
        if (operation.current === controller) operation.current = null;
      }
    };
    void load();
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [row, capture, onReadState]);

  const remaining = state.proof?.remaining() || 0;
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => tick(value => value + 1), Math.min(remaining, 60000));
    return () => clearTimeout(timer);
  }, [remaining]);

  const submit = async ({ reason, drafts, allocation, count }) => {
    const barrier = getNonAuditWriteUncertaintySnapshot();
    if (operation.current || state.phase !== 'ready' || barrier.unavailable || barrier.entries.length) return;
    const lease = capture();
    if (!lease.isCurrent() || !state.lease.isCurrent()) { onReadState?.(); return; }
    const release = state.review.reason !== null;
    const expectedDay = state.proof?.currentDay();
    let body;
    try {
      const uuid = crypto.randomUUID();
      body = release ? prepareSourceReturn(state.review, allocation, count, expectedDay, uuid)
        : prepareIsolation(state.review, reason, drafts, uuid);
    } catch {
      setState(old => ({ ...old, message: release ? confirmation : 'Account for every dispatched unit in each lot.' }));
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    controller.submitting = true;
    setState({ phase: 'submitting' });
    const current = () => operation.current === controller && !controller.signal.aborted && lease.isCurrent();
    let sent = false, response;
    try {
      const [currentReview, proof] = await Promise.all([
        readStockTransferException(row, controller.signal),
        release ? readReturnCredential(controller.signal) : null,
      ]);
      if (!current()) return;
      if (!same(state.review, currentReview)) throw new Error(stale);
      if (release) {
        const day = proof?.currentDay();
        if (!day || day !== expectedDay || !state.proof?.currentDay()) throw new Error(confirmation);
        prepareSourceReturn(currentReview, allocation, count, day, body.client_request_id);
      }
      const command = { transferId: row.id, kind: release ? 'verified_source_return_released' : 'isolation_recorded', body };
      sent = true;
      const result = await writeStockTransferException(command, controller.signal);
      response = result.response;
      if (!current()) {
        markWriteResponseUncertain(response);
        if (!controller.signal.aborted) onReadState?.();
        return;
      }
      setState({ phase: 'recorded', receipt: result.receipt, lease });
      onRecorded(result.receipt, row);
    } catch (error) {
      if (!current()) { if (!controller.signal.aborted) onReadState?.(); return; }
      const code = String(error.data?.error?.code || '');
      const uncertain = sent && (Boolean(response) || error.status === 0 || error.status >= 500 || code.endsWith('_unconfirmed'));
      setState({ phase: 'failed', message: uncertain ? unknown : error.message === confirmation ? confirmation : stale });
    } finally {
      if (operation.current === controller) {
        const expired = !lease.isCurrent();
        operation.current = null;
        if (expired && !controller.signal.aborted) {
          setState(value => value.phase === 'submitting' ? { phase: 'failed', message: sent ? unknown : stale } : value);
        }
      }
    }
  };
  return { state, submit, pending: state.phase === 'submitting', dismissalLocked: () => operation.current?.submitting === true };
}
