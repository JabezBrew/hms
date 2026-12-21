import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { inventoryKeys } from '@/features/inventory/hooks';
import {
  acknowledgeWriteReview,
  assertExactWriteRecoveryReviewCurrent,
  controlledStockReconciliationRecoveryCandidate,
} from '@/lib/api/v2/writeUncertainty';
import { currentNetworkAuthorityScope, currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import {
  approveReconciliation,
  loadReconciliationBasis,
  loadReconciliationReview,
  prepareReconciliation,
  requireReconciliationOperations,
} from './api';
import { PrepareReconciliationForm, SavedReconciliation } from './ReconciliationFields';

function ReconciliationWorkspace({ register, reviewId, actorId, onClose }) {
  const queryClient = useQueryClient();
  const operation = useRef(null);
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState(null);
  const [error, setError] = useState('');
  const [witnessCount, setWitnessCount] = useState('');
  const [recovery, setRecovery] = useState(null);
  const [retry, setRetry] = useState(null);
  const pending = useRef(null);

  useEffect(() => () => operation.current?.abort(), []);

  async function run(task) {
    if (operation.current) return;
    const controller = new AbortController();
    const transport = getV2ClientScopeKey();
    const authority = currentNetworkAuthorityScope();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      await requireReconciliationOperations();
      if (transport !== getV2ClientScopeKey() || authority !== currentNetworkAuthorityScope()) {
        throw new Error('Access changed. Open the reconciliation again.');
      }
      if (!controller.signal.aborted) await task(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message || 'The reconciliation could not be confirmed.');
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function showReview(id, signal) {
    const { response, review } = await loadReconciliationReview(id, actorId, signal);
    const basis = review.input.basis;
    if (basis.item_id !== register.item_id || basis.location_id !== register.location_id) {
      throw new Error('This review belongs to a different register.');
    }
    const candidate = await controlledStockReconciliationRecoveryCandidate();
    if (signal.aborted) return;
    setRecord({ review });
    setWitnessCount('');
    if (candidate?.requestId === id) {
      try {
        assertExactWriteRecoveryReviewCurrent(response, candidate.reviewId);
        setRecovery({ response, reviewId: candidate.reviewId });
        pending.current = null;
      } catch {
        setRecovery(null);
      }
    } else {
      setRecovery(null);
    }
  }

  const open = () => run(async (signal) => {
    setRecord(null);
    setRecovery(null);
    setRetry(null);
    const candidate = await controlledStockReconciliationRecoveryCandidate();
    if (signal.aborted) return;
    const id = reviewId || candidate?.requestId;
    if (id) {
      try {
        await showReview(id, signal);
        if (candidate?.requestId === id && pending.current?.id === id) setRetry(pending.current);
      } catch (failure) {
        if (failure.status === 404 && candidate?.requestId === id && pending.current?.id === id) {
          setRetry(pending.current);
        }
        throw failure;
      }
    } else {
      const basis = await loadReconciliationBasis(register, signal);
      if (!signal.aborted) setRecord({ basis });
    }
  });

  async function submit(write, signal) {
    pending.current = write;
    setRecord(null);
    setRetry(null);
    setWitnessCount('');
    const review = await write.send(signal);
    if (!signal.aborted) {
      pending.current = null;
      setRecord({ review });
      if (review.receipt) queryClient.invalidateQueries({ queryKey: inventoryKeys.controlledRegisters() });
    }
  }

  const prepare = (countedQuantity, witnessUserId) => run(async (signal) => {
    const input = {
      client_request_id: crypto.randomUUID(),
      basis: record.basis,
      counted_quantity: countedQuantity,
      witness_user_id: witnessUserId,
    };
    // Conceal the draft after dispatch. Uncertain publication can be reviewed
    // by UUID or recovered through the scoped write journal.
    await submit({ id: input.client_request_id, send: (active) => prepareReconciliation(input, actorId, active) }, signal);
  });

  const approve = (counted) => run(async (signal) => {
    const review = record.review;
    await submit({ id: review.input.client_request_id, send: (active) => approveReconciliation(review, counted, actorId, active) }, signal);
  });

  const acknowledge = () => run(async (signal) => {
    assertExactWriteRecoveryReviewCurrent(recovery.response, recovery.reviewId);
    await acknowledgeWriteReview(recovery.reviewId, currentNetworkPrincipal());
    if (!signal.aborted) setRecovery(null);
  });

  return (
    <Dialog open onOpenChange={(value) => { if (!value && !operation.current) onClose(); }}>
      <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        <DialogHeader className="pr-5 text-left">
          <DialogTitle>Reconcile Register</DialogTitle>
          <DialogDescription>
            Review the register balance and recorded stock with a second staff member.
          </DialogDescription>
          <p className="text-sm font-medium">
            {[register.item_name || register.name, register.location_name].filter(Boolean).join(' · ')}
          </p>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!record && <Button type="button" onClick={open} disabled={busy}>
          {busy ? 'Working…' : reviewId ? 'Load review' : 'Load reconciliation'}
        </Button>}
        {record?.basis && <PrepareReconciliationForm basis={record.basis} actorId={actorId}
          busy={busy} onPrepare={prepare} />}
        {record?.review && <SavedReconciliation review={record.review} actorId={actorId} count={witnessCount}
          onCountChange={setWitnessCount} onApprove={approve} busy={busy || Boolean(recovery) || Boolean(retry)} />}
        {recovery && <Button type="button" variant="outline" onClick={acknowledge} disabled={busy}>
          Acknowledge saved record
        </Button>}
        {retry && <Button type="button" variant="outline" onClick={() => run((signal) => submit(retry, signal))} disabled={busy}>
          Retry the same request
        </Button>}
      </DialogContent>
    </Dialog>
  );
}

export function ReconciliationDialog({ register, reviewId, onClose }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  if (!user?.id) return null;
  return <ReconciliationWorkspace key={`${scope}:${register.id}:${reviewId || ''}`}
    register={register} reviewId={reviewId} actorId={user.id} onClose={onClose} />;
}
