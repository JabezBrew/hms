import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useOrganizationAccess } from '@/features/admin/organization/useOrganizationAccess';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import {
  acknowledgeWriteReview, assertExactWriteRecoveryReviewCurrent, getWriteUncertaintySnapshot,
  subscribeWriteUncertainty, wardPrimaryTeamAllocationRecoveryCandidate,
} from '@/lib/api/v2/writeUncertainty';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { teamAllocationApi } from '../api/primaryTeamAllocations';

const captureKeys = createKeyFactory('ward-primary-team-allocations');

function AllocationTable({ rows, onReview, disabled }) {
  return <Table aria-label="Ward clinical units" size="sm" selectionMode="none">
    <TableHeader>
      <TableColumn id="unit" isRowHeader>Clinical unit</TableColumn>
      <TableColumn id="status">Allocation</TableColumn>
      <TableColumn id="action"><span className="sr-only">Action</span></TableColumn>
    </TableHeader>
    <TableBody>{rows.map(row => <TableRow key={row.team.unit_id} id={row.team.unit_id}>
      <TableCell className="whitespace-normal [overflow-wrap:anywhere]">{row.team.unit_name}</TableCell>
      <TableCell>{row.allocation?.enabled ? (row.eligible ? 'Available for moves' : 'Configured, currently ineligible') : 'Disabled'}</TableCell>
      <TableCell><Button type="button" size="sm" variant="outline" disabled={disabled || (!row.eligible && !row.allocation?.enabled)}
        aria-label={`Review ${row.allocation?.enabled ? 'disabling' : 'enabling'} ${row.team.unit_name}`} onClick={() => onReview(row)}>Review</Button></TableCell>
    </TableRow>)}</TableBody>
  </Table>;
}

