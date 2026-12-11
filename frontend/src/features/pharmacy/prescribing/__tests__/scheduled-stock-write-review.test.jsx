import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPrescription } from '@/hooks/usePrescriptionMutations';
import { readOriginalDispensingIssue, writeReviewedDispensingIssue } from '@/features/pharmacy/api/dispensingIssue';
import { DispensingIssueRecovery } from '@/features/pharmacy/components/DispensingIssueRecovery';
import { AuthContext } from '@/lib/auth/AuthContext';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { useDispenseMedication } from '@/hooks/useNursingQueries';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard as bindNetworkAccessGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, pharmacyIssueCommandRecoveryCandidate, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY } from '@/lib/api/v2/writeUncertainty';
import { patientId, prescriptionId, requestId, user } from './fixtures';
const principal = { id: user.id, facility_id: user.accessContext.facility_id, active_profile: 'hospital' };
const json = (data) => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
const originalFetch = globalThis.fetch; const runtime = window.__HMS_RUNTIME_CONFIG__;
function activate() { const guard = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic-stock-authority', principal }); guard.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } }); activateWriteUncertainty(principal); }
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; configureV2ApiClient({ getAccessToken: () => 'synthetic-private-token', getFacilityCode: () => 'HMS', canRefreshSession: () => false }); activate(); globalThis.fetch = vi.fn(); });
afterEach(() => { __resetV2ApiClientForTests(); vi.unstubAllGlobals(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = runtime; });
async function assertDurableBlock() { expect(getWriteUncertaintySnapshot().entries).toHaveLength(1); resetWriteUncertaintyForTests({ preserveStorage: true }); activate(); await expect(v2Request({ method: 'POST', path: '/api/v2/patients/{patient_id}/clinical/prescriptions', pathParams: { patient_id: patientId }, body: { medication_name: 'Synthetic different command', dose: '1 tablet', frequency: 'daily' } })).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } }); expect(globalThis.fetch).toHaveBeenCalledTimes(1); const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY); for (const secret of [patientId, prescriptionId, requestId, 'SYNTHETIC-PRIVATE', 'synthetic-private-token']) expect(stored).not.toContain(secret); }
it.each([null, { stock_unit: 'tablet', stock_units_per_dose: 1 }])('keeps a saved create with an ignored or changed policy uncertain after remount (%j) without following up with MAR', async (scheduled_stock_policy) => {
  globalThis.fetch.mockResolvedValueOnce(json({ id: prescriptionId, patient_id: patientId, inventory_item_id: requestId, scheduled_stock_policy }));
  await expect(createPrescription({ patient_id: patientId, medication_name: 'SYNTHETIC-PRIVATE-MEDICATION', dose: '500 mg', frequency: 'daily', inventory_item_id: requestId, scheduled_stock_policy: { expected_stock_unit: 'tablet', stock_units_per_dose: 2 }, generate_mar: true, admission_case_id: requestId })).rejects.toMatchObject({ name: 'PrescriptionWriteUnconfirmedError' }); await assertDurableBlock();
});
it('keeps a malformed physical stock receipt uncertain after a real supply attempt and remount', async () => {
  globalThis.fetch.mockResolvedValueOnce(json({ fulfillment: { id: requestId, inventory_item_id: prescriptionId, requested_dose_count: 1, dispensed_dose_count: 1, frequency: 'daily', scheduled_stock_policy: { stock_unit: 'tablet', stock_units_per_dose: 2 } }, dispensed_dose_count: 1, remaining_dose_count: 0, issued_stock_quantity: 1, issued_stock_unit: 'tablet' }));
  const client = new QueryClient({ defaultOptions: { mutations: { retry: 2 } } }); const { result, unmount } = renderHook(() => useDispenseMedication(), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await act(async () => { await expect(result.current.mutateAsync({ fulfillmentId: requestId, itemId: prescriptionId, locationId: patientId, quantity: 1, stockPolicy: { stock_unit: 'tablet', stock_units_per_dose: 2 } })).rejects.toMatchObject({ name: 'PharmacyDispenseUnconfirmedError' }); }); unmount(); client.clear(); await assertDurableBlock();
});

const issueId = '00000000-0000-4000-8000-000000000020';
const batchId = '00000000-0000-4000-8000-000000000021';
const movementId = '00000000-0000-4000-8000-000000000022';
const reviewedIssue = {
  fulfillmentId: requestId, itemId: prescriptionId, locationId: patientId, quantity: 1, clientRequestId: issueId,
  stockPolicy: { stock_unit: 'tablet', stock_units_per_dose: 2 },
};

function issueReceipt(lots) {
  return {
    fulfillment: { id: requestId, inventory_item_id: prescriptionId, requested_dose_count: 1, dispensed_dose_count: 1,
      frequency: 'daily', scheduled_stock_policy: reviewedIssue.stockPolicy },
    dispensed_dose_count: 1, remaining_dose_count: 0, issued_stock_quantity: 2, issued_stock_unit: 'tablet',
    issue_receipt: { issue_id: issueId, client_request_id: issueId, location_id: patientId, recorded_at: '2026-10-16T12:00:00Z', replayed: true, lots },
  };
}

const recordedLot = { batch_id: batchId, batch_number: 'Synthetic batch', expires_on: null, quantity: 2, balance_after: 5, stock_movement_id: movementId };

const pharmacyUser = { ...user, adminAccess: { ...user.adminAccess, capabilities: ['pharmacy.dispense'] } };
const network = { confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } };
function bindIssueRecovery(actor = pharmacyUser) {
  const transport = getV2ClientScopeKey();
  const authority = authorizationIdentity(actor);
  const identity = { ...principal, id: actor.id };
  bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: identity }).update(network);
  activateWriteUncertainty(identity, { transport, authority });
}

