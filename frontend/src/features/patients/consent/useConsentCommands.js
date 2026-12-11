import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  acknowledgeWriteReview,
  consentCommandRecoveryCandidate,
  getWriteUncertaintySnapshot,
  subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty';
import { changePatientConsent, getOriginalConsent } from './api';
import { consentOutcome } from './model';

export function useConsentCommands(patientId, access, busyChange, onSaved) {
  const uncertainty = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const inFlight = useRef(null);
  const [frozen, setFrozen] = useState(null);
  const [reviewed, setReviewed] = useState(null);
  const [action, setAction] = useState({ pending: false, error: null, message: null });
  const canWrite = access.isWriteAllowed() && !uncertainty.entries.length && !uncertainty.unavailable;
  const original = reviewed && uncertainty.entries.some((entry) => entry.id === reviewed.entryId && entry.reviewed)
    ? reviewed : null;
  useLayoutEffect(() => () => {
    inFlight.current?.abort();
    busyChange(false);
  }, [busyChange]);

  function finishChange(receipt) {
    setReviewed(null);
    setFrozen(null);
    setAction({ pending: false, error: null, message: consentOutcome(receipt) });
    return onSaved();
  }

  async function run(work, fallback, onSuccess = finishChange) {
    if (inFlight.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    inFlight.current = controller;
    busyChange(true);
    setAction({ pending: true, error: null, message: null });
    try {
      const result = await work(signal);
      if (!signal.aborted) await onSuccess(result);
    } catch {
      if (!signal.aborted) setAction({ pending: false, error: fallback, message: null });
    } finally {
      inFlight.current = null;
      if (!signal.aborted) busyChange(false);
    }
  }

  function submit(intent) {
    if (!canWrite || inFlight.current || !access.isWriteAllowed()) return;
    const command = { requestId: crypto.randomUUID(), ...intent };
    setFrozen(command);
    send(command);
  }

  function send(command) {
    void run((signal) => changePatientConsent(patientId, command, signal),
      'Consent could not be confirmed. Check the original request if review is required.');
  }

  function recover() {
    setReviewed(null);
    void run(async (signal) => {
      const candidate = await consentCommandRecoveryCandidate(patientId);
      if (!candidate || signal.aborted) throw new Error('No recoverable request');
      const observation = await getOriginalConsent(patientId, candidate, signal);
      return { ...observation, entryId: candidate.entryId };
    }, 'The original consent request is still unresolved.', (observation) => {
      setReviewed(observation);
      setAction({ pending: false, error: null, message: null });
    });
  }

  function acknowledge() {
    if (!original) return;
    void run(async () => {
      original.assertCurrent();
      await acknowledgeWriteReview(original.entryId, access.principal);
      return original.receipt;
    }, 'Check the original request again before acknowledging it.');
  }

  function retry() {
    if (!frozen || !access.isWriteAllowed()) return;
    void run(async (signal) => {
      const candidate = await consentCommandRecoveryCandidate(patientId);
      if (signal.aborted || candidate?.requestId !== frozen.requestId) throw new Error('Consent request changed');
      return changePatientConsent(patientId, frozen, signal);
    }, 'The original consent request is still unresolved.');
  }

  return {
    action,
    canWrite,
    original,
    hasRetry: Boolean(frozen) && access.isWriteAllowed(),
    uncertainty,
    submit,
    acknowledge,
    recover,
    retry,
  };
}
