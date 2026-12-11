import { expect, it } from 'vitest';
import { classifyControlledReconciliation } from '@/lib/api/v2/controlledReconciliationWriteScopes';
import { prepareWriteIntent } from '@/lib/api/v2/writeReplayPolicy';
import { APPROVAL_ROUTE, RECONCILIATION_ROUTE, reconciliationApproval } from '../model';

const id = '70000000-0000-4000-8000-000000000001';
const item = '70000000-0000-4000-8000-000000000002';
const location = '70000000-0000-4000-8000-000000000003';
const entry = '70000000-0000-4000-8000-000000000004';
const correction = '70000000-0000-4000-8000-000000000005';
const preparer = '70000000-0000-4000-8000-000000000006';
const witness = '70000000-0000-4000-8000-000000000007';
const digest = 'a'.repeat(64);
const at = '2026-12-10T09:00:00Z';
const appPath = `${RECONCILIATION_ROUTE}/${id}`;
const approvalPath = `${appPath}/approve`;

function review() {
  return {
    input: {
      client_request_id: id,
      basis: {
        latest_entry_id: entry,
        latest_entry_at: at,
        item_id: item,
        location_id: location,
        item_name: 'Synthetic stock',
        location_name: 'Synthetic store',
        unit: 'unit',
        register_balance: 10,
        recorded_stock: 8,
        batch_count: 1,
      },
      counted_quantity: 8,
      witness_user_id: witness,
    },
    intent_digest: digest,
    prepared_by_user_id: preparer,
    prepared_at: at,
    expires_at: '2026-12-10T09:10:00Z',
    receipt: null,
  };
}

const hash = (input) => input;

it('binds original preparation recovery to the exact reviewed input and preparer', () => {
  const policy = classifyControlledReconciliation(appPath, {});
  const saved = review();
  expect(policy.receiptRequestId).toBe(id);
  expect(policy.receiptMatches({ data: saved }, { id: witness })).toBe(false);
  expect(policy.receiptMatches({ data: saved }, { id: preparer })).toBe(true);
  const intended = prepareWriteIntent({
    path: RECONCILIATION_ROUTE, resolvedPath: RECONCILIATION_ROUTE, query: {}, body: saved.input,
  }, 'POST').input;
  expect(policy.receiptFingerprint(null, hash)).toBe(intended);
});

it('uses the witness receipt to recover only the same approval and independent count', () => {
  const policy = classifyControlledReconciliation(appPath, { method: 'GET' });
  const saved = review();
  saved.receipt = {
    entry_id: correction,
    witness_user_id: witness,
    witness_passkey_verified_at: '2026-12-10T09:01:00Z',
    approved_at: '2026-12-10T09:02:00Z',
    quantity_delta: -2,
    balance_after: 8,
  };
  expect(policy.receiptMatches({ data: saved }, { id: item })).toBe(false);
  expect(policy.receiptMatches({ data: saved }, { id: witness })).toBe(true);
  const intended = (count) => prepareWriteIntent({
    path: APPROVAL_ROUTE, resolvedPath: approvalPath, query: {}, body: reconciliationApproval(saved, count),
  }, 'POST').input;
  expect(policy.receiptFingerprint(null, hash)).toBe(intended(8));
  expect(policy.receiptFingerprint(null, hash)).not.toBe(intended(10));

  saved.receipt.balance_after = 10;
  expect(policy.receiptMatches({ data: saved }, { id: witness })).toBe(false);
});

it('permits exact replay without allowing a review to confirm an unrelated write', () => {
  const saved = review();
  const prepared = classifyControlledReconciliation(RECONCILIATION_ROUTE, {
    method: 'POST', body: saved.input,
  });
  expect(prepared).toMatchObject({ primary: entry, retryTemplate: `POST ${RECONCILIATION_ROUTE}`, excludeRead: true });
  const approved = classifyControlledReconciliation(approvalPath, { method: 'POST' });
  expect(approved).toMatchObject({ primary: id, retryTemplate: `POST ${RECONCILIATION_ROUTE}/:id/approve`, excludeRead: true });
});