function AllocationPanel({ access, wardId, wardName }) {
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [cursors, setCursors] = useState([null]);
  const [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(null);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState(null);
  const active = useRef(null);
  const capture = useScopedNotifications(access.scope);
  useLayoutEffect(() => () => active.current?.abort(), []);
  const uncertainty = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const blocked = uncertainty.unavailable || uncertainty.entries.length > 0;
  const filter = { limit: 25, search: search || undefined, cursor: cursors.at(-1) || undefined };
  const directory = useQuery({
    queryKey: [...captureKeys.all, access.scope, hashQueryValue(wardId), hashQueryValue(JSON.stringify(filter))],
    queryFn: ({ signal }) => teamAllocationApi.list(wardId, filter, { signal }),
    enabled: open && access.canRecover,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const ready = access.canRecover && directory.isSuccess && directory.isFetchedAfterMount && !directory.isFetching;
  const current = ready && review && directory.data.data.find(row => row.team.unit_id === review.input.unit_id);
  const sameReview = current && current.unit_version === review.input.expected_unit_version
    && (current.allocation?.version ?? null) === review.input.expected_allocation_version
    && (current.eligible || !review.input.enabled);
  const plan = row => {
    setError(null);
    setConfirmed(false);
    setReview({ team: row.team, input: {
      client_request_id: crypto.randomUUID(), unit_id: row.team.unit_id, expected_unit_version: row.unit_version,
      expected_allocation_version: row.allocation?.version ?? null, enabled: !row.allocation?.enabled,
    } });
  };
  const operate = async (kind) => {
    if (active.current || !access.canRecover || (kind === 'write' && !access.canWrite)) return;
    const lease = capture();
    if (!lease.isCurrent()) return;
    const operation = new AbortController();
    active.current = operation;
    setPending(true);
    setError(null);
    try {
      if (kind === 'write') {
        const receipt = await teamAllocationApi.write(wardId, access.user.id, review.input, { signal: operation.signal });
        if (!lease.isCurrent() || operation.signal.aborted) return;
        setSaved({ receipt }); setReview(null); setUnknown(false); void directory.refetch();
      } else if (kind === 'recover') {
        const candidate = await wardPrimaryTeamAllocationRecoveryCandidate(wardId);
        if (!candidate || !lease.isCurrent() || operation.signal.aborted) throw new Error('The original allocation request is unavailable.');
        const found = await teamAllocationApi.original(wardId, access.user.id, candidate.requestId, { signal: operation.signal });
        if (!lease.isCurrent() || operation.signal.aborted) return;
        assertExactWriteRecoveryReviewCurrent(found.response, candidate.entryId);
        setSaved({ ...found, entryId: candidate.entryId });
      } else {
        assertExactWriteRecoveryReviewCurrent(saved.response, saved.entryId);
        await acknowledgeWriteReview(saved.entryId, currentNetworkPrincipal());
        if (!lease.isCurrent() || operation.signal.aborted) return;
        setSaved(null); setReview(null); setUnknown(false); void directory.refetch();
      }
    } catch (failure) {
      if (!lease.isCurrent() || operation.signal.aborted) return;
      setError(failure.message);
      if (kind === 'write') {
        if (failure.name === 'AllocationUnconfirmedError') setUnknown(true);
        else { setReview(null); setConfirmed(false); void directory.refetch(); }
      }
    } finally {
      active.current = null;
      if (lease.isCurrent() && !operation.signal.aborted) setPending(false);
    }
  };
  const close = () => { if (!pending) setOpen(false); };
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>Clinical team allocations</Button>
    <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl" onEscapeKeyDown={event => { if (pending) event.preventDefault(); }} onInteractOutside={event => { if (pending) event.preventDefault(); }}>
        <DialogHeader><DialogTitle>Clinical team allocations</DialogTitle><DialogDescription>{wardName}. Enabled units can be selected when a move into this ward is reviewed.</DialogDescription></DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {access.canRecover && saved ? <section aria-label="Original allocation result" className="space-y-3 rounded-lg border p-3">
            <p>{saved.receipt.team.unit_name} · {saved.receipt.allocation.enabled ? 'Enabled' : 'Disabled'}</p>
            {saved.entryId ? <Button type="button" disabled={pending} onClick={() => operate('acknowledge')}>Acknowledge original result</Button> : <Button type="button" variant="outline" onClick={() => setSaved(null)}>Back to allocations</Button>}
          </section> : access.canRecover && (blocked || unknown) ? <section aria-label="Allocation recovery" className="space-y-3 rounded-lg border p-3">
            <p>Check the original result before another change.</p>
            <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={pending} onClick={() => operate('recover')}>Check original result</Button>
              {unknown && review && <Button type="button" disabled={pending || !access.canWrite} onClick={() => operate('write')}>Retry unchanged request</Button>}</div>
          </section> : access.canRecover && review && ready ? <section aria-label="Review clinical team allocation" className="space-y-3 rounded-lg border p-3">
            <p>{review.input.enabled ? 'Enable' : 'Disable'} {review.team.unit_name} for {wardName}.</p>
            {!sameReview && <p role="alert">The ward or unit changed. Review the current allocation.</p>}
            <div className="flex items-center gap-2"><Checkbox id="ward-allocation-review" checked={confirmed} disabled={!sameReview || pending} onCheckedChange={value => setConfirmed(value === true)} /><Label htmlFor="ward-allocation-review">I reviewed this allocation</Label></div>
            <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={pending} onClick={() => { setReview(null); setConfirmed(false); }}>Back to allocations</Button><Button type="button" disabled={!sameReview || !confirmed || pending || !access.canWrite} onClick={() => operate('write')}>Confirm allocation</Button></div>
          </section> : <>
            <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); setSearch(searchText.trim()); setCursors([null]); }}>
              <div className="min-w-36 flex-1 space-y-2"><Label htmlFor="ward-allocation-search">Find a clinical unit</Label><Input id="ward-allocation-search" value={searchText} onChange={event => setSearchText(event.target.value)} maxLength={80} /></div>
              <Button type="submit" variant="outline" disabled={!access.canRecover}>Search</Button>
            </form>
            {!access.canRecover && <p role="status">Confirm current sign-in access to view allocations.</p>}
            {access.canRecover && directory.isError && <div className="space-y-2"><p role="alert">{directory.error.message || 'Could not load allocations.'}</p><Link className="text-sm underline" to="/settings/security">Open account security</Link></div>}
            {access.canRecover && !directory.isError && !ready && <p role="status">Loading clinical units…</p>}
            {ready && (directory.data.data.length ? <AllocationTable rows={directory.data.data} onReview={plan} disabled={!access.canWrite} /> : <p>No clinical units match this search.</p>)}
            {ready && <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" disabled={cursors.length < 2} onClick={() => setCursors(old => old.slice(0, -1))}>Previous</Button><Button type="button" size="sm" variant="outline" disabled={!directory.data.page.has_next} onClick={() => setCursors(old => [...old, directory.data.page.next_cursor])}>Next</Button></div>}
          </>}
        </div>
        <DialogFooter><Button type="button" variant="outline" onClick={close} disabled={pending}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

export default function WardPrimaryTeamAllocations({ wardId, wardName }) {
  const access = useOrganizationAccess();
  return access.canRead ? <AllocationPanel key={`${access.scope}:${wardId}`} {...{ access, wardId, wardName }} /> : null;
}
