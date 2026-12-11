import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { triageActionsFor, triageEntryStatus } from '../workflow';

const arrivalTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const acuityTone = { emergency: 'badge-chronicle-rose', urgent: 'badge-chronicle-amber', routine: 'badge-chronicle-sky' };

function chronicleLink(entry) {
  const base = `/patients/${entry.patient_id}`;
  return entry.encounter_id ? `${base}?${new URLSearchParams({ visit: entry.encounter_id })}` : base;
}

export function TriageWorkTable({ entries, onAction, cancelPending, canBookHandoff }) {
  return (
    <Table aria-label="Triage queue">
      <TableHeader>
        <TableColumn isRowHeader>Patient</TableColumn>
        <TableColumn>Acuity</TableColumn>
        <TableColumn>Arrived</TableColumn>
        <TableColumn>Status</TableColumn>
        <TableColumn>Assigned staff</TableColumn>
        <TableColumn>Actions</TableColumn>
      </TableHeader>
      <TableBody items={entries}>
        {(entry) => {
          const status = triageEntryStatus(entry, true);
          const actions = triageActionsFor(entry, true);

          return (
            <TableRow id={entry.id} textValue={entry.patient_name}>
              <TableCell>
                <Link className="font-medium text-primary underline-offset-4 hover:underline focus-visible:underline" to={chronicleLink(entry)}>
                  {entry.patient_name}
                </Link>
              </TableCell>
              <TableCell><Badge className={`capitalize ${acuityTone[entry.priority] ?? ''}`}>{entry.priority}</Badge></TableCell>
              <TableCell className="whitespace-nowrap font-mono text-xs">{arrivalTime.format(new Date(entry.created_at))}</TableCell>
              <TableCell className="capitalize">{status}</TableCell>
              <TableCell>{entry.assigned_to_name || '—'}</TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-2">
                  {actions.assess && <Button size="sm" onClick={() => onAction('assess', entry)}>Assess</Button>}
                  {actions.assign && <Button size="sm" variant="outline" onClick={() => onAction('assign', entry)}>{status === 'assigned' ? 'Reassign' : 'Assign'}</Button>}
                  {actions.cancel && <Button size="sm" variant="ghost" disabled={cancelPending} onClick={() => onAction('cancel', entry)}>Cancel</Button>}
                  {canBookHandoff && status === 'completed' && <Button size="sm" variant="outline" onClick={(event) => onAction('handoff', entry, event.currentTarget)}>Clinic handoff</Button>}
                </div>
              </TableCell>
            </TableRow>
          );
        }}
      </TableBody>
    </Table>
  );
}
