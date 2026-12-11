import { useId, useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TransferExceptionReceipt } from './TransferExceptionReceipt';
import { countsForLot, eligibleSourceReturn, exceptionReasons, isolationCounts } from './exceptionModel';
import { useTransferExceptionReview } from './useTransferExceptionReview';

const pageSize = 20;

function LotEvidence({ lot }) {
  return <div className="grid gap-1 text-sm">
    <p className="break-words">{lot.batch_number || 'Unlabelled lot'} · Allocation {lot.allocation_no}</p>
    <p>Dispatched {lot.dispatched} · Expiry {lot.expires_on || 'Unknown'}</p>
  </div>;
}

function TransferFacts({ row, review, locations }) {
  const name = id => locations.find(location => location.id === id)?.name;
  return <dl className="grid gap-3 rounded-xl border p-4 text-sm sm:grid-cols-2">
    <div><dt className="text-muted-foreground">Item</dt><dd className="break-words">{row.item_name}</dd></div>
    <div><dt className="text-muted-foreground">Recorded unit</dt><dd><code className="break-all whitespace-pre-wrap">{JSON.stringify(review.requested_unit)}</code></dd></div>
    <div><dt className="text-muted-foreground">Source location reference</dt><dd className="break-words">{name(review.from_location_id)}</dd><dd className="break-all font-mono">{review.from_location_id}</dd></div>
    <div><dt className="text-muted-foreground">Destination location reference</dt><dd className="break-words">{name(review.to_location_id)}</dd><dd className="break-all font-mono">{review.to_location_id}</dd></div>
  </dl>;
}

function IsolationForm({ review, submit, blocked }) {
  const [page, setPage] = useState(0), [reason, setReason] = useState(''), [drafts, setDrafts] = useState({}), [attested, setAttested] = useState(false);
  const id = useId();
  const valid = review.lots.filter(lot => countsForLot(lot, drafts[lot.allocation_no])).length;
  const pages = Math.ceil(review.lots.length / pageSize);
  const change = (lot, key, value) => {
    setDrafts(previous => ({ ...previous, [lot]: { ...previous[lot], [key]: value } }));
    setAttested(false);
  };
  return <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (attested && valid === review.lots.length) void submit({ reason, drafts }); }}>
    <label className="grid gap-1 text-sm" htmlFor={id}>Reason
      <select id={id} value={reason} onChange={event => { setReason(event.target.value); setAttested(false); }}
        className="min-h-10 rounded-md border bg-background px-3" required>
        <option value="">Choose a reason</option>
        {[...exceptionReasons].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    {review.lots.slice(page * pageSize, (page + 1) * pageSize).map(lot => <fieldset key={lot.allocation_no} className="grid gap-2 rounded-xl border p-3">
      <legend className="px-1 text-sm font-medium">Allocation {lot.allocation_no}</legend>
      <LotEvidence lot={lot} />
      <div className="grid gap-2 sm:grid-cols-3">
        {Object.entries(isolationCounts).map(([key, label]) => <label key={key} className="grid gap-1 text-sm">
          {label}
          <Input type="text" inputMode="numeric" pattern="[0-9]+" value={drafts[lot.allocation_no]?.[key] ?? ''}
            onChange={event => change(lot.allocation_no, key, event.target.value)} />
        </label>)}
      </div>
    </fieldset>)}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="status" className="text-sm">{valid} of {review.lots.length} lots accounted for</p>
      {pages > 1 && <nav aria-label="Dispatched lot pages" className="flex items-center gap-2">
        <Button type="button" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous lots</Button>
        <span className="text-sm">{page + 1} / {pages}</span>
        <Button type="button" variant="outline" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>Next lots</Button>
      </nav>}
    </div>
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" checked={attested} onChange={event => setAttested(event.target.checked)} />
      I checked every lot and physically separated the units recorded as isolated.
    </label>
    <Button type="submit" disabled={blocked || !reason || valid !== review.lots.length || !attested}>Record isolation and close transfer</Button>
  </form>;
}

