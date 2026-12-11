import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { laboratoryValuesCommandRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { PageState } from '@/shared/components/page/PageState';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { useCatalogRead } from '../useCatalogRead';
import { catalogKeys } from '../keys';
import { currentDefinitionRead, definitionWriteBlocked } from '../definitions/api';
import { useDefinitionAccess } from '../definitions/access';
import { useDefinitionCommand } from '../definitions/useDefinitionCommand';
import { valuesApi } from './api';
import { verifyValuesReceipt } from './model';
import { valuesOperations } from './wire';
import { ValuesDisplay, ValuesReceipt } from './ValuesFields';
import { ValuesEditor } from './ValuesEditor';

const workflow = { api: valuesApi, verify: verifyValuesReceipt };

function ReloadValues({ access, requestId, onDenied }) {
  const [result, setResult] = useState(null), [error, setError] = useState(null), [busy, setBusy] = useState(false);
  const operation = useRef(null);
  useLayoutEffect(() => () => { operation.current?.abort(); operation.current = null; }, []);
  async function find() {
    if (operation.current || !access.currentWriteAllowed()) return;
    const lease = access.observation.capture();
    if (!lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError(null); setResult(null);
    try {
      const response = await valuesApi.original(requestId, access.user.id, { signal: controller.signal });
      if (operation.current === controller && lease.isCurrent()) setResult({ value: response.value, lease });
    } catch (failure) {
      if (operation.current !== controller) return;
      if (isCurrentReadDenial(failure)) onDenied();
      else if (lease.isCurrent()) setError('The original catalogue values are unavailable. Keep the pending change notice and try again.');
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(false); }
    }
  }
  return <div className="grid gap-3">
    <Button type="button" variant="outline" className="w-fit" disabled={busy || !access.canRecover} onClick={() => { void find(); }}>Find original catalogue values</Button>
    {access.canRecover && result?.lease.isCurrent() && currentDefinitionRead(result.value) && <>
      <ValuesReceipt receipt={result.value} />
      <p className="text-sm">Review this result, then acknowledge the pending change notice.</p>
    </>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </div>;
}

export function ValuesWorkbench(props) {
  const { user } = props.baseAccess;
  const owner = JSON.stringify([user?.id, user?.facilityCode, user?.accessContext?.facility_id, user?.accessContext?.active_profile]);
  return <OwnedValuesWorkbench key={owner} {...props} />;
}

function OwnedValuesWorkbench({ kind, id, testName, baseAccess, blocked, pending, onDenied, onRecorded, onActiveChange, captureReturnFocus }) {
  const [available, setAvailable] = useState(false);
  const [selection, setSelection] = useState(null), [open, setOpen] = useState(false);
  const [recovery, setRecovery] = useState(null);
  useEffect(() => {
    let active = true;
    valuesOperations().then(() => { if (active) setAvailable(true); }, () => { if (active) setAvailable(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!available || !pending) return undefined;
    let active = true;
    laboratoryValuesCommandRecoveryCandidate().then(requestId => {
      if (active) setRecovery(requestId ? { requestId, scope: baseAccess.requestScope } : null);
    }, () => { if (active) setRecovery(null); });
    return () => { active = false; };
  }, [available, pending, baseAccess.requestScope]);
  const recoveryId = pending && recovery?.scope === baseAccess.requestScope ? recovery.requestId : null;
  const access = useDefinitionAccess({ ...baseAccess, readReady: baseAccess.readReady && available && (open || pending) }, onDenied);
  const baseline = useCatalogRead({ access: baseAccess, queryKey: [...catalogKeys.all(baseAccess.scope), 'values', kind, hashQueryValue(id || 'missing')],
    read: signal => valuesApi.current(kind, id, { signal }), onDenied, enabled: available && Boolean(id) });
  const flow = useDefinitionCommand(access, onDenied, workflow);
  const active = open || flow.locked;
  useLayoutEffect(() => { onActiveChange(active); return () => onActiveChange(false); }, [active, onActiveChange]);
  const selected = selection?.kind === kind && selection?.id === id;
  useLayoutEffect(() => {
    if (selection && !selected && !flow.locked) { setOpen(false); setSelection(null); }
  }, [selection, selected, flow.locked]);

  function start() {
    if (blocked || flow.currentLocked() || !baseline.current || baseline.isFetching || definitionWriteBlocked()) return;
    const lease = baseline.data.lease;
    if (!lease.isCurrent()) return;
    setSelection({ kind, id, testName, before: baseline.value, lease, instance: crypto.randomUUID() });
    setOpen(true);
  }
  async function done() {
    const lease = access.observation.capture();
    if (!lease.isCurrent()) return;
    await onRecorded();
    if (lease.isCurrent() && flow.reset()) { setOpen(false); setSelection(null); }
  }
  if (!available || (!id && !recoveryId && !flow.locked)) return null;
  return <section aria-label="Catalogue values" className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-heading text-lg">Catalogue values</h2>
      {id && <Button type="button" variant="outline" disabled={blocked || flow.locked || !baseline.current || baseline.isFetching} onClick={start}>Review catalogue values</Button>}
      {flow.locked && !open && <Button type="button" variant="outline" disabled={flow.busy || !baseAccess.readReady} onClick={() => setOpen(true)}>Review pending catalogue values</Button>}
    </div>
    {id && (baseline.isFetching
      ? <PageState variant="loading" title="Confirming catalogue values" fullHeight={false} />
      : baseline.current ? <ValuesDisplay kind={kind} value={baseline.value.values} />
        : <PageState variant="error" title="Catalogue values unavailable" fullHeight={false} action={baseAccess.readReady ? () => baseline.refetch() : undefined} />)}
    {recoveryId && !flow.locked && <ReloadValues key={`${baseAccess.requestScope}:${recoveryId}`} {...{ access, onDenied }} requestId={recoveryId} />}
    {selection && <ValuesEditor key={selection.instance} {...{ selection, baseline, access, flow, captureReturnFocus }} open={open && (selected || flow.locked)}
      onClose={() => setOpen(false)} onDone={done} />}
  </section>;
}
