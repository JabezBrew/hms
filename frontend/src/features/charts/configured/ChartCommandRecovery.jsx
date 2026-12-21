import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { chartCommandReceipt } from '@/lib/api/v2/configuredChartCommandWriteScope';
import {
  assertExactWriteRecoveryReviewCurrent,
  configuredChartCommandRecoveryCandidate,
  getWriteUncertaintySnapshot,
  subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty';
import { chartApi, configuredChartKeys } from './api';
import { DiscontinuationReason } from './DiscontinuationReason';
import { frequency } from './monitoring';
import { formatChartValue } from './model';

function currentReceipt(review, entry) {
  if (!review || !entry.reviewed) return null;
  try {
    assertExactWriteRecoveryReviewCurrent(review.response, entry.id);
    return review.receipt;
  } catch {
    return null;
  }
}

function ReceiptDetails({ receipt }) {
  const { command } = receipt;
  const { result } = command;
  if (command.kind !== 'observation') {
    return <div className="space-y-1" role="status">
      <p>{result.template.schema.title}{result.interval_minutes != null && ` · ${frequency(result.interval_minutes)}`} · <span className="capitalize">{result.status}</span></p>
      {command.kind === 'transition' && <DiscontinuationReason assignment={result} />}
    </div>;
  }

  return <div className="space-y-1" role="status">
    <p>{command.template.schema.title} · {new Date(result.measured_at).toLocaleString()}</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {command.template.schema.fields.filter(field => Object.hasOwn(result.values, field.key)).map(field => (
        <div className="contents" key={field.key}>
          <dt>{field.label}</dt>
          <dd className="min-w-0 break-words">{formatChartValue(result.values[field.key], field.rule)}</dd>
        </div>
      ))}
    </dl>
    {result.critical_fields.length > 0 && <p className="text-destructive">Critical values recorded</p>}
  </div>;
}

function RecoverOriginal({ patientId, scope, entry }) {
  const { user } = useAuth();
  const request = useQuery({
    queryKey: configuredChartKeys(scope, 'command-recovery', patientId, entry.id),
    queryFn: () => configuredChartCommandRecoveryCandidate(patientId),
    enabled: Boolean(user?.id && scope),
    staleTime: 0,
    retry: false,
  });
  const candidate = request.isSuccess && request.data?.entryId === entry.id ? request.data : null;
  const [state, setState] = useState(null);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);

  if (!candidate) return null;

  async function check() {
    if (pending.current || getV2ClientScopeKey() !== scope) return;
    const operation = new AbortController();
    pending.current = operation;
    const isCurrent = () => !operation.signal.aborted && getV2ClientScopeKey() === scope;
    setState({ pending: true });
    try {
      for (const kind of candidate.kinds) {
        const original = { kind, patient: patientId, requestId: candidate.requestId, actorId: user.id };
        let response;
        try {
          response = await chartApi.originalCommand(patientId, kind, candidate.requestId, operation.signal);
        } catch (error) {
          if (!isCurrent()) return;
          if (error.status === 404) continue;
          throw error;
        }
        if (!isCurrent()) return;
        try {
          const receipt = chartCommandReceipt(response, original);
          assertExactWriteRecoveryReviewCurrent(response, entry.id);
          setState({ review: { receipt, response } });
          return;
        } catch {
          // A request reference in another action store cannot confirm this marker.
        }
      }
      if (isCurrent()) setState({ error: true });
    } catch {
      if (isCurrent()) setState({ error: true });
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  const receipt = currentReceipt(state?.review, entry);
  return <section className="space-y-2 rounded-md border p-4 text-sm" aria-label="Chart change recovery">
    <Button type="button" variant="outline" onClick={check} disabled={state?.pending}>
      {state?.pending ? 'Checking chart change…' : 'Check original chart change'}
    </Button>
    {state?.error && <Alert variant="destructive"><AlertDescription>The original chart change could not be confirmed.</AlertDescription></Alert>}
    {receipt && <>
      <ReceiptDetails receipt={receipt} />
      <p>Acknowledge the saved change in the recovery notice after reviewing it.</p>
    </>}
  </section>;
}

export function ChartCommandRecovery({ patientId, scope }) {
  const { entries, unavailable } = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const entry = entries.length === 1 ? entries[0] : null;
  return entry && !unavailable ? <RecoverOriginal key={entry.id} patientId={patientId} scope={scope} entry={entry} /> : null;
}
