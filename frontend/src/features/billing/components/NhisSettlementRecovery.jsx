import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, getWriteUncertaintySnapshot, nhisSettlementCommandRecoveryCandidate, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { publishFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { nhisSettlementApi } from '../api/nhisSettlement';
import { useNhisSettlementAccess } from '../hooks/useNhisSettlementAccess';
import { NhisSettlementCredential, NhisSettlementResult } from './NhisSettlementDialog';

export function NhisSettlementRecovery({ onRecovered }) {
  const snapshot = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const hasUnknown = snapshot.entries.some((entry) => entry.operation.startsWith('POST /api/v2/nhis/'));
  const access = useNhisSettlementAccess(hasUnknown);
  const capture = useScopedNotifications(access.scope);
  const operation = useRef(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState(null);
  useLayoutEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
  }, [access.scope]);

  async function recover() {
    if (operation.current || !access.canRecover) return;
    const controller = new AbortController();
    operation.current = controller;
    const lease = capture();
    setPending(true);
    setSaved(null);
    setError(null);
    const current = () => {
      if (controller.signal.aborted || !lease.isCurrent()) throw new DOMException('Settlement access changed.', 'AbortError');
      access.assertCredential();
    };
    try {
      current();
      const candidate = await nhisSettlementCommandRecoveryCandidate();
      if (controller.signal.aborted || !lease.isCurrent()) return;
      if (!candidate) {
        setError('No original submission or remittance request is available to check from this tab.');
        return;
      }
      const receipt = await nhisSettlementApi.recover(candidate, access.actorId, current, controller.signal);
      if (!controller.signal.aborted && lease.isCurrent()) {
        current();
        setSaved({ ...candidate, receipt, scope: access.scope });
        onRecovered();
      }
    } catch {
      if (!controller.signal.aborted && lease.isCurrent()) setError('No saved original result could be confirmed. The original request still needs review.');
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setPending(false);
      }
    }
  }

  async function acknowledge() {
    if (!saved || saved.scope !== access.scope || operation.current || !access.canRecover) return;
    const controller = new AbortController();
    operation.current = controller;
    const lease = capture();
    setPending(true);
    setError(null);
    try {
      access.assertCredential();
      await acknowledgeWriteReview(saved.entryId, currentNetworkPrincipal());
      if (!controller.signal.aborted && lease.isCurrent()) setSaved(null);
    } catch {
      if (!controller.signal.aborted && lease.isCurrent()) setError('The acknowledgment could not be confirmed. Check the original result again.');
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setPending(false);
      }
    }
  }

  if (!hasUnknown || !access.canRead) return null;
  const current = access.canRecover && saved?.scope === access.scope ? saved : null;
  return (
    <section className="space-y-3 rounded-lg border bg-card p-5">
      <h2 className="font-display text-lg">Review an interrupted NHIS settlement</h2>
      {access.canRecover ? <>
        {current && <NhisSettlementResult kind={current.kind} receipt={current.receipt} />}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={recover}>Check original settlement result</Button>
          {current && <Button type="button" disabled={pending} onClick={acknowledge}>Acknowledge original result</Button>}
        </div>
      </> : <NhisSettlementCredential access={access} onVerify={() => publishFactorRequirement(access.scope)} />}
      {error && access.canRecover && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
