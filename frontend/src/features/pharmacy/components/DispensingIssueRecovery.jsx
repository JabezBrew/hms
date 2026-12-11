import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { Button } from '@/components/ui/button';
import { userHasCapability } from '@/shared/lib/access';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import {
  acknowledgeWriteReview, assertWriteRecoveryReadCurrent, getWriteUncertaintySnapshot,
  pharmacyIssueCommandRecoveryCandidate, subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty';
import { readOriginalDispensingIssue } from '../api/dispensingIssue';
import { DispensingIssueReceipt } from './DispensingConfirmationDialog';

export function DispensingIssueRecovery({ scope, onAcknowledged }) {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const capture = useScopedNotifications(scope);
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const [candidateId, setCandidateId] = useState(null);
  const [state, setState] = useState({ phase: 'idle' });
  const operation = useRef(null);
  const eligible = userHasCapability(user, 'pharmacy.dispense');

  useEffect(() => {
    if (!eligible || barrier.unavailable || !barrier.entries.length) return;
    let active = true;
    pharmacyIssueCommandRecoveryCandidate().then(candidate => {
      if (active) setCandidateId(candidate?.reviewId || null);
    }).catch(() => { if (active) setCandidateId(null); });
    return () => { active = false; };
  }, [barrier, eligible, scope]);

  useEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
  }, []);

  const find = async () => {
    if (operation.current || !eligible) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ phase: 'finding' });
    const current = () => operation.current === controller && !controller.signal.aborted && lease.isCurrent();
    try {
      const candidate = await pharmacyIssueCommandRecoveryCandidate();
      if (!current()) return;
      if (!candidate || candidate.reviewId !== candidateId) throw new Error('Original issue reference unavailable');
      const result = await readOriginalDispensingIssue(candidate.requestId, user.id, controller.signal);
      if (!current()) return;
      assertWriteRecoveryReadCurrent(result.response);
      if (!getWriteUncertaintySnapshot().entries.some(entry => entry.id === candidate.reviewId && entry.reviewed)) {
        throw new Error('The receipt does not match the submitted review');
      }
      setState({ phase: 'review', ...result, lease });
    } catch {
      if (current()) setState({ phase: 'error', message: 'The original supply issue could not be confirmed. The issue still needs review.' });
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setState(previous => previous.phase === 'finding' ? { phase: 'idle' } : previous);
      }
    }
  };

  const acknowledge = async () => {
    if (operation.current || !eligible || state.phase !== 'review' || !state.lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ phase: 'acknowledging' });
    try {
      assertWriteRecoveryReadCurrent(state.response);
      await acknowledgeWriteReview(candidateId, currentNetworkPrincipal());
      if (operation.current === controller && state.lease.isCurrent()) onAcknowledged?.();
    } catch {
      if (operation.current === controller) setState({ phase: 'error', message: 'Check the original supply issue again before acknowledging it.' });
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setState(previous => previous.phase === 'acknowledging' ? { phase: 'idle' } : previous);
      }
    }
  };

  const notice = barrier.entries.find(entry => entry.id === candidateId);
  if (!eligible || barrier.unavailable || !notice) return null;
  const canRecover = network?.canRead === true;
  const showReview = state.phase === 'review' && notice.reviewed && state.lease.isCurrent();
  const busy = state.phase === 'finding' || state.phase === 'acknowledging';
  return <section aria-label="Dispensing issue recovery" className="grid min-w-0 gap-4 rounded-xl border bg-card p-4">
    <h2 className="font-semibold">Review an unconfirmed supply issue</h2>
    {showReview ? <>
      <DispensingIssueReceipt saved={{ ...state.receipt, issue_receipt: state.receipt.receipt }} original />
      <div><Button type="button" onClick={acknowledge}>Acknowledge original supply issue</Button></div>
    </> : <div><Button type="button" variant="outline" disabled={!canRecover || busy} onClick={find}>
      {busy ? 'Checking original supply issue…' : 'Find original supply issue'}
    </Button></div>}
    {state.phase === 'error' && <p role="alert">{state.message}</p>}
  </section>;
}
