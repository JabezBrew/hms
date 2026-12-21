import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useTriageActions } from '@/hooks/useVisitQueries';
import { useAuth } from '@/lib/auth';
import { keyWith } from '@/shared/lib/queryKeys';
import { getTriageAssignmentStaff } from '../api';
import { triageActionsFor } from '../workflow';
import { TriageDialogContent } from './TriageDialogContent';

export function TriageStaffAssignmentDialog({ entry, onClose }) {
  const { user, facilityCode } = useAuth();
  const scope = useAuthScope(user);

  if (!facilityCode || !triageActionsFor(entry, true).assign) return null;

  return <StaffAssignmentForm key={`${scope}:${entry.id}`} entry={entry} onClose={onClose} scope={scope} />;
}

function StaffAssignmentForm({ entry, onClose, scope }) {
  const staffId = useId();
  const [selectedUserId, setSelectedUserId] = useState('');
  const [cursors, setCursors] = useState([null]);
  const cursor = cursors.at(-1);
  const { assignToClinic: assignment } = useTriageActions();
  const staff = useQuery({
    queryKey: keyWith('triage-assignment-staff', scope, cursor),
    queryFn: ({ signal }) => getTriageAssignmentStaff(cursor, signal),
    retry: false,
  });

  const staffRows = staff.isSuccess && !staff.isFetching ? staff.data.data : [];
  const selectedStaff = staffRows.find((member) => member.user_id === selectedUserId);
  const nextCursor = staff.isSuccess ? staff.data.nextCursor : null;
  const canAssign = Boolean(selectedStaff) && !assignment.isPending;

  const changePage = (nextCursors) => {
    setSelectedUserId('');
    setCursors(nextCursors);
  };

  const submit = (event) => {
    event.preventDefault();
    if (!canAssign) return;

    assignment.mutate({ id: entry.id, assigned_to_user_id: selectedStaff.user_id }, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !assignment.isPending) onClose(); }}>
      <TriageDialogContent title="Assign Triage" entry={entry}>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          {entry.assigned_to_name && <p className="text-sm">Currently assigned to {entry.assigned_to_name}</p>}
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={staffId}>Staff member</Label>
            <Select value={selectedStaff?.user_id ?? ''} onValueChange={setSelectedUserId} disabled={assignment.isPending || !staffRows.length}>
              <SelectTrigger id={staffId} className="w-full">
                <SelectValue placeholder="Select staff" />
              </SelectTrigger>
              <SelectContent>
                {staffRows.map((member) => (
                  <SelectItem key={member.user_id} value={member.user_id}>
                    {[member.display_name || 'Unnamed staff', member.position, member.employee_id].filter(Boolean).join(' · ')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {staff.isFetching && <p role="status" className="text-sm text-muted-foreground">Loading staff…</p>}
            {staff.isError && (
              <Alert variant="destructive">
                <AlertDescription>Staff could not be loaded.</AlertDescription>
                <Button type="button" variant="outline" size="sm" onClick={() => { setSelectedUserId(''); staff.refetch(); }}>Retry staff list</Button>
              </Alert>
            )}
            {staff.isSuccess && !staff.isFetching && !staffRows.length && (
              <p className="text-sm text-muted-foreground">No active staff on this page.</p>
            )}
          </div>
          {(cursors.length > 1 || nextCursor) && (
            <nav aria-label="Staff directory pages" className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={staff.isFetching || assignment.isPending || cursors.length === 1} onClick={() => changePage(cursors.slice(0, -1))}>Previous staff</Button>
              <Button type="button" variant="outline" size="sm" disabled={staff.isFetching || assignment.isPending || !nextCursor} onClick={() => changePage([...cursors, nextCursor])}>Next staff</Button>
            </nav>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={assignment.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!canAssign}>{assignment.isPending ? 'Assigning…' : 'Assign'}</Button>
          </DialogFooter>
        </form>
      </TriageDialogContent>
    </Dialog>
  );
}
