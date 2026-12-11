import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { PageState } from '@/shared/components/page/PageState';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { assertWriteRecoveryReadCurrent, getWriteUncertaintySnapshot, laboratoryDefinitionCommandRecoveryCandidate, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { observationAdmitted, useObservationQuery } from '../../ordered-definition/readScope';
import { validId } from '../model';
import { useDefinitionAccess } from './access';
import { currentDefinitionRead, definitionApi } from './api';
import { definitionOperations } from './wire';
import { useDefinitionCommand } from './useDefinitionCommand';
import { DefinitionValues, DefinitionReceipt } from './DefinitionEvidence';
import { DefinitionHistory } from './DefinitionHistory';
import { DefinitionReviewDialog } from './DefinitionReviewDialog';
import { exactJson } from './model';

function ReloadDefinitionRecovery({ access, onDenied }) {
  const [state, setState] = useState({ busy: false, result: null, error: null }), operation = useRef(null), mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); operation.current = null; }; }, []);
  const find = async () => {
    if (operation.current || !access.currentWriteAllowed()) return;
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    const controller = new AbortController(); operation.current = controller; setState({ busy: true, result: null, error: null });
    try {
      const requestId = await laboratoryDefinitionCommandRecoveryCandidate();
      if (!requestId) throw new Error('One original definition request could not be identified.');
      if (controller.signal.aborted || !lease.isCurrent() || !access.currentWriteAllowed()) return;
      const result = await definitionApi.original(requestId, access.user.id, { signal: controller.signal });
      assertWriteRecoveryReadCurrent(result.response);
      if (!controller.signal.aborted && mounted.current && operation.current === controller && lease.isCurrent() && access.currentWriteAllowed()) setState({ busy: false, result, lease, error: null });
    } catch (error) {
      if (!controller.signal.aborted && mounted.current && operation.current === controller) {
        if (isCurrentReadDenial(error)) onDenied();
        else if (lease.isCurrent()) setState({ busy: false, result: null, error: 'The original definition result could not be confirmed. A missing receipt or current state does not settle the request.' });
      }
    } finally { if (operation.current === controller) { operation.current = null; if (mounted.current) setState(old => ({ ...old, busy: false })); } }
  };
  const visible = access.canRecover && state.lease?.isCurrent() && currentDefinitionRead(state.result?.value);
  return <Alert><AlertTitle>Find an original test definition result</AlertTitle><AlertDescription><div className="flex flex-col gap-4">
    <p>The submitted fields are no longer retained after reload. One request reference can locate its original result for your account. Review it, then separately acknowledge the shared recovery notice.</p>
    {visible && <DefinitionReceipt value={state.result.value} />}{state.error && <p role="alert">{state.error}</p>}
    <Button type="button" variant="outline" disabled={state.busy || !access.canRecover} onClick={() => { void find(); }}>Find original definition result</Button>
  </div></AlertDescription></Alert>;
}
export function DefinitionsWorkbench(props) {
  const user = props.baseAccess.user;
  const identity = exactJson([user?.id, user?.facilityCode, user?.accessContext?.facility_id, user?.accessContext?.active_profile]);
  const [owner, setOwner] = useState(() => ({ identity, partition: crypto.randomUUID() }));
  const current = owner.identity === identity;
  useLayoutEffect(() => { if (!current) setOwner({ identity, partition: crypto.randomUUID() }); }, [identity, current]);
  // Exact principal equality, not equality of an authorization hash, owns RAM.
  return current ? <OwnedDefinitionsWorkbench key={owner.partition} {...props} /> : null;
}
function OwnedDefinitionsWorkbench({ baseAccess, id, showCommands, blocked: externalBlocked, onDenied, onRecorded, onActiveChange, captureReturnFocus }) {
  const [contract, setContract] = useState(null), [selection, setSelection] = useState(null), [open, setOpen] = useState(false), [error, setError] = useState(null);
  const mounted = useRef(false), controls = useRef(null), lastPath = useRef({ id, showCommands });
  useEffect(() => { let active = true; definitionOperations().then(() => { if (active) setContract(true); }, () => { if (active) setContract(false); }); return () => { active = false; }; }, []);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const access = useDefinitionAccess({ ...baseAccess, readReady: baseAccess.readReady && contract === true }, onDenied);
  const flow = useDefinitionCommand(access, onDenied), client = useQueryClient();
  const previousAdmission = useRef(access.observation.lifetimeScope);
  const uncertainty = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const blocked = externalBlocked || uncertainty.unavailable || uncertainty.entries.length > 0;
  const query = useObservationQuery({ queryKey: ['laboratory', 'test-definitions', 'current', hashQueryValue(id || 'none')],
    readOwner: { kind: 'current-test-definition', id }, enabled: Boolean(showCommands && validId(id) && access.readReady),
    read: signal => definitionApi.current(id, { signal }), gcTime: 0 });
  const current = Boolean(!query.isFetching && query.observationCurrent && observationAdmitted(query.data) && currentDefinitionRead(query.data?.value));
  useLayoutEffect(() => { controls.current = { blocked, showCommands, id, open, result: current ? query.data : null };
    if (lastPath.current.id !== id || lastPath.current.showCommands !== showCommands) { setOpen(false); if (!flow.locked) setSelection(null); }
    lastPath.current = { id, showCommands };
  }, [blocked, showCommands, id, open, query.data, current, flow.locked]);
  useLayoutEffect(() => { onActiveChange(open || flow.busy); return () => onActiveChange(false); }, [open, flow.busy, onActiveChange]);
  useLayoutEffect(() => {
    if (previousAdmission.current !== access.observation.lifetimeScope && !flow.currentLocked()) { setOpen(false); setSelection(null); }
    previousAdmission.current = access.observation.lifetimeScope;
  }, [access.observation.lifetimeScope, flow]);
  const select = action => {
    const live = controls.current;
    if (!live?.showCommands || live.id !== id || live.open || live.blocked || flow.currentLocked() || !access.currentWriteAllowed()) return;
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    if (action === 'correct' && (!live.result || !observationAdmitted(live.result) || !currentDefinitionRead(live.result.value))) return;
    setSelection({ action, before: action === 'correct' ? live.result.value : null, instance: crypto.randomUUID() }); setOpen(true); setError(null);
  };
  const done = async () => {
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    try {
      await onRecorded(); await client.invalidateQueries({ queryKey: ['laboratory', 'test-definitions'] }, { throwOnError: true });
      if (mounted.current && lease.isCurrent() && flow.reset()) { setSelection(null); setOpen(false); setError(null); }
    } catch { if (mounted.current && lease.isCurrent()) setError('The original result is confirmed. Refresh current definitions before another change.'); }
  };
  if (contract !== true) return showCommands ? <PageState fullHeight={false} variant={contract === null ? 'loading' : 'error'} title={contract === null ? 'Confirming definition editing support' : 'Governed definition editing unavailable'} description={contract === false ? 'This release cannot provide the complete supported definition workflow.' : undefined} /> : null;
  return <div className="flex min-w-0 flex-col gap-6">
    {showCommands && <section aria-label="Governed test definitions" className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 sm:p-6"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-heading text-xl">Test definitions</h2><Button type="button" variant="outline" disabled={blocked || flow.locked || !access.canWrite} onClick={() => select('create')}>Create custom test</Button></div>
      <p className="text-sm text-muted-foreground">Create a permanent test identity or review scalar corrections. Availability and panel composition stay separate.</p>
      {id && (query.isFetching ? <PageState fullHeight={false} variant="loading" title="Confirming scalar definition" /> : !current ? <PageState fullHeight={false} variant="error" title="Scalar definition unavailable" action={() => query.refetch()} /> : <><DefinitionValues value={query.data.value} /><Button type="button" variant="outline" className="w-fit" disabled={blocked || flow.locked || !access.canWrite} onClick={() => select('correct')}>Correct test definition</Button><DefinitionHistory key={id} {...{ id, access, captureReturnFocus }} /></>)}
      {!access.canWrite && <Alert><AlertTitle>Definition changes need current confirmation</AlertTitle><AlertDescription>Definition reads use current catalog management access. Changes and original receipts also require fresh credential confirmation on a writable connection.</AlertDescription>{access.requestReauthentication && <Button type="button" variant="outline" className="col-start-2 mt-3 w-fit" disabled={flow.busy} onClick={access.requestReauthentication}>Confirm current credentials</Button>}</Alert>}
    </section>}
    {flow.unknown && <Alert><AlertTitle>Test definition outcome unknown</AlertTitle><AlertDescription>Keep the original request. Refreshing current definitions or history cannot confirm it.</AlertDescription></Alert>}
    {flow.locked && <Button type="button" variant="outline" className="w-fit" disabled={flow.busy || !access.readReady} onClick={() => setOpen(true)}>Review pending definition request</Button>}
    {uncertainty.entries.length > 0 && !flow.locked && <ReloadDefinitionRecovery {...{ access, onDenied }} />}
    {error && <p role="alert">{error}</p>}
    {selection && <DefinitionReviewDialog key={selection.instance} {...{ selection, open, access, flow, onDenied, captureReturnFocus }} onClose={() => { if (!flow.dismissalLocked()) setOpen(false); }} onDone={done} />}
  </div>;
}
