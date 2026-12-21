import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChronicleIntentLink } from '@/features/patients/components/ChronicleIntentLink';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { triageActionsFor, triageEntryStatus } from '../workflow';

const arrivalTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const acuityTone = { emergency: 'badge-chronicle-rose', urgent: 'badge-chronicle-amber', routine: 'badge-chronicle-sky' };

export function TriageWorkTable({ entries, onAction, cancelPending, canBookHandoff, isPreviousPage = false }) {
  return (
    <Table aria-label="Triage queue" stickyColumn={1}>
      <TableHeader>
        <TableColumn isRowHeader>Patient</TableColumn>
        <TableColumn>Acuity</TableColumn>
        <TableColumn>Arrived</TableColumn>
        <TableColumn>Status</TableColumn>
        <TableColumn>Assigned staff</TableColumn>
        <TableColumn>Actions</TableColumn>
      </TableHeader>
      <TableBody items={entries} dependencies={[isPreviousPage, canBookHandoff, cancelPending]}>
        {(entry) => {
          const status = triageEntryStatus(entry, true);
          const actions = triageActionsFor(entry, true);

          return (
            <TableRow id={entry.id} textValue={entry.patient_name}>
              <TableCell>
                {isPreviousPage ? (
                  <span className="font-medium">{entry.patient_name}</span>
                ) : (
                  <ChronicleIntentLink
                    className="font-medium text-primary underline-offset-4 hover:underline focus-visible:underline"
                    patientId={entry.patient_id}
                    encounterId={entry.encounter_id}
                  >
                    {entry.patient_name}
                  </ChronicleIntentLink>
                )}
                {entry.patient_identifier && <span className="block text-xs text-muted-foreground">{entry.patient_identifier}</span>}
              </TableCell>
              <TableCell><Badge className={`capitalize ${acuityTone[entry.priority] ?? ''}`}>{entry.priority}</Badge></TableCell>
              <TableCell className="whitespace-nowrap font-mono text-xs">{arrivalTime.format(new Date(entry.created_at))}</TableCell>
              <TableCell className="capitalize">{status}</TableCell>
              <TableCell>{entry.assigned_to_name || '—'}</TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-2">
                  {actions.assess && <Button size="sm" disabled={isPreviousPage} onClick={() => onAction('assess', entry)}>Assess</Button>}
                  {actions.assign && <Button size="sm" variant="outline" disabled={isPreviousPage} onClick={() => onAction('assign', entry)}>{status === 'assigned' ? 'Reassign' : 'Assign'}</Button>}
                  {actions.cancel && <Button size="sm" variant="ghost" disabled={isPreviousPage || cancelPending} onClick={() => onAction('cancel', entry)}>Cancel</Button>}
                  {canBookHandoff && status === 'completed' && <Button size="sm" variant="outline" disabled={isPreviousPage} onClick={(event) => onAction('handoff', entry, event.currentTarget)}>Clinic handoff</Button>}
                </div>
              </TableCell>
            </TableRow>
          );
        }}
      </TableBody>
    </Table>
  );
}
