import { Button } from '@/components/ui/button';
import { ChronicleIntentLink } from '@/features/patients/components/ChronicleIntentLink';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { TriageAcuityBadge } from './TriageAcuityBadge';
import { triageActionsFor, triageEntryStatus } from '../workflow';

const arrivalDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const arrivalTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

export function TriageWorkTable({ entries, onAction, cancelPending, canBookHandoff, isPreviousPage = false }) {
  return (
    <Table aria-label="Triage queue" size="sm" stickyColumn={1}>
      <TableHeader>
        <TableColumn isRowHeader>Patient</TableColumn>
        <TableColumn>Acuity</TableColumn>
        <TableColumn>Arrived</TableColumn>
        <TableColumn>Status &amp; staff</TableColumn>
        <TableColumn>Actions</TableColumn>
      </TableHeader>
      <TableBody items={entries} dependencies={[isPreviousPage, canBookHandoff, cancelPending]}>
        {(entry) => {
          const status = triageEntryStatus(entry, true);
          const actions = triageActionsFor(entry, true);
          const arrival = new Date(entry.created_at);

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
                {entry.patient_identifier && <span className="block font-mono text-xs text-muted-foreground">{entry.patient_identifier}</span>}
              </TableCell>
              <TableCell><TriageAcuityBadge acuity={entry.priority} /></TableCell>
              <TableCell className="whitespace-nowrap">
                <time dateTime={entry.created_at} className="font-mono tabular-nums">
                  {arrivalTime.format(arrival)}
                  <span className="block text-xs text-muted-foreground">{arrivalDate.format(arrival)}</span>
                </time>
              </TableCell>
              <TableCell className="min-w-28 [overflow-wrap:anywhere]">
                <span className="capitalize">{status}</span>
                {entry.assigned_to_name && <span className="block text-muted-foreground">{entry.assigned_to_name}</span>}
              </TableCell>
              <TableCell>
                <div className="flex gap-1.5">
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
