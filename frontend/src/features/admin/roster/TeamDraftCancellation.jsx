import { useId, useLayoutEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { PageState } from '@/shared/components/page/PageState';
import { rosterApi } from './api';
import { RosterTable } from './RosterControls';
import { rosterKey, isRosterDenial } from './queries';

export function TeamDraftCancellation({ departmentId, teamShiftId, scope, onDenied, onReview, onClose, disabled }) {
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const query = useQuery({
    queryKey: rosterKey(scope, 'team-draft', departmentId, teamShiftId),
    queryFn: ({ signal }) => rosterApi.teamDraft(departmentId, teamShiftId, signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
  });
  const denied = isRosterDenial(query.error);
  useLayoutEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const snapshot = query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : null;
  const entries = snapshot?.entries;
  const submit = event => {
    event.preventDefault();
    if (disabled || !entries || !reason.trim()) return;
    onReview({
      action: 'cancel_team_draft',
      entryId: teamShiftId,
      body: { entries: entries.map(({ id, version }) => ({ id, version })), reason: reason.trim() },
      evidence: <><p>This cancels every draft entry for this team shift. Published coverage is unaffected.</p>
        <RosterTable rows={entries} label="Team draft entries to cancel" showStatus />
        <p>{reason.trim()}</p></>,
    });
  };
  return <form className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border p-4 [overflow-wrap:anywhere]" onSubmit={submit}>
    <h2 className="font-heading text-lg font-medium">Cancel team draft</h2>
    {query.isError && !denied && <PageState variant="error" title="Current team draft could not be loaded" action={query.refetch} fullHeight={false} />}
    {!query.isError && !entries && <PageState variant="loading" title="Loading current team draft" fullHeight={false} />}
    {entries && <>
      <RosterTable rows={entries} label="Current team draft" showStatus />
      <div className="grid gap-2"><Label htmlFor={reasonId}>Cancellation reason</Label>
        <Textarea id={reasonId} required maxLength={255} value={reason} disabled={disabled} onChange={event => setReason(event.target.value)} /></div>
    </>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={onClose}>Back</Button>
      <Button type="submit" disabled={disabled || !entries || !reason.trim()}>Review cancellation</Button>
    </div>
  </form>;
}
