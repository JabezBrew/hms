import { describe, expect, it } from 'vitest';
import { classifyStockTransferExceptionWriteScope } from '@/lib/api/v2/stockTransferExceptionWriteScopes';
import { prepareWriteIntent } from '@/lib/api/v2/writeReplayPolicy';
import { countsForLot, eligibleSourceReturn, prepareIsolation, prepareSourceReturn, readTransferException, readTransferExceptionReceipt } from '../exceptionModel';

const ids = Array.from({ length: 7 }, (_, index) => `24242424-0000-4000-8000-${String(index + 31).padStart(12, '0')}`);
const [transferId, itemId, sourceId, destinationId, batchId, requestId, actorId] = ids;
const row = { id: transferId, item_id: itemId, from_location_id: sourceId, to_location_id: destinationId, requested_unit: ' raw pack ', quantity: 7, status: 'in_transit' };
const lot = { allocation_no: 1, source_batch_id: batchId, batch_number: 'Synthetic lot', expires_on: '2027-01-01', dispatched: 7,
  isolated_at_source: null, isolated_at_destination: null, unlocated: null, source_return_released: false };
const open = { transfer_id: transferId, item_id: itemId, from_location_id: sourceId, to_location_id: destinationId,
  requested_unit: ' raw pack ', reason: null, recorded_by_current_actor: false, lots: [lot] };
const counts = { isolated_at_source: '3', isolated_at_destination: '1', unlocated: '3' };
const closedLot = { ...lot, isolated_at_source: 3, isolated_at_destination: 1, unlocated: 3 };
const closed = { ...open, reason: 'quantity_discrepancy', lots: [closedLot] };

describe('transfer exception evidence', () => {
  it.each(['quantity', 'unit', 'destination'])('rejects mismatched %s', field => {
    const wrong = { quantity: 99, unit: 'replaced unit', destination: sourceId };
    const fieldNames = { quantity: 'quantity', unit: 'requested_unit', destination: 'to_location_id' };
    expect(() => readTransferException(open, { ...row, [fieldNames[field]]: wrong[field] })).toThrow();
  });

  it('isolates only after explicitly accounting for the full quantity of every allocation', () => {
    const review = readTransferException(open, row);
    expect(countsForLot(lot, { ...counts, unlocated: '' })).toBeNull();
    expect(countsForLot(lot, { ...counts, unlocated: '2' })).toBeNull();
    expect(() => prepareIsolation(review, 'quantity_discrepancy', {}, requestId)).toThrow();
    expect(prepareIsolation(review, 'quantity_discrepancy', { 1: counts }, requestId)).toEqual({
      client_request_id: requestId, expected_unit: ' raw pack ', reason: 'quantity_discrepancy',
      lines: [{ allocation_no: 1, source_batch_id: batchId, isolated_at_source: 3, isolated_at_destination: 1, unlocated: 3 }],
    });
  });

  it('requires an independent manager, current server day, known expiry and exact source-isolated count', () => {
    const review = readTransferException(closed, { ...row, status: 'exception_closed' });
    expect(eligibleSourceReturn(closedLot, { ...review, recorded_by_current_actor: true }, '2027-01-01')).toBe(false);
    expect(eligibleSourceReturn(closedLot, review, null)).toBe(false);
    expect(eligibleSourceReturn({ ...closedLot, source_return_released: true }, review, '2027-01-01')).toBe(false);
    expect(eligibleSourceReturn({ ...closedLot, expires_on: null }, review, '2027-01-01')).toBe(false);
    expect(eligibleSourceReturn(closedLot, review, '2027-01-02')).toBe(false);
    expect(() => prepareSourceReturn(review, '1', '2', '2027-01-01', requestId)).toThrow();
    expect(prepareSourceReturn(review, '1', '3', '2027-01-01', requestId).lines).toEqual([
      { allocation_no: 1, source_batch_id: batchId, verified_physical_quantity: 3 },
    ]);
  });

  it('matches exact isolation receipts and excludes current evidence from shared recovery', async () => {
    const path = '/api/v2/inventory/transfers/{id}/isolation-commands';
    const resolvedPath = path.replace('{id}', transferId);
    const body = prepareIsolation(open, 'quantity_discrepancy', { 1: counts }, requestId);
    const receipt = { kind: 'isolation_recorded', transfer_id: transferId, recorded_at: '2026-12-10T10:00:00Z', reviewed: body };
    expect(classifyStockTransferExceptionWriteScope(`/api/v2/inventory/transfers/${transferId}/exception-review`)).toEqual({ excludeRead: true });
    const recovery = classifyStockTransferExceptionWriteScope(`/api/v2/inventory/transfer-exception-commands/${requestId}`);
    expect(recovery.receiptMatches({ data: receipt }, { id: actorId })).toBe(true);
    expect(await recovery.receiptFingerprint(null, input => Promise.resolve(input)))
      .toBe(prepareWriteIntent({ path, resolvedPath, query: {}, body }, 'POST').input);
    expect(() => readTransferExceptionReceipt({ ...receipt, reviewed: { ...body, expected_unit: 'another unit' } }, requestId,
      { kind: receipt.kind, transferId, body })).toThrow();
  });
});
