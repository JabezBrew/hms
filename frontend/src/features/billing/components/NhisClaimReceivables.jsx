import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { formatNhisAmount } from '../nhisMoney';

const BALANCES = [
  ['amount_minor', 'Claimed amount'],
  ['payer_receivable_minor', 'Payer receivable'],
  ['patient_liability_minor', 'Patient liability'],
  ['written_off_minor', 'Written off'],
];

const reconciliationDate = new Intl.DateTimeFormat('en-GH', { dateStyle: 'medium' });

export function NhisClaimReceivables({ claim }) {
  const reconciledAt = Date.parse(claim.reconciled_at);

  return (
    <div className="space-y-2">
      <Table className="min-w-0!" aria-label="Claim receivables" size="sm" selectionMode="none">
        <TableHeader>
          <TableColumn id="balance" isRowHeader>Claim balance</TableColumn>
          <TableColumn id="amount" className="text-right!">Amount</TableColumn>
        </TableHeader>
        <TableBody>
          {BALANCES.map(([key, label]) => (
            <TableRow key={key} id={key}>
              <TableCell>{label}</TableCell>
              <TableCell className="text-right! tabular-nums">{formatNhisAmount(claim[key], claim.currency)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-sm text-muted-foreground">
        {Number.isFinite(reconciledAt)
          ? <>Reconciled on <time dateTime={claim.reconciled_at}>{reconciliationDate.format(reconciledAt)}</time></>
          : 'No reconciliation date recorded.'}
      </p>
    </div>
  );
}
