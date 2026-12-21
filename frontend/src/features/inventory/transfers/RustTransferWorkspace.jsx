import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { inventoryKeys } from '@/hooks/useInventoryQueries';
import { getNonAuditWriteUncertaintySnapshot, stockTransferCommandRecoveryCandidate, stockTransferExceptionCommandRecoveryCandidate, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { RustTransferList } from './RustTransferList';
import { TransferCommandRecovery } from './TransferCommandRecovery';
import { TransferCommandReview } from './TransferCommandReview';
import { TransferExceptionReview } from './TransferExceptionReview';

export function RustTransferWorkspace({ transfers, locations, scope, disabled, emptyState, onReadState, exceptionSupported }) {
  const queryClient = useQueryClient();
  const [recovery, setRecovery] = useState(null);
  const [selection, setSelection] = useState(null);
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getNonAuditWriteUncertaintySnapshot, getNonAuditWriteUncertaintySnapshot);
  const blocked = barrier.unavailable || barrier.entries.length > 0;
  useEffect(() => {
    if (!blocked || barrier.unavailable) return;
    let active = true;
    Promise.all([
      stockTransferCommandRecoveryCandidate(),
      exceptionSupported ? stockTransferExceptionCommandRecoveryCandidate() : null,
    ]).then(([command, exception]) => {
      if (active) setRecovery(exception ? { id: exception.reviewId, exception: true } : command ? { id: command.reviewId } : null);
    }).catch(() => {});
    return () => { active = false; };
  }, [blocked, barrier, exceptionSupported]);

  const onRecorded = (receipt, row) => {
    const keys = [
      [...inventoryKeys.transferRequests(), 'scoped-list', scope],
      inventoryKeys.transferRequestDetail(receipt.transfer_id),
    ];
    if (receipt.action === 'dispatch' || receipt.action === 'receive') {
      keys.push(inventoryKeys.items(), inventoryKeys.movements(), inventoryKeys.dashboard(), inventoryKeys.expiryTrackers());
      keys.push(...(row ? [inventoryKeys.locationStock(row.from_location_id), inventoryKeys.locationStock(row.to_location_id)] : [inventoryKeys.locations()]));
    }
    if (receipt.kind === 'verified_source_return_released') {
      keys.push(inventoryKeys.items(), inventoryKeys.movements(), inventoryKeys.dashboard(), inventoryKeys.expiryTrackers());
      keys.push(row ? inventoryKeys.locationStock(row.from_location_id) : inventoryKeys.locations());
    }
    keys.forEach(queryKey => { void queryClient.invalidateQueries({ queryKey }); });
  };

  return <div className="grid min-w-0 gap-4">
    {!barrier.unavailable && barrier.entries.some(entry => entry.id === recovery?.id)
      && <TransferCommandRecovery key={recovery.id} scope={scope} onRecorded={onRecorded} exception={recovery.exception} />}
    {transfers.length ? <RustTransferList transfers={transfers} locations={locations} disabled={disabled || blocked} exceptionSupported={exceptionSupported}
      onReview={(row, action) => setSelection({ row, action })} /> : emptyState}
    {selection && (['isolate', 'review_exception'].includes(selection.action)
      ? <TransferExceptionReview selection={selection} scope={scope} locations={locations} blocked={blocked} onClose={() => setSelection(null)}
        onRecorded={onRecorded} onReadState={onReadState} />
      : <TransferCommandReview selection={selection} scope={scope} locations={locations} blocked={blocked}
        onClose={() => setSelection(null)} onRecorded={onRecorded} onReadState={onReadState} />)}
  </div>;
}
