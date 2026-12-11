import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { publishFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { nhisSettlementApi } from '../api/nhisSettlement';
import { nhisSettlementKeys, useNhisSettlementAccess } from '../hooks/useNhisSettlementAccess';
import { useNhisSettlementCommand } from '../hooks/useNhisSettlementCommand';
import { formatNhisAmount, parseNhisAmount } from '../nhisMoney';
import { settlementDay, settlementReference, submissionReadiness } from '../nhisSettlementContract';

const submissionIssues = {
  missing_export_record: 'This batch needs a saved NHIS export record.',
  ineligible_claims: 'Every claim needs Ready status and a positive payer balance.',
};

export function NhisSettlementCredential({ access, onVerify }) {
  if (access.checking) return <p role="status">Checking current identity…</p>;
  if (!access.enrolled) return <p className="text-sm">An enrolled passkey is required. <Link to="/settings/security" className="text-primary underline">Open account security</Link></p>;
  if (access.readOnly) return <p className="text-sm">This connection has read-only access.</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm">Confirm your identity with a passkey to continue.</p>
      <Button type="button" variant="outline" onClick={onVerify}>Verify identity</Button>
    </div>
  );
}

export function NhisSettlementResult({ receipt, kind }) {
  const { result, reviewed_input: input } = receipt;
  return (
    <Alert role="status">
      <AlertTitle>{kind === 'submission' ? 'Submission record saved' : 'Remittance posted'}</AlertTitle>
      <AlertDescription className="[overflow-wrap:anywhere]">
        {kind === 'submission' ? <p>{result.batch_number} · {input.submission_reference}</p> : (
          <p>{result.reference} · {formatNhisAmount(result.total_paid_minor, result.currency)} · {input.allocations.length} claim{input.allocations.length === 1 ? '' : 's'}</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function NhisSettlementDialog({ batchId, onClose, onRecorded, returnFocus }) {
  const access = useNhisSettlementAccess(true);
  const command = useNhisSettlementCommand(access, onRecorded);
  const review = useQuery({
    queryKey: nhisSettlementKeys.detail(hashQueryValue(JSON.stringify([access.scope, batchId, access.canRead]))),
    queryFn: async ({ signal }) => {
      access.assertRead();
      const selected = await nhisSettlementApi.review(batchId, access.assertRead, signal);
      access.assertRead();
      return selected;
    },
    enabled: access.canRead,
    gcTime: 0,
    retry: false,
    structuralSharing: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const whenCurrent = access.canRead && review.isFetchedAfterMount && !review.isFetching && !review.isError ? review.data : null;
  const kind = whenCurrent?.status === 'exported' ? 'submission' : 'remittance';
  const close = () => { if (!command.busy()) onClose(command.unknown); };
  const verify = () => { publishFactorRequirement(access.scope); close(); };
  function content() {
    if (!access.canRead) return <p role="status">Batch access could not be confirmed.</p>;
    if (command.receipt && access.canRecover) {
      return <NhisSettlementResult receipt={command.receipt} kind={'submitted_at' in command.receipt.result ? 'submission' : 'remittance'} />;
    }
    if (command.unknown) return <Alert variant="destructive"><AlertDescription>{command.error}</AlertDescription></Alert>;
    if (command.pending) return <p role="status">Saving the reviewed NHIS record…</p>;
    if (review.isError) return <Alert variant="destructive"><AlertDescription>Batch review is unavailable. <Button type="button" size="sm" variant="outline" onClick={() => review.refetch()}>Reload batch review</Button></AlertDescription></Alert>;
    if (!whenCurrent) return <p role="status">Loading the current batch…</p>;
    if (!['exported', 'submitted'].includes(whenCurrent.status)) return <p role="status">The batch has no submission or payment to record.</p>;
    const submissionIssue = kind === 'submission' && submissionIssues[submissionReadiness(whenCurrent)];
    if (submissionIssue) return <p role="status">{submissionIssue}</p>;
    if (kind === 'remittance' && !whenCurrent.submission_reference) return <p role="status">This historical batch has no verified submission record.</p>;
    if (!access.canWrite) return <NhisSettlementCredential access={access} onVerify={verify} />;
    return <NhisSettlementForm key={review.dataUpdatedAt} source={whenCurrent} kind={kind} command={command} today={access.currentDay} reload={() => { command.resetError(); void review.refetch(); }} />;
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-4xl"
        onEscapeKeyDown={(event) => { if (command.busy()) event.preventDefault(); }}
        onInteractOutside={(event) => { if (command.busy()) event.preventDefault(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus?.(); }}>
        <DialogHeader>
          <DialogTitle>NHIS batch settlement</DialogTitle>
          <DialogDescription>Record a payer submission made outside HMS, or post a received remittance to claim balances.</DialogDescription>
        </DialogHeader>
        {content()}
        <DialogFooter><Button type="button" variant="outline" disabled={command.pending} onClick={close}>{command.unknown ? 'Close and check original result' : 'Close settlement review'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NhisSettlementForm({ source, kind, command, reload, today }) {
  const id = useId();
  const [reference, setReference] = useState('');
  const [total, setTotal] = useState('');
  const [entries, setEntries] = useState({});
  const [reviewed, setReviewed] = useState(null);
  const eligible = source.claims.filter((claim) => claim.status === 'submitted' && claim.payer_receivable_minor > 0);
  const paying = eligible.filter((claim) => entries[claim.claim_id]?.amount?.trim());
  const isSubmission = kind === 'submission';
  const parsedTotal = parseNhisAmount(total);
  const allocations = paying.map((claim) => ({
    claim_id: claim.claim_id,
    expected_payer_receivable_minor: claim.payer_receivable_minor,
    paid_amount_minor: parseNhisAmount(entries[claim.claim_id].amount),
    paid_date: entries[claim.claim_id].date ?? '',
  }));
  const linesValid = allocations.length > 0 && allocations.every((line) => line.paid_amount_minor !== null
    && line.paid_amount_minor <= line.expected_payer_receivable_minor && settlementDay(line.paid_date) && line.paid_date <= today);
  const allocated = allocations.reduce((sum, value) => sum + (value.paid_amount_minor ?? 0), 0);
  const valid = settlementReference(reference.trim())
    && (isSubmission || (linesValid && Number.isSafeInteger(allocated) && allocated === parsedTotal));
  const changeEntry = (claimId, patch) => setEntries((current) => ({ ...current, [claimId]: { ...current[claimId], ...patch } }));
  const prepare = (event) => {
    event.preventDefault();
    if (!valid || command.busy()) return;
    const client_request_id = crypto.randomUUID();
    setReviewed(isSubmission
      ? { client_request_id, expected_export_checksum: source.export_checksum, submission_reference: reference.trim() }
      : { client_request_id, batch_id: source.batch_id, reference: reference.trim(), currency: source.currency, total_paid_minor: parsedTotal, allocations });
  };
  return (
    <div className="space-y-4">
      {isSubmission ? <div className="space-y-2">
        <p className="font-medium text-foreground">{source.batch_number} · {source.claims.length} {source.claims.length === 1 ? 'claim' : 'claims'}</p>
        <dl className="space-y-1 text-sm">
          <dt>Saved export record checksum</dt>
          <dd className="break-all font-mono text-xs text-muted-foreground">{source.export_checksum}</dd>
        </dl>
      </div> : <p className="font-medium text-foreground">{source.batch_number}</p>}
      {command.error && <Alert variant="destructive"><AlertDescription>{command.error} <Button type="button" variant="outline" size="sm" onClick={reload}>Reload batch review</Button></AlertDescription></Alert>}
      {reviewed ? (
        <div className="space-y-3">
          <h3 className="font-medium">{isSubmission ? 'Review the external submission' : 'Review the payment allocations'}</h3>
          <p className="break-words text-sm">{isSubmission ? reviewed.submission_reference : `${reviewed.reference} · ${formatNhisAmount(reviewed.total_paid_minor, source.currency)}`}</p>
          {!isSubmission && <SettlementAllocationReview currency={source.currency} claims={paying} allocations={reviewed.allocations} />}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={command.pending} onClick={() => setReviewed(null)}>Edit details</Button>
            <Button type="button" disabled={command.pending || Boolean(command.error)} onClick={() => command.record(kind, source, reviewed)}>
              {command.pending ? 'Saving…' : isSubmission ? 'Save submission record' : 'Post remittance'}
            </Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={prepare}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor={`${id}-reference`}>{isSubmission ? 'Payer submission reference' : 'Payer remittance reference'}</Label>
              <Input id={`${id}-reference`} required maxLength={320} value={reference} onChange={(event) => setReference(event.target.value)} />
            </div>
            {!isSubmission && <div className="space-y-2"><Label htmlFor={`${id}-total`}>Remittance total ({source.currency})</Label>
              <Input id={`${id}-total`} required inputMode="decimal" maxLength={17} value={total} onChange={(event) => setTotal(event.target.value)} />
            </div>}
          </div>
          {isSubmission ? <p className="text-sm text-muted-foreground">Enter the reference from the accepted payer submission.</p> : <>
            <SettlementAllocationInputs currency={source.currency} rows={eligible} entries={entries} today={today} changeEntry={changeEntry} />
            <p className="text-sm text-muted-foreground" aria-live="polite">{formatNhisAmount(allocated, source.currency)} allocated. The allocated amount must equal the remittance total.</p>
            {paying.length > 0 && !linesValid && <p role="status" className="text-sm text-destructive">Enter a dated positive payment within the current receivable for each paid claim.</p>}
          </>}
          <Button type="submit" disabled={!valid || Boolean(command.error)}>{isSubmission ? 'Review submission record' : 'Review remittance'}</Button>
        </form>
      )}
    </div>
  );
}

function SettlementAllocationInputs({ currency, rows, entries, today, changeEntry }) {
  if (!rows.length) return <p role="status">No submitted claims have a payable balance.</p>;
  return (
    <Table aria-label="Remittance allocations" selectionMode="none" size="sm">
      <TableHeader>
        <TableColumn isRowHeader>Claim</TableColumn><TableColumn>Payer receivable</TableColumn>
        <TableColumn>Payment ({currency})</TableColumn><TableColumn>Payment date</TableColumn>
      </TableHeader>
      <TableBody items={rows} dependencies={[entries]}>
        {(row) => <TableRow id={row.claim_id} textValue={row.claim_number}>
          <TableCell>{row.claim_number}{row.invoice_number && <p className="text-xs text-muted-foreground">{row.invoice_number}</p>}</TableCell>
          <TableCell>{formatNhisAmount(row.payer_receivable_minor, currency)}</TableCell>
          <TableCell><Input className="min-w-24" aria-label={`Payment amount for claim ${row.claim_number}`} inputMode="decimal" maxLength={17} value={entries[row.claim_id]?.amount ?? ''} onChange={(event) => changeEntry(row.claim_id, { amount: event.target.value })} /></TableCell>
          <TableCell><Input className="min-w-32" aria-label={`Payment date for claim ${row.claim_number}`} type="date" max={today} value={entries[row.claim_id]?.date ?? ''} onChange={(event) => changeEntry(row.claim_id, { date: event.target.value })} /></TableCell>
        </TableRow>}
      </TableBody>
    </Table>
  );
}

function SettlementAllocationReview({ currency, claims, allocations }) {
  const byClaimId = new Map(claims.map((claim) => [claim.claim_id, claim.claim_number]));
  return (
    <Table aria-label="Reviewed payments" selectionMode="none" size="sm">
      <TableHeader>
        <TableColumn isRowHeader>Claim</TableColumn><TableColumn>Payment</TableColumn><TableColumn>Date</TableColumn>
      </TableHeader>
      <TableBody items={allocations}>
        {(line) => <TableRow id={line.claim_id} textValue={byClaimId.get(line.claim_id)}>
          <TableCell>{byClaimId.get(line.claim_id)}</TableCell>
          <TableCell>{formatNhisAmount(line.paid_amount_minor, currency)}</TableCell>
          <TableCell><time dateTime={line.paid_date}>{line.paid_date}</time></TableCell>
        </TableRow>}
      </TableBody>
    </Table>
  );
}
