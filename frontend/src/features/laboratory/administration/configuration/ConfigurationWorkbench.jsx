import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { laboratoryConfigurationCommandRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { currentDefinitionRead, definitionWriteBlocked } from '../definitions/api';
import { useDefinitionAccess } from '../definitions/access';
import { useDefinitionCommand } from '../definitions/useDefinitionCommand';
import { membershipKeys } from '../membership/keys';
import { configurationApi } from './api';
import { ConfigurationEditor, ConfigurationReceipt } from './ConfigurationEditor';
import { actions, verifyConfigurationReceipt } from './model';
import { configurationOperations } from './wire';

const workflow = { api: configurationApi, verify: verifyConfigurationReceipt };

function ReloadConfiguration({ access, requestId, onDenied }) {
  const [result, setResult] = useState(null), [error, setError] = useState(null), [busy, setBusy] = useState(false);
  const operation = useRef(null);
  useLayoutEffect(() => () => { operation.current?.abort(); operation.current = null; }, []);
  async function find() {
    if (operation.current || !access.currentWriteAllowed()) return;
    const lease = access.observation.capture();
    if (!lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller; setBusy(true); setError(null); setResult(null);
    try {
      const response = await configurationApi.original(requestId, access.user.id, { signal: controller.signal });
      if (operation.current === controller && lease.isCurrent()) setResult({ value: response.value, lease });
    } catch (error) {
      if (operation.current !== controller) return;
      if (isCurrentReadDenial(error)) onDenied();
      else if (lease.isCurrent()) setError('The original configuration result is unavailable. Keep the recovery notice and try again.');
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(false); }
    }
  }
  return <div className="grid gap-3">
    <Button type="button" variant="outline" className="w-fit" disabled={busy || !access.canRecover} onClick={() => { void find(); }}>Find original configuration result</Button>
    {access.canRecover && result?.lease.isCurrent() && currentDefinitionRead(result.value) && <>
      <ConfigurationReceipt receipt={result.value} />
      <p className="text-sm">Review this result, then acknowledge the pending change notice.</p>
    </>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </div>;
}

export function ConfigurationWorkbench(props) {
  const { user } = props.baseAccess;
  const owner = JSON.stringify([user?.id, user?.facilityCode, user?.accessContext?.facility_id, user?.accessContext?.active_profile]);
  return <OwnedConfigurationWorkbench key={owner} {...props} />;
}

function OwnedConfigurationWorkbench({ baseAccess, kind, id, blocked, pending, onDenied, onRecorded, onActiveChange, captureReturnFocus }) {
  const [available, setAvailable] = useState(false), [selection, setSelection] = useState(null), [open, setOpen] = useState(false);
  const [recovery, setRecovery] = useState(null);
  const client = useQueryClient();
  const capture = useScopedNotifications(baseAccess.scope);
  useEffect(() => {
    let active = true;
    configurationOperations().then(() => { if (active) setAvailable(true); }, () => { if (active) setAvailable(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!available || !pending) return undefined;
    let active = true;
    laboratoryConfigurationCommandRecoveryCandidate()
      .then(requestId => { if (active) setRecovery(requestId ? { requestId, scope: baseAccess.requestScope } : null); },
        () => { if (active) setRecovery(null); });
    return () => { active = false; };
  }, [available, pending, baseAccess.requestScope]);
  const recoveryId = pending && recovery?.scope === baseAccess.requestScope ? recovery.requestId : null;
  const showActions = kind === 'panel' || Boolean(id);
  const access = useDefinitionAccess({ ...baseAccess, readReady: baseAccess.readReady && available && (open || pending) }, onDenied);
  const flow = useDefinitionCommand(access, onDenied, workflow);
  const active = open || flow.busy || flow.phase === 'saved';
  useLayoutEffect(() => { onActiveChange(active); return () => onActiveChange(false); }, [active, onActiveChange]);
  const onSelectedRoute = !selection || (selection.routeKind === kind && selection.routeId === id);
  useLayoutEffect(() => {
    if (!onSelectedRoute && !flow.locked) { setOpen(false); setSelection(null); }
  }, [onSelectedRoute, flow.locked]);
  function start(action) {
    if (blocked || flow.currentLocked() || !baseAccess.readReady || definitionWriteBlocked()) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    setSelection({ action, kind: kind === 'test' ? 'test_turnaround' : kind, id: action === 'create_panel' ? null : id, routeKind: kind, routeId: id, lease, instance: crypto.randomUUID() });
    setOpen(true);
  }
  async function done() {
    const lease = access.observation.capture();
    if (!lease.isCurrent()) return;
    await Promise.all([onRecorded(), client.invalidateQueries({ queryKey: membershipKeys.all(access.scope) }),
      client.invalidateQueries({ queryKey: ['laboratory', 'test-definitions'] })]);
    if (lease.isCurrent() && flow.reset()) { setOpen(false); setSelection(null); }
  }
  if (!available || (!showActions && !flow.locked && !recoveryId)) return null;
  const relevantActions = kind === 'panel' ? (id ? ['correct_panel_name'] : ['create_panel']) : id ? ['correct_test_turnaround'] : [];
  return <section aria-label="Laboratory catalog configuration" className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:p-6">
    {relevantActions.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-heading text-lg">{kind === 'panel' ? 'Panel definition' : 'Turnaround estimate'}</h2>
      {relevantActions.map(action => <Button key={action} type="button" variant="outline" disabled={blocked || flow.locked || !baseAccess.readReady} onClick={() => start(action)}>{actions[action]}</Button>)}
    </div>}
    {flow.locked && <Button type="button" className="w-fit" variant="outline" disabled={flow.busy || !baseAccess.readReady} onClick={() => setOpen(true)}>Review pending configuration</Button>}
    {recoveryId && !flow.locked && <ReloadConfiguration key={`${access.requestScope}:${recoveryId}`} {...{ access, onDenied }} requestId={recoveryId} />}
    {selection && <ConfigurationEditor key={selection.instance} {...{ selection, access, flow, onDenied, captureReturnFocus }} open={open && (onSelectedRoute || flow.locked)} onClose={() => setOpen(false)} onDone={done} />}
  </section>;
}
