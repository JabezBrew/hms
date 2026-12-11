import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, billingCatalogMetadataRecoveryCandidate, getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { billingCatalogMetadataApi } from '../api/billingCatalogMetadata';
import { billingCatalogMetadataKeys } from '../hooks/useBillingCatalogMetadata';

export function BillingCatalogChangeRecovery({ access, onSaved }) {
  const snapshot = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const hasUncertainty = snapshot.entries.some((entry) => entry.operation.startsWith('POST /api/v2/billing/'));
  const { data: candidate } = useQuery({
    queryKey: billingCatalogMetadataKeys.detail({ scope: access.scope, recovery: snapshot.entries.map((entry) => entry.id) }),
    queryFn: billingCatalogMetadataRecoveryCandidate,
    enabled: access.canManage && hasUncertainty,
    gcTime: 0,
    retry: false,
  });
  const capture = useScopedNotifications(access.scope);
  const operation = useRef(null);
  const [state, setState] = useState({ pending: false, saved: null, error: null });
  useLayoutEffect(() => () => { operation.current?.abort(); operation.current = null; }, [access.scope]);
  if (!access.canManage || !candidate || !hasUncertainty) return null;
  const reviewed = snapshot.entries.some((entry) => entry.id === candidate.entryId && entry.reviewed);
  const saved = reviewed && state.saved?.entryId === candidate.entryId ? state.saved.record : null;

  async function check(acknowledge = false) {
    if (operation.current) return;
    const controller = new AbortController();
    const lease = capture();
    const assertCurrent = () => {
      if (operation.current !== controller || !lease.isCurrent()) throw new DOMException('Catalog access changed.', 'AbortError');
      access.assertCurrent();
    };
    operation.current = controller;
    setState((previous) => ({ ...previous, pending: true, error: null }));
    try {
      assertCurrent();
      // Renew the exact transport proof on the acknowledgment gesture.
      const receipt = await billingCatalogMetadataApi.recover(candidate, access.actorId, assertCurrent, controller.signal);
      if (acknowledge) await acknowledgeWriteReview(candidate.entryId, currentNetworkPrincipal());
      assertCurrent();
      setState({ pending: false, saved: acknowledge ? null : { entryId: candidate.entryId, record: receipt.result }, error: null });
      if (acknowledge) onSaved();
    } catch {
      if (lease.isCurrent()) setState({ pending: false, saved: null, error: 'The original catalog change could not be confirmed.' });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  return (
    <section className="space-y-2 rounded-lg border bg-card p-4" aria-label="Interrupted billing catalog change">
      {saved ? <p role="status">Original change confirmed for {saved.category?.name ?? saved.service?.name}.</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={state.pending} onClick={() => check()}>Check original catalog change</Button>
        {saved ? <Button type="button" disabled={state.pending} onClick={() => check(true)}>Acknowledge original change</Button> : null}
      </div>
      {state.error ? <p role="alert">{state.error}</p> : null}
    </section>
  );
}
