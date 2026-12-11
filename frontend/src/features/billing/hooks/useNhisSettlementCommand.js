import { useLayoutEffect, useRef, useState } from 'react';
import { nhisSettlementApi } from '../api/nhisSettlement';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';

const initial = { pending: false, receipt: null, unknown: false, error: null };
const errors = {
  nhis_remittance_review_changed: 'A claim balance changed. Reload the batch and review the payment again.',
  nhis_remittance_batch_ineligible: 'The batch cannot receive this payment. Reload its current status.',
  nhis_remittance_claim_ineligible: 'A selected claim cannot receive this payment. Reload the batch.',
  nhis_remittance_reference_used: 'This remittance reference already exists. Check the recorded payments.',
  nhis_remittance_request_conflict: 'This request was already used for a different payment. Check the original result.',
  nhis_submission_batch_ineligible: 'This batch cannot record a submission. Reload its current status.',
  nhis_submission_review_changed: 'The export record changed. Reload the batch and review it again.',
  nhis_submission_reference_used: 'This submission reference already exists. Check the recorded submissions.',
  nhis_submission_request_conflict: 'This request was already used for a different submission. Check the original result.',
  write_review_required: 'Review the previous NHIS change before posting another.',
};

export function useNhisSettlementCommand(access, onRecorded) {
  const [state, setState] = useState(initial);
  const operation = useRef(null);
  const capture = useScopedNotifications(access.scope);
  useLayoutEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
  }, [access.scope]);

  async function record(kind, source, input) {
    if (operation.current || state.unknown || state.receipt || !access.canWrite) return;
    const controller = new AbortController();
    const lease = capture();
    const current = () => {
      if (operation.current !== controller || !lease.isCurrent()) throw new DOMException('Claim access changed.', 'AbortError');
      access.assertCredential();
    };
    operation.current = controller;
    setState({ ...initial, pending: true });
    let response;
    let confirmed = false;
    let dispatched = false;
    try {
      current();
      const result = await nhisSettlementApi.record(kind, source.batch_id, input, access.actorId, {
        current,
        onDispatch: () => { dispatched = true; },
        signal: controller.signal,
      });
      response = result.response;
      current();
      setState({ ...initial, receipt: result.receipt });
      confirmed = true;
    } catch (error) {
      if (response) {
        try { markWriteResponseUncertain(response); } catch { /* Retain the transport's recovery storage barrier. */ }
      }
      if (operation.current !== controller || !lease.isCurrent()) return;
      const code = error?.data?.error?.code;
      const status = error?.status;
      const unknown = Boolean(response) || (dispatched && (!status || status >= 500 || code?.endsWith('_unconfirmed')));
      setState({ ...initial, unknown, error: unknown ? 'The save could not be confirmed. Close this dialog and check the original result before posting again.'
        : errors[code] ?? 'The change could not be recorded. Reload the batch and verify your access before trying again.' });
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setState((old) => ({ ...old, pending: false }));
      }
    }
    if (confirmed) onRecorded();
  }

  return { ...state, record, busy: () => Boolean(operation.current), resetError: () => setState((old) => ({ ...old, error: null })) };
}
