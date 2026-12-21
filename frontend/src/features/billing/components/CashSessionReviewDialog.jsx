import { useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, cashSessionReviewRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { keyWith } from '@/shared/lib/queryKeys';
import { cashReviewApi } from '../api/cashReview';

function CloseEvidence({ close }) {
  const money = useMemo(() => new Intl.NumberFormat('en-GH', { style: 'currency', currency: close.currency }), [close.currency]);
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-3 break-words text-sm">
      <div><dt>Expected</dt><dd className="font-mono">{money.format(close.expected_cash_minor / 100)}</dd></div>
      <div><dt>Counted</dt><dd className="font-mono">{money.format(close.counted_cash_minor / 100)}</dd></div>
      <div><dt>Variance</dt><dd className="font-mono">{money.format(close.variance_minor / 100)}</dd></div>
    </dl>
  );
}

function SavedReview({ review }) {
  return (
    <div role="status" className="space-y-2">
      <p className="text-sm font-medium">Review recorded {new Date(review.reviewed_at).toLocaleString('en-GH')}</p>
      {review.notes ? <p className="whitespace-pre-wrap break-words text-sm">{review.notes}</p> : null}
    </div>
  );
}

function isUnknownReview(error) {
  return error && (error.status === 0 || error.status >= 500 || error.data?.error?.code?.endsWith('_unconfirmed'));
}

export function CashSessionReviewDialog({ sessionId, drawerCode, scope, onClose }) {
  const notesId = useId();
  const [notes, setNotes] = useState('');
  const [receiptRequest, setReceiptRequest] = useState(null);
  const submitting = useRef(false);
  const sessionKey = hashQueryValue(sessionId);
  const detail = useQuery({
    queryKey: keyWith('billing', 'cash-review', scope, sessionKey),
    queryFn: ({ signal }) => cashReviewApi.detail(sessionId, { signal }),
    gcTime: 0, retry: false,
  });
  const candidate = useQuery({
    queryKey: keyWith('billing', 'cash-review-recovery', scope, sessionKey),
    queryFn: () => cashSessionReviewRecoveryCandidate(sessionId),
    gcTime: 0, retry: false,
  });
  const record = useMutation({
    mutationFn: (request) => cashReviewApi.record(sessionId, request),
    onError: () => { void candidate.refetch(); },
    gcTime: 0, retry: false,
  });
  const receipt = useQuery({
    queryKey: keyWith('billing', 'cash-review-receipt', scope, sessionKey, hashQueryValue(receiptRequest)),
    queryFn: ({ signal }) => cashReviewApi.receipt(sessionId, receiptRequest, { signal }),
    enabled: Boolean(receiptRequest), gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const acknowledge = useMutation({
    mutationFn: (reviewId) => acknowledgeWriteReview(reviewId, currentNetworkPrincipal()),
    onSuccess: async () => { await candidate.refetch(); },
    gcTime: 0, retry: false,
  });
  const pendingReview = candidate.data;
  const unknown = Boolean(pendingReview || isUnknownReview(record.error));
  const originalRequestId = pendingReview?.requestId || record.variables?.client_request_id;
  const busy = record.isPending || receipt.isFetching || acknowledge.isPending;
  const current = detail.isSuccess ? (receipt.data || record.data || detail.data) : null;
  const oversized = new TextEncoder().encode(notes.trim()).length > 1000;

  function save(request) {
    if (submitting.current || busy || oversized || !current || current.review) return;
    submitting.current = true;
    record.mutate(request, { onSettled: () => { submitting.current = false; } });
  }

  function saveNew() {
    if (!current || unknown || !candidate.isSuccess || record.isError) return;
    save({ client_request_id: crypto.randomUUID(), expected_closed_at: current.close.closed_at, notes: notes.trim() || null });
  }

  function reload() {
    if (!unknown) {
      record.reset();
      setReceiptRequest(null);
    }
    void detail.refetch();
  }

  function checkOriginal() {
    if (originalRequestId === receiptRequest) void receipt.refetch();
    else setReceiptRequest(originalRequestId);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy && !submitting.current) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Review cash session</DialogTitle>
          <DialogDescription>
            {drawerCode && <span className="block break-words font-mono text-foreground">{drawerCode}</span>}
            {current ? `Closed ${new Date(current.close.closed_at).toLocaleString('en-GH')}` : 'Review the closed cash balance.'}
          </DialogDescription>
        </DialogHeader>
        {detail.isPending ? <p role="status">Loading saved close balance…</p> : null}
        {detail.error ? <p role="alert">{detail.error.message}</p> : null}
        {current ? <CloseEvidence close={current.review?.close || current.close} /> : null}
        {current?.review ? <SavedReview review={current.review} /> : null}
        {current && !current.review && !unknown ? (
          <div className="space-y-2">
            <Label htmlFor={notesId}>Review note (optional)</Label>
            <Textarea id={notesId} rows={4} value={notes} disabled={busy || record.isError} onChange={(event) => setNotes(event.target.value)} />
            {oversized ? <p role="alert" className="text-sm text-destructive">Use up to 1,000 UTF-8 bytes.</p> : null}
          </div>
        ) : null}
        {[record.error, candidate.error, receipt.error, acknowledge.error].filter(Boolean).map((error) => (
          <p key={error.message} role="alert" className="text-sm text-destructive">{error.message}</p>
        ))}
        {unknown && originalRequestId && !receipt.isSuccess ? <Button type="button" variant="outline" disabled={busy} onClick={checkOriginal}>Check original review</Button> : null}
        {pendingReview && receipt.isSuccess ? <Button type="button" variant="outline" disabled={busy} onClick={() => acknowledge.mutate(pendingReview.reviewId)}>Acknowledge saved review</Button> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Close</Button>
          {detail.isError || (record.isError && !unknown) ? <Button type="button" onClick={reload}>Reload</Button> : null}
          {unknown && record.variables && !current?.review ? <Button type="button" disabled={busy || !current} onClick={() => save(record.variables)}>Retry original review</Button> : null}
          {current && !current.review && !unknown && !record.isError ? <Button type="button" disabled={busy || oversized || !candidate.isSuccess || detail.isFetching} onClick={saveNew}>{record.isPending ? 'Saving…' : 'Record review'}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
