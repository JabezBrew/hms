import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import {
  assertExactWriteRecoveryReviewCurrent, configuredChartPublicationRecoveryCandidate,
  getWriteUncertaintySnapshot, subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty';
import { chartApi, configuredChartKeys } from './api';

function currentTemplate(review, entryId) {
  if (!review) return null;
  try {
    assertExactWriteRecoveryReviewCurrent(review.response, entryId);
    return review.receipt.template;
  } catch {
    return null;
  }
}

export function ChartPublicationRecovery({ scope }) {
  const { user } = useAuth();
  const snapshot = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const singleton = snapshot.entries.length === 1 ? snapshot.entries[0] : null;
  const request = useQuery({
    queryKey: configuredChartKeys(scope, 'publication-recovery', singleton?.id),
    queryFn: configuredChartPublicationRecoveryCandidate,
    enabled: Boolean(scope && singleton && !snapshot.unavailable && user?.id),
    retry: false,
  });
  const [state, setState] = useState(null);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);

  const candidate = request.isSuccess && request.data?.entryId === singleton?.id ? request.data : null;
  if (!candidate) return null;

  async function check() {
    if (pending.current || getV2ClientScopeKey() !== scope) return;
    const operation = new AbortController();
    pending.current = operation;
    const isCurrent = () => !operation.signal.aborted && getV2ClientScopeKey() === scope;
    setState({ pending: true });
    try {
      const original = await chartApi.originalPublication(candidate.requestId, user.id, operation.signal);
      if (!isCurrent()) return;
      assertExactWriteRecoveryReviewCurrent(original.response, candidate.entryId);
      setState({ original });
    } catch {
      if (isCurrent()) setState({ error: true });
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  const template = singleton.reviewed ? currentTemplate(state?.original, candidate.entryId) : null;
  return <section className="space-y-2 rounded-md border p-4" aria-label="Review chart publication">
    <Button type="button" variant="outline" onClick={check} disabled={state?.pending}>Check original chart publication</Button>
    {state?.error && <Alert variant="destructive"><AlertDescription>The original chart publication could not be confirmed.</AlertDescription></Alert>}
    {template && <div className="space-y-2 text-sm">
      <p>{template.schema.title} · Version {template.version} · {template.active ? 'Active' : 'Retired'}</p>
      <p>Scope {template.schema.scope}. Published {new Date(template.published_at).toLocaleString()}.</p>
      <details><summary>Published fields</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(template.schema.fields, null, 2)}</pre></details>
      <p>Acknowledge the saved result in the change recovery notice after reviewing it.</p>
    </div>}
  </section>;
}
