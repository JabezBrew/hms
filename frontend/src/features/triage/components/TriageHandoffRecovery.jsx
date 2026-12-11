import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import {
  acknowledgeWriteReview,
  assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot,
  subscribeWriteUncertainty,
  triageHandoffCommandRecoveryCandidate,
} from '@/lib/api/v2/writeUncertainty';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { getOriginalClinicHandoff } from '../api/clinicHandoff';

function readIsCurrent(review) {
  if (!review || !review.lease.isCurrent() || review.signal.aborted) return false;
  try {
    assertExactWriteRecoveryReviewCurrent(review.response, review.entryId);
    return true;
  } catch {
    return false;
  }
}

export function TriageHandoffRecovery({ entry, scope, busy, onRecovered }) {
  const capture = useScopedNotifications(scope);
  const [candidateId, setCandidateId] = useState(null);
  const [state, setState] = useState({ phase: 'idle' });
  const operation = useRef(null);
  const receiptRead = useRef(null);
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const canLocate = !barrier.unavailable && barrier.entries.length > 0;

  useEffect(() => {
    if (!canLocate) return;
    let mounted = true;
    triageHandoffCommandRecoveryCandidate(entry.id).then((candidate) => {
      if (mounted) setCandidateId(candidate?.entryId ?? null);
    }).catch(() => {
      if (mounted) setCandidateId(null);
    });
    return () => { mounted = false; };
  }, [canLocate, entry.id, barrier.entries, scope]);

  useEffect(() => () => {
    operation.current?.abort();
    receiptRead.current?.abort();
  }, []);

  async function find() {
    if (operation.current || busy) return;
    const lease = capture();
    const principal = currentNetworkPrincipal();
    if (!lease.isCurrent() || !principal?.id) {
      setState({ phase: 'failed' });
      return;
    }
    receiptRead.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setState({ phase: 'finding' });
    const current = () => operation.current === controller && !signal.aborted && lease.isCurrent();
    try {
      const candidate = await triageHandoffCommandRecoveryCandidate(entry.id);
      if (!current()) return;
      if (!candidate || candidate.entryId !== candidateId) throw new Error('Original clinic booking unavailable');
      const result = await getOriginalClinicHandoff(entry, principal, candidate.requestId, signal);
      if (!current()) return;
      assertExactWriteRecoveryReviewCurrent(result.response, candidate.entryId);
      receiptRead.current = controller;
      setState({ phase: 'review', review: { ...result, entryId: candidate.entryId, lease, signal } });
    } catch {
      if (current()) setState({ phase: 'failed' });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  async function acknowledge(review) {
    if (operation.current || busy || !readIsCurrent(review)) return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ phase: 'acknowledging', review });
    try {
      assertExactWriteRecoveryReviewCurrent(review.response, review.entryId);
      await acknowledgeWriteReview(review.entryId, currentNetworkPrincipal());
      if (!controller.signal.aborted && review.lease.isCurrent()) onRecovered(review.receipt);
    } catch {
      if (!controller.signal.aborted && review.lease.isCurrent()) setState({ phase: 'failed' });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  if (!canLocate || !barrier.entries.some((item) => item.id === candidateId)) return null;
  const review = readIsCurrent(state.review) ? state.review : null;
  const working = busy || state.phase === 'finding' || state.phase === 'acknowledging';
  return (
    <section className="space-y-3" aria-label="Original clinic handoff">
      {review ? (
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link to={'/appointments/' + review.receipt.appointment_id}>Review original appointment</Link></Button>
          <Button type="button" disabled={working} onClick={() => acknowledge(review)}>Acknowledge original booking</Button>
        </div>
      ) : <Button type="button" variant="outline" disabled={working} onClick={find}>{state.phase === 'finding' ? 'Checking original booking…' : 'Check original booking'}</Button>}
      {state.phase === 'failed' && <p role="alert">The original booking could not be confirmed.</p>}
    </section>
  );
}