function originalIssue(revised = {}) {
  const { issue_receipt, fulfillment: _fulfillment, ...saved } = issueReceipt([recordedLot]);
  return {
    ...saved,
    receipt: { ...issue_receipt, replayed: false },
    reviewed_input: { fulfillment_id: requestId, item_id: prescriptionId, location_id: patientId, quantity: 1,
      client_request_id: issueId, reviewed_stock_policy: reviewedIssue.stockPolicy },
    recorded_by_user_id: principal.id,
    ...revised,
  };
}

async function loseIssueAndReload() {
  bindIssueRecovery();
  globalThis.fetch.mockRejectedValueOnce(new TypeError('Lost original issue response'));
  await expect(writeReviewedDispensingIssue(reviewedIssue)).rejects.toMatchObject({ name: 'PharmacyDispenseUnconfirmedError' });
  resetWriteUncertaintyForTests({ preserveStorage: true });
  bindIssueRecovery();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
}

it('reads, displays, and separately acknowledges the original lot receipt after reload', async () => {
  await loseIssueAndReload();
  const done = vi.fn();
  globalThis.fetch.mockResolvedValueOnce(json(originalIssue()));
  render(<AuthContext.Provider value={{ user: pharmacyUser }}><ModeledReadOnlyModeProvider network={network}>
    <DispensingIssueRecovery scope="synthetic-pharmacy-review" onAcknowledged={done} />
  </ModeledReadOnlyModeProvider></AuthContext.Provider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Find original supply issue' }));
  await screen.findByText('Synthetic batch');
  expect(getWriteUncertaintySnapshot().entries).toEqual([expect.objectContaining({ reviewed: true })]);
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Acknowledge original supply issue' }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
  expect(globalThis.fetch.mock.calls.map(([, request]) => request.method)).toEqual(['POST', 'GET']);
});

it('cannot review an original receipt that is valid but represents a different submitted quantity or actor', async () => {
  await loseIssueAndReload();
  expect(await pharmacyIssueCommandRecoveryCandidate()).toMatchObject({ requestId: issueId });
  const changed = originalIssue();
  changed.reviewed_input.quantity = 2;
  changed.dispensed_dose_count = 2;
  changed.issued_stock_quantity = 4;
  changed.receipt.lots = [{ ...recordedLot, quantity: 4 }];
  globalThis.fetch.mockResolvedValueOnce(json(changed));
  await readOriginalDispensingIssue(issueId, principal.id);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  globalThis.fetch.mockResolvedValueOnce(json(originalIssue({ recorded_by_user_id: patientId })));
  await expect(readOriginalDispensingIssue(issueId, principal.id)).rejects.toBeDefined();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  globalThis.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'pharmacy_issue_receipt_not_found' } }), {
    status: 404, headers: { 'content-type': 'application/json' },
  }));
  await expect(readOriginalDispensingIssue(issueId, principal.id)).rejects.toMatchObject({ status: 404 });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
});

it('permits only the exact original UUID and body while the earlier stock issue is unresolved', async () => {
  globalThis.fetch.mockRejectedValueOnce(new TypeError('Lost issue result'));
  await expect(writeReviewedDispensingIssue(reviewedIssue)).rejects.toMatchObject({ name: 'PharmacyDispenseUnconfirmedError' });
  const originalBody = globalThis.fetch.mock.calls[0][1].body;
  globalThis.fetch.mockResolvedValueOnce(json([issueReceipt([recordedLot]).fulfillment]));
  await v2Request({ method: 'GET', path: '/api/v2/pharmacy/dispensing-queue' });
  expect(getWriteUncertaintySnapshot().entries).toEqual([expect.objectContaining({ reviewed: false })]);
  await expect(writeReviewedDispensingIssue({ ...reviewedIssue, quantity: 2 })).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  globalThis.fetch.mockResolvedValueOnce(json(issueReceipt([recordedLot])));
  await expect(writeReviewedDispensingIssue(reviewedIssue)).resolves.toEqual(expect.objectContaining({ data: issueReceipt([recordedLot]) }));
  expect(globalThis.fetch.mock.calls[2][1].body).toBe(originalBody);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it.each([
  { fault: 'quantity', lots: [{ ...recordedLot, quantity: 1 }] },
  { fault: 'duplicate', lots: [{ ...recordedLot, quantity: 1 }, { ...recordedLot, quantity: 1 }] },
  { fault: 'invalid expiry', lots: [{ ...recordedLot, expires_on: '2026-02-30' }] },
])('keeps recorded lots unresolved with $fault', async ({ lots }) => {
  globalThis.fetch.mockResolvedValueOnce(json(issueReceipt(lots)));
  await expect(writeReviewedDispensingIssue(reviewedIssue)).rejects.toMatchObject({ name: 'PharmacyDispenseUnconfirmedError' });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
});
