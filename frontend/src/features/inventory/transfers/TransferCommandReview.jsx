import { useEffect, useId, useRef, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { Button } from '@/components/ui/button';
import { markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { same } from '../catalog/model';
import { reviewStockTransfer, writeStockTransferCommand } from './commandApi';
import { transferActionLabels, transferCommandBody, transferStatusLabel } from './commandModel';

const consequences = {
  approve: 'Allow the approved quantity to be dispatched from the source.',
  dispatch: 'Move this quantity out of available stock at the source. Stock remains in transit until received.',
  receive: 'Check the batch, expiry and quantity of each lot that arrived. Confirming adds the dispatched quantities to available stock at the destination.',
  cancel: 'Close this transfer before dispatch.',
};

// Map only known, definitive transfer conflicts. An unknown write outcome must
// always go through original-receipt recovery, regardless of its HTTP status.
const transferConflicts = new Map([
  ['stock_transfer_insufficient_stock', 'The source does not have enough unexpired stock for the full transfer. Check available batches at the source.'],
  ['stock_transfer_references_unavailable', 'Check that both locations and the item are active and that the item is eligible for ordinary stock transfers.'],
  ['stock_transfer_unit_changed', 'The item unit has changed. Review the current item and the requested unit.'],
  ['stock_transfer_too_fragmented', 'Dispatch requires more than 500 source lots. Ask an inventory manager to review the batches.'],
  ['stock_transfer_status_conflict', 'The transfer status changed. Refresh the list and review its current status.'],
  ['stock_transfer_busy', 'Another operation is using this transfer or its stock. Refresh before trying again.'],
  ['stock_transfer_review_required', 'An inventory manager must review the recorded quantity and unit.'],
  ['stock_transfer_incomplete_evidence', 'The transfer is missing custody records. Ask an inventory manager to review it.'],
  ['stock_transfer_expired_in_transit', 'A lot expired in transit. Keep it out of available stock and request inventory review.'],
  ['stock_transfer_request_conflict', 'The request reference is already in use. Check the original transfer action.'],
]);

export function TransferCommandReceipt({ receipt }) {
  return <dl className="grid min-w-0 gap-2 text-sm">
    <div><dt className="text-muted-foreground">Transfer reference</dt><dd className="break-all font-mono">{receipt.transfer_id}</dd></div>
    <div><dt className="text-muted-foreground">Recorded action</dt><dd>{transferActionLabels[receipt.action]}</dd></div>
    <div><dt className="text-muted-foreground">Recorded status</dt><dd>{transferStatusLabel(receipt.status)}</dd></div>
    <div><dt className="text-muted-foreground">Recorded at</dt><dd><time dateTime={receipt.recorded_at}>{new Date(receipt.recorded_at).toLocaleString('en-GB', { timeZone: 'UTC' })} UTC</time></dd></div>
  </dl>;
}

function LocationEvidence({ title, id, locations }) {
  const name = locations.find(row => row.id === id)?.name;
  return <div><dt className="text-muted-foreground">{title}</dt><dd className="break-words">{name}</dd><dd className="break-all font-mono">{id}</dd></div>;
}

function TransferEvidence({ row, locations }) {
  return <dl className="grid min-w-0 gap-3 rounded-xl border p-4 text-sm sm:grid-cols-2">
    <div><dt className="text-muted-foreground">Transfer reference</dt><dd className="break-all font-mono">{row.id}</dd></div>
    <div><dt className="text-muted-foreground">Current status</dt><dd>{transferStatusLabel(row.status)}</dd></div>
    <div><dt className="text-muted-foreground">Item</dt><dd className="break-words">{row.item_name}</dd></div>
    <div><dt className="text-muted-foreground">Quantity and recorded unit</dt><dd className="whitespace-pre-wrap break-all">{row.quantity} <code>{JSON.stringify(row.requested_unit)}</code></dd></div>
    <LocationEvidence title="Source" id={row.from_location_id} locations={locations} />
    <LocationEvidence title="Destination" id={row.to_location_id} locations={locations} />
  </dl>;
}

const lotsPerPage = 20;

function DispatchedLots({ lots }) {
  const [page, setPage] = useState(0);
  const pageCount = Math.ceil(lots.length / lotsPerPage);
  return <section className="grid min-w-0 gap-2">
    <h3 className="text-sm font-semibold">Dispatched lots</h3>
    <Table aria-label="Dispatched lots" size="sm" selectionMode="none" className="!min-w-0">
      <TableHeader>
        <TableColumn isRowHeader>Lot</TableColumn>
        <TableColumn>Batch</TableColumn>
        <TableColumn>Expiry</TableColumn>
        <TableColumn>Quantity</TableColumn>
      </TableHeader>
      <TableBody>{lots.slice(page * lotsPerPage, (page + 1) * lotsPerPage).map(lot => <TableRow key={lot.allocation_no} id={lot.allocation_no}>
        <TableCell>{lot.allocation_no}</TableCell>
        <TableCell className="break-all whitespace-pre-wrap">{lot.batch_number || 'Unlabelled'}</TableCell>
        <TableCell className="break-all">{lot.expires_on ?? 'Unknown'}</TableCell>
        <TableCell className="break-all">{lot.dispatched}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {pageCount > 1 && <nav aria-label="Dispatched lot pages" className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous lots</Button>
      <span role="status" className="text-sm">Page {page + 1} of {pageCount}</span>
      <Button type="button" variant="outline" disabled={page === pageCount - 1} onClick={() => setPage(page + 1)}>Next lots</Button>
    </nav>}
  </section>;
}

const unknown = 'This action may already be recorded. Close this review and check its original result.';
const changed = 'Transfer access changed. Refresh and review it again.';
const custodyUnavailable = 'Dispatched lots could not be confirmed. Refresh the transfer and review it again.';

export function TransferCommandReview({ selection, scope, locations, blocked, onClose, onRecorded, onReadState }) {
  const { row, action } = selection;
  const description = useId();
  const [state, setState] = useState({ phase: 'loading' });
  const operation = useRef(null);
  const capture = useScopedNotifications(scope);

  useEffect(() => {
    const controller = new AbortController();
    const lease = capture();
    operation.current = controller;
    if (!lease.isCurrent()) {
      onReadState?.();
      return () => controller.abort();
    }
    reviewStockTransfer(row, action, controller.signal).then((value) => {
      if (!controller.signal.aborted && operation.current === controller) {
        if (lease.isCurrent()) setState({ phase: 'ready', value, lease });
        else onReadState?.();
      }
    }).catch(() => {
      if (!controller.signal.aborted && operation.current === controller && lease.isCurrent()) {
        setState({ phase: 'failed', message: action === 'receive' ? custodyUnavailable
          : 'The current transfer could not be confirmed. Refresh the list and review it again.' });
      }
    }).finally(() => { if (operation.current === controller) operation.current = null; });
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [action, row, capture, onReadState]);

  const confirm = async () => {
    if (blocked || state.phase !== 'ready' || operation.current) return;
    const lease = capture();
    if (!lease.isCurrent() || !state.lease.isCurrent()) return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ phase: 'submitting' });
    let response;
    let sent = false;
    try {
      const reviewed = await reviewStockTransfer(state.value.transfer, action, controller.signal);
      if (controller.signal.aborted || operation.current !== controller) return;
      if (!lease.isCurrent()) { setState({ phase: 'failed', message: changed }); onReadState?.(); return; }
      if (action === 'receive' && !same(state.value.lots, reviewed.lots)) {
        setState({ phase: 'failed', message: custodyUnavailable });
        return;
      }
      const { id, status } = reviewed.transfer;
      const command = { transferId: id, body: transferCommandBody(crypto.randomUUID(), action, status) };
      sent = true;
      const result = await writeStockTransferCommand(command, controller.signal);
      response = result.response;
      if (controller.signal.aborted || operation.current !== controller || !lease.isCurrent()) {
        markWriteResponseUncertain(response);
        if (operation.current === controller) { setState({ phase: 'failed', message: unknown }); onReadState?.(); }
        return;
      }
      setState({ phase: 'recorded', receipt: result.receipt });
      onRecorded(result.receipt, reviewed.transfer);
    } catch (error) {
      if (controller.signal.aborted || operation.current !== controller) return;
      if (!lease.isCurrent()) { setState({ phase: 'failed', message: sent ? unknown : changed }); onReadState?.(); return; }
      if (!sent && action === 'receive') {
        setState({ phase: 'failed', message: custodyUnavailable });
        return;
      }
      const code = String(error.data?.error?.code || '');
      const uncertain = sent && (Boolean(response) || error.status === 0 || error.status >= 500 || code.endsWith('_unconfirmed'));
      setState({ phase: 'failed', message: uncertain ? unknown : error.status === 409
        ? transferConflicts.get(code) ?? 'The transfer could not advance. Refresh it to check its current status, stock and location eligibility.'
        : 'The transfer action could not be submitted. Refresh and review it again.' });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  };

  const pending = state.phase === 'submitting';
  const ready = state.phase === 'ready' && state.lease.isCurrent();
  const close = () => { if (!pending) onClose(); };
  return <ModalOverlay isOpen isDismissable={!pending} isKeyboardDismissDisabled={pending} onOpenChange={open => { if (!open) close(); }} className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
    <Modal className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-2xl border bg-background p-4 shadow-xl sm:p-6">
      <Dialog aria-describedby={description} className="grid min-w-0 gap-4 outline-none">
        <Heading slot="title" className="text-lg font-semibold">{transferActionLabels[action]}</Heading>
        <p id={description} className="text-sm text-muted-foreground">{consequences[action]}</p>
        {state.phase === 'loading' && <p role="status">Checking the current transfer…</p>}
        {state.phase === 'ready' && !ready && <p role="alert">{changed}</p>}
        {ready && <TransferEvidence row={state.value.transfer} locations={locations} />}
        {ready && state.value.lots && <DispatchedLots lots={state.value.lots} />}
        {state.phase === 'submitting' && <p role="status">Recording transfer action…</p>}
        {state.phase === 'failed' && <p role="alert">{state.message}</p>}
        {state.phase === 'recorded' && <><p role="status" className="font-medium">Transfer action recorded</p><TransferCommandReceipt receipt={state.receipt} /></>}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>Close review</Button>
          {ready && <Button type="button" disabled={blocked} onClick={confirm}>Confirm {transferActionLabels[action].toLowerCase()}</Button>}
        </div>
      </Dialog>
    </Modal>
  </ModalOverlay>;
}
