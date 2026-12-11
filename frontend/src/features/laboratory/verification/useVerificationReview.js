import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { decodeVerificationDetail, verificationObservationUnavailable, verificationTarget } from './model';

const initial = () => ({ phase: 'idle', detail: null, error: null });

/**
 * Local preparation; callers must supply the actual scoped readObservation
 * admission seam after the accepted-base/V3 rebase. Exact read callbacks return
 * the admitted DTO, never a visible group or cached-rule consensus. Write
 * callbacks must validate responses BEFORE transport acknowledgment; this hook
 * creates no receipts and cannot clear the global uncertainty ledger.
 */
export function useVerificationReview({
  scope, canRead = false, canWrite = false, isAdmitted,
  readResult, readOrder, writeResult, writeOrder, isUncertainFailure,
  onSaved,
}) {
  const capture = useScopedNotifications('laboratory-verification');
  const [state, setState] = useState(initial);
  // Local identity restricts held callbacks, including A -> B -> A. It never
  // grants response admission or renews an external authority lifetime.
  const instance = useMemo(() => ({}), [scope, canRead, canWrite]);
  const gate = useRef(null), operation = useRef(null), review = useRef(null), unknown = useRef(null);

  useLayoutEffect(() => {
    const previous = operation.current, previousGate = gate.current;
    const scoped = typeof scope === 'string' && scope.length > 0;
    const next = { scope, canRead: scoped && canRead, canWrite: scoped && canWrite, instance, active: true };
    gate.current = next;
    review.current = null;
    if (previous) {
      previous.controller.abort();
      operation.current = null;
      if (previous.dispatched && !previous.settled && previous.gate.scope === scope) unknown.current = previous;
    }
    if (previousGate && previousGate.scope !== scope) unknown.current = null;
    setState(unknown.current ? { phase: 'unknown', detail: null, error: null } : initial());
    return () => { next.active = false; operation.current?.controller.abort(); };
  }, [scope, canRead, canWrite, instance]);

  const live = useCallback(attempt => Boolean(attempt.gate.active && gate.current === attempt.gate
    && operation.current === attempt && !attempt.controller.signal.aborted && attempt.lease.isCurrent()), []);

  const exactRead = useCallback(async (target, attempt) => {
    const read = target.purpose === 'result' ? readResult : readOrder;
    if (typeof read !== 'function' || typeof isAdmitted !== 'function') throw verificationObservationUnavailable();
    const value = await read(target.id, { signal: attempt.controller.signal });
    if (!live(attempt) || !isAdmitted(value)) throw new DOMException('Aborted', 'AbortError');
    return { value, detail: decodeVerificationDetail(target, value) };
  }, [isAdmitted, live, readOrder, readResult]);

  const prepare = useCallback(async (purpose, id) => {
    const current = gate.current;
    if (!current?.active || current.instance !== instance || !current.canRead || operation.current || unknown.current) return;
    const target = verificationTarget(purpose, id);
    const attempt = { gate: current, controller: new AbortController(), lease: capture(), dispatched: false };
    if (!attempt.lease.isCurrent()) return;
    operation.current = attempt; review.current = null;
    setState({ phase: 'preparing', detail: null, error: null });
    try {
      const observed = await exactRead(target, attempt);
      review.current = { ...observed, gate: current, lease: attempt.lease };
      setState({ phase: 'review', detail: observed.detail, error: null });
    } catch (error) {
      if (current.active && gate.current === current && operation.current === attempt) {
        setState({ phase: 'unavailable', detail: null, error });
      }
      throw error; // Preserve the original denial/cancellation for its caller.
    } finally { if (operation.current === attempt) operation.current = null; }
  }, [capture, exactRead, instance]);

  const confirm = useCallback(async (verificationNotes = '') => {
    const selected = review.current, current = gate.current;
    if (state.phase !== 'review' || selected?.detail !== state.detail
      || operation.current || unknown.current || !selected || !current?.active || current.instance !== instance || !current.canWrite
      || selected.gate !== current || !selected.lease.isCurrent() || !isAdmitted?.(selected.value)
      || selected.detail.rule !== 'eligible') return;
    const target = verificationTarget(selected.detail.purpose, selected.detail.id);
    const attempt = { gate: current, controller: new AbortController(), lease: capture(), dispatched: false };
    if (!attempt.lease.isCurrent()) return;
    operation.current = attempt;
    setState({ phase: 'checking', detail: selected.detail, error: null });
    try {
      // A fresh exact detail read covers off-page candidates and changes while
      // the review was open. It cannot resolve an earlier uncertain command.
      const observed = await exactRead(target, attempt);
      review.current = { ...observed, gate: current, lease: attempt.lease };
      if (observed.detail.rule !== 'eligible') {
        setState({ phase: 'review', detail: observed.detail, error: null });
        return;
      }
      if (!current.canWrite || !live(attempt) || !isAdmitted(observed.value)) return;
      const write = target.purpose === 'result' ? writeResult : writeOrder;
      if (typeof write !== 'function' || typeof isUncertainFailure !== 'function') throw verificationObservationUnavailable();
      const notes = String(verificationNotes).trim();
      attempt.dispatched = true;
      setState({ phase: 'writing', detail: observed.detail, error: null });
      // Whole-order remains whole-order. No visible result IDs are substituted.
      const saved = await write(target.id, { verificationNotes: notes || undefined, signal: attempt.controller.signal });
      if (!live(attempt)) return;
      attempt.settled = true;
      review.current = null;
      setState({ phase: 'saved', detail: observed.detail, error: null });
      try { await onSaved?.(saved, target); }
      catch (refreshError) {
        if (live(attempt)) setState({ phase: 'saved', detail: observed.detail, error: refreshError });
      }
    } catch (error) {
      let uncertain = attempt.dispatched && error?.status !== 403;
      if (uncertain) {
        try {
          const verdict = isUncertainFailure(error);
          if (typeof verdict === 'boolean') uncertain = verdict;
        } catch { /* Retain uncertainty and preserve the original failure. */ }
      }
      // An actual definite refusal can settle this attempt's provisional local
      // interruption notice. No ordinary read or another attempt may clear it.
      if (attempt.dispatched && !uncertain && unknown.current === attempt
        && gate.current?.scope === current.scope) {
        unknown.current = null;
        setState({ phase: 'unavailable', detail: null, error });
      }
      if (current.active && gate.current === current && operation.current === attempt) {
        if (uncertain) unknown.current = attempt;
        review.current = null;
        setState({ phase: unknown.current ? 'unknown' : 'unavailable', detail: null, error });
      }
      throw error; // A real 403 stays a real 403; no rule state is synthesized.
    } finally { if (operation.current === attempt) operation.current = null; }
  }, [capture, exactRead, instance, isAdmitted, isUncertainFailure, live, onSaved, state.detail, state.phase, writeOrder, writeResult]);

  const cancel = useCallback(() => {
    if (gate.current?.instance !== instance || (operation.current?.dispatched && !operation.current.settled)) return false;
    // Dismissal permits manual saved-record review elsewhere; it acknowledges
    // nothing and leaves the original unknown command barrier intact.
    if (unknown.current) return true;
    operation.current?.controller.abort(); operation.current = null; review.current = null;
    setState(initial());
    return true;
  }, [instance]);

  const current = gate.current;
  const admitted = Boolean(state.phase === 'review' && current?.active && current.instance === instance && current.canRead
    && review.current?.gate === current && review.current.lease.isCurrent() && isAdmitted?.(review.current.value));
  return { ...state, prepare, confirm, cancel, current: admitted, reviewValue: admitted ? review.current.value : null,
    canConfirm: admitted && current.canWrite && state.detail?.rule === 'eligible' && !unknown.current,
    busy: ['preparing', 'checking', 'writing'].includes(state.phase),
    locked: state.phase === 'writing' || state.phase === 'unknown',
    dismissalLocked: state.phase === 'writing',
  };
}
