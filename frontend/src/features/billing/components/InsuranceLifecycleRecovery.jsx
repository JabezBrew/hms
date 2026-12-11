import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, getWriteUncertaintySnapshot, insuranceChangeRecoveryCandidate, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { insuranceLifecycleApi } from '../api/insuranceLifecycle';
import { insuranceLifecycleKeys } from '../hooks/useInsuranceLifecycleAccess';

export function InsuranceLifecycleRecovery({ access, onSaved }) {
  const snapshot = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const hasUncertainty = snapshot.entries.some((entry) => entry.operation.startsWith('POST /api/v2/billing/'));
  const candidate = useQuery({
    queryKey: insuranceLifecycleKeys.detail({ scope: access.scope, recovery: snapshot.entries.map((entry) => entry.id) }),
    queryFn: insuranceChangeRecoveryCandidate,
    enabled: access.canManage && hasUncertainty, gcTime: 0, retry: false,
  }).data;
  const capture = useScopedNotifications(access.scope);
  const active = useRef(null);
  const [state, setState] = useState({ pending: false, savedId: null, error: null });
  useLayoutEffect(() => () => { active.current?.abort(); active.current = null; }, [access.scope]);
  if (!access.canManage || !candidate || !hasUncertainty) return null;

  async function check(acknowledge = false) {
    if (active.current) return;
    const controller = new AbortController();
    const lease = capture();
    const assertCurrent = () => {
      if (active.current !== controller || !lease.isCurrent()) throw new DOMException('Insurance access changed.', 'AbortError');
      access.assertCurrent();
    };
    active.current = controller;
    setState((old) => ({ ...old, pending: true, error: null }));
    try {
      assertCurrent();
      if (acknowledge) await acknowledgeWriteReview(candidate.entryId, currentNetworkPrincipal());
      else await insuranceLifecycleApi.receipt(candidate, access.actorId, assertCurrent, controller.signal);
      assertCurrent();
      setState({ pending: false, savedId: acknowledge ? null : candidate.entryId, error: null });
      if (acknowledge) onSaved();
    } catch {
      if (lease.isCurrent()) setState({ pending: false, savedId: null, error: 'The exact original change could not be confirmed.' });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setState((old) => ({ ...old, pending: false }));
      }
    }
  }

  return <section className="space-y-2 rounded-lg border bg-card p-4" aria-label="Interrupted insurance change">
    {state.savedId === candidate.entryId && <p role="status">Original insurance change confirmed.</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={state.pending} onClick={() => check()}>Check original insurance change</Button>
      {state.savedId === candidate.entryId && <Button type="button" disabled={state.pending} onClick={() => check(true)}>Acknowledge original change</Button>}
    </div>
    {state.error && <p role="alert">{state.error}</p>}
  </section>;
}