function SourceReturnForm({ review, day, submit, blocked, confirmCredentials }) {
  const [allocation, setAllocation] = useState(''), [count, setCount] = useState(''), [attested, setAttested] = useState(false);
  if (review.reason !== 'quantity_discrepancy') return null;
  if (review.recorded_by_current_actor) return <p className="text-sm">A different manager must physically verify and release eligible stock at the source.</p>;
  const isolated = review.lots.filter(lot => lot.isolated_at_source > 0 && !lot.source_return_released && lot.expires_on);
  if (isolated.length === 0) return <p className="text-sm">No source-isolated lots with a recorded expiry remain for review.</p>;
  if (!day) return <div className="grid gap-2">
    <p className="text-sm">Current credentials are required before returning a verified lot to available stock.</p>
    {confirmCredentials && <Button type="button" variant="outline" onClick={confirmCredentials}>Confirm current credentials</Button>}
  </div>;
  const eligible = isolated.filter(lot => eligibleSourceReturn(lot, review, day));
  if (eligible.length === 0) return <p className="text-sm">The remaining source-isolated lots have expired.</p>;
  const chosen = eligible.find(lot => String(lot.allocation_no) === allocation);
  const exactCount = chosen && /^\d+$/.test(count) && Number(count) === chosen.isolated_at_source;
  return <form className="grid gap-3 border-t pt-4" onSubmit={event => { event.preventDefault(); if (exactCount && attested) void submit({ allocation, count }); }}>
    <h3 className="font-semibold">Release verified stock at the source</h3>
    <label className="grid gap-1 text-sm">Source-isolated lot
      <select value={allocation} onChange={event => { setAllocation(event.target.value); setCount(''); setAttested(false); }}
        className="min-h-10 rounded-md border bg-background px-3" required>
        <option value="">Choose a lot</option>
        {eligible.map(lot => <option key={lot.allocation_no} value={lot.allocation_no}>{lot.batch_number || 'Unlabelled lot'} · Allocation {lot.allocation_no}</option>)}
      </select>
    </label>
    {chosen && <>
      <LotEvidence lot={chosen} />
      <p className="text-sm">Recorded at source {chosen.isolated_at_source}</p>
      <label className="grid gap-1 text-sm">Independently counted at source
        <Input type="text" inputMode="numeric" pattern="[0-9]+" value={count} onChange={event => { setCount(event.target.value); setAttested(false); }} required />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={attested} onChange={event => setAttested(event.target.checked)} />
        I physically verified this exact lot, expiry, condition and quantity at the source.
      </label>
    </>}
    <Button type="submit" disabled={blocked || !exactCount || !attested}>Release to source stock</Button>
  </form>;
}

function RecordedIsolation({ review }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(review.lots.length / pageSize);
  return <section aria-label="Recorded isolation" className="grid gap-3">
    <p className="text-sm font-medium">{exceptionReasons.get(review.reason)}</p>
    <ul className="grid gap-2">
      {review.lots.slice(page * pageSize, (page + 1) * pageSize).map(lot => <li key={lot.allocation_no} className="grid gap-2 rounded-xl border p-3">
        <LotEvidence lot={lot} />
        <dl className="grid grid-cols-3 gap-2 text-xs">
          {Object.entries(isolationCounts).map(([key, label]) => <div key={key}><dt className="text-muted-foreground">{label}</dt><dd>{lot[key]}</dd></div>)}
        </dl>
        {lot.source_return_released && <p className="text-sm">Source stock release recorded</p>}
      </li>)}
    </ul>
    {pages > 1 && <nav aria-label="Recorded lot pages" className="flex items-center gap-2">
      <Button type="button" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous lots</Button>
      <span className="text-sm">{page + 1} / {pages}</span>
      <Button type="button" variant="outline" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>Next lots</Button>
    </nav>}
  </section>;
}

export function TransferExceptionReview({ selection, scope, locations, blocked, onClose, onRecorded, onReadState }) {
  const { row } = selection;
  const { state, pending, submit, dismissalLocked } = useTransferExceptionReview({ row, scope, onRecorded, onReadState });
  const network = useReadOnlyMode({ optional: true });
  const confirm = network?.requestReauthentication ? () => { onClose(); network.requestReauthentication(); } : null;
  const description = useId();
  const closed = row.status === 'exception_closed';
  const close = () => { if (!dismissalLocked()) onClose(); };
  return <ModalOverlay isOpen isDismissable={!pending} isKeyboardDismissDisabled={pending} onOpenChange={open => { if (!open) close(); }}
    className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
    <Modal className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border bg-background p-4 shadow-xl sm:p-6">
      <Dialog aria-describedby={description} className="grid min-w-0 gap-4 outline-none">
        <Heading slot="title" className="text-lg font-semibold">{closed ? 'Review transfer isolation' : 'Record transfer isolation'}</Heading>
        <p id={description} className="text-sm text-muted-foreground">{closed
          ? 'Release eligible source stock after independent physical verification.'
          : 'Physically separate the found stock before recording counts. Closing this transfer stops ordinary receiving and leaves available stock unchanged.'}</p>
        {state.phase === 'loading' && <p role="status">Checking dispatched lots…</p>}
        {pending && <p role="status">Recording transfer action…</p>}
        {state.message && <p role="alert">{state.message}</p>}
        {state.phase === 'recorded' && state.lease.isCurrent() && <TransferExceptionReceipt receipt={state.receipt} />}
        {state.phase === 'ready' && state.lease.isCurrent() && <>
          <TransferFacts row={row} review={state.review} locations={locations} />
          {closed ? <>
            <RecordedIsolation review={state.review} />
            <SourceReturnForm review={state.review} day={state.proof?.currentDay()} submit={submit} blocked={blocked} confirmCredentials={confirm} />
          </> : <IsolationForm review={state.review} submit={submit} blocked={blocked} />}
        </>}
        <div className="flex justify-end border-t pt-4"><Button type="button" variant="outline" disabled={pending} onClick={close}>Close review</Button></div>
      </Dialog>
    </Modal>
  </ModalOverlay>;
}
