import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { PageState } from '@/shared/components/page/PageState';
import { laboratoryPanelMembershipCommandRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { useDefinitionAccess } from '../definitions/access';
import { useCatalogRead } from '../useCatalogRead';
import { membershipApi } from './api';
import { MembershipHistory, MembershipResult, MembershipTable } from './MembershipEvidence';
import { MembershipEditor } from './MembershipEditor';
import { membershipKeys } from './keys';
import { useMembershipCommand } from './useMembershipCommand';
import { membershipGenerated } from './wire';

function PanelMembership({ panelId, access, onDenied, flow, blocked, beginActivity, captureReturnFocus }) {
  const [editing, setEditing] = useState(false), [showHistory, setShowHistory] = useState(false);
  const baseline = useCatalogRead({ access, queryKey: [...membershipKeys.detail(access.scope, panelId), 'current'],
    read: signal => membershipApi.preview(panelId, { mode: 'current' }, { signal }), onDenied });
  if (!access.readReady) return <PageState variant="loading" title="Confirming panel membership access" fullHeight={false} />;
  const value = baseline.value;
  const current = baseline.current && !baseline.isFetching;
  return <div className="grid min-w-0 gap-4">
    <div className="flex flex-wrap gap-2">
      {current && !editing && <Button type="button" variant="outline" disabled={blocked || !access.canWrite || flow.busy} onClick={() => setEditing(true)}>Edit membership</Button>}
      <Button type="button" variant="outline" aria-expanded={showHistory} onClick={() => setShowHistory(old => !old)}>{showHistory ? 'Hide membership history' : 'View membership history'}</Button>
    </div>
    {current && !editing && !access.canWrite && <p className="text-sm text-muted-foreground">Editing panel membership requires a writable connection and current sign-in confirmation.</p>}
    {baseline.isFetching && <PageState variant="loading" title="Confirming panel membership" fullHeight={false} />}
    {!baseline.isFetching && !current && <PageState variant="error" title="Current panel membership unavailable" fullHeight={false} action={() => baseline.refetch()} />}
    {current && (editing ? <MembershipEditor key={value.review_digest} baseline={value} {...{ access, flow, blocked, onDenied, beginActivity, captureReturnFocus }}
      refresh={() => { setEditing(false); void baseline.refetch(); }} /> : <MembershipTable label="Current panel tests" rows={value.members.map(({ facts }) => facts)} />)}
    {showHistory && <MembershipHistory {...{ panelId, access, onDenied }} />}
  </div>;
}

function MembershipOutcome({ flow, access, canFind }) {
  const original = flow.phase === 'original' && flow.result;
  const saved = flow.phase === 'saved' && flow.result;
  return <>
    {(canFind || flow.retained) && <div className="grid gap-2">
      <Button type="button" variant="outline" className="w-fit" disabled={!access.canRecover || flow.busy}
        onClick={() => { void flow.recover(); }}>{flow.phase === 'looking' ? 'Checking original result' : 'Find original membership result'}</Button>
      {original && <>
        <MembershipResult receipt={original} />
        {flow.retained ? <Button type="button" className="w-fit" variant="outline" onClick={flow.acceptOriginal}>Accept original result</Button>
          : <p className="text-sm">Review this result, then acknowledge it in the pending change notice.</p>}
      </>}
      {flow.message && <p role="status" className="text-sm">{flow.message}</p>}
    </div>}
    {saved && <Alert><AlertTitle>Panel membership recorded</AlertTitle><AlertDescription className="min-w-0"><div className="grid w-full min-w-0 gap-3">
      <MembershipResult receipt={saved} /><Button type="button" variant="outline" className="w-fit" onClick={flow.dismiss}>Done</Button>
    </div></AlertDescription></Alert>}
  </>;
}

export function MembershipWorkbench(props) {
  const { user } = props.baseAccess;
  const owner = JSON.stringify([user?.id, user?.facilityCode, user?.accessContext?.facility_id, user?.accessContext?.active_profile]);
  return <OwnedMembershipWorkbench key={owner} {...props} />;
}

function OwnedMembershipWorkbench({ baseAccess, panelId, blocked, pending, onDenied, onRecorded, onActiveChange, captureReturnFocus }) {
  const [available, setAvailable] = useState(null), [opened, setOpened] = useState(null), [busy, setBusy] = useState(false);
  const [candidateScope, setCandidateScope] = useState(null);
  const activities = useRef(new Set());
  const beginActivity = useCallback(() => {
    const token = {};
    activities.current.add(token); setBusy(true); onActiveChange(true);
    return () => {
      if (!activities.current.delete(token) || activities.current.size) return;
      setBusy(false); onActiveChange(false);
    };
  }, [onActiveChange]);
  useEffect(() => {
    let mounted = true;
    membershipGenerated().then(() => { if (mounted) setAvailable(true); }, () => { if (mounted) setAvailable(false); });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!pending) return undefined;
    let current = true;
    laboratoryPanelMembershipCommandRecoveryCandidate().then(id => { if (current) setCandidateScope(id ? baseAccess.requestScope : null); },
      () => { if (current) setCandidateScope(null); });
    return () => { current = false; };
  }, [pending, baseAccess.requestScope]);
  const show = Boolean(panelId && panelId === opened);
  const canFind = pending && candidateScope !== null && candidateScope === baseAccess.requestScope;
  const client = useQueryClient();
  const access = useDefinitionAccess({ ...baseAccess, readReady: baseAccess.readReady && available === true && (show || pending) }, onDenied);
  const flow = useMembershipCommand(access, onDenied, () => Promise.all([
    client.invalidateQueries({ queryKey: membershipKeys.all(access.scope) }), onRecorded(),
  ]), beginActivity);
  if (available !== true || (!panelId && !canFind && !flow.retained && !flow.result)) return null;
  return <section aria-label="Panel membership" className="grid min-w-0 gap-4 rounded-xl border bg-card p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-heading text-lg">Panel membership</h2>
      {panelId && <Button type="button" className="w-fit" variant="outline" aria-expanded={show} disabled={busy}
        onClick={() => setOpened(show ? null : panelId)}>{show ? 'Hide panel tests' : 'View panel tests'}</Button>}
    </div>
    {show && <PanelMembership key={panelId} {...{ panelId, access, flow, onDenied, captureReturnFocus, beginActivity }} blocked={blocked || flow.blocked || flow.retained} />}
    <MembershipOutcome {...{ flow, access, canFind }} />
  </section>;
}
