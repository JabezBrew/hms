import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { clockNetwork, clockObservation, clockToken, databaseNow } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { activateWriteUncertainty, getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import NhisClaimsArPage from '../NhisClaimsArPage';

const batchId = 'ab26fdf6-db16-4d32-8856-a2530833a744';
const actorId = 'd36a5f0d-7dcc-47b7-a108-edfd8f64a0df';
const facilityId = '19a0fdef-4c95-4078-8526-65907423a1bc';
const claimId = '011c7317-9df2-475f-83e2-a342fa2e53c5';
const checksum = '3a'.repeat(32);
const date = '2026-01-15';
const recordedAt = `${date}T12:00:00Z`;
const user = {
  id: actorId, facilityCode: 'HMS', adminAccess: { capabilities: ['nhis.claim.manage'] },
  accessContext: { facility_id: facilityId, active_profile: 'hospital', auth_security: { passkey_enrolled: true } },
};
const principal = { id: actorId, facility_id: facilityId, facility_code: 'HMS', active_profile: 'hospital' };
const page = (rows) => ({ data: rows, page: { limit: 20, has_next: false, next_cursor: null } });
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const record = (data) => json({ data });
const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const reviewClaim = (overrides) => ({
  claim_id: claimId,
  claim_number: 'SYNTHETIC-CLAIM',
  invoice_number: 'SYNTHETIC-INVOICE',
  status: 'ready',
  payer_receivable_minor: 15000,
  ...overrides,
});

describe('NHIS settlement through the active billing workspace', () => {
  let client;
  let decision;
  let status;
  let reference;
  let mode;
  let proofEnabled;
  let reviewOverrides;
  let receipt;
  let writes;

  beforeEach(async () => {
    vi.stubGlobal('crypto', webcrypto);
    __resetV2ApiClientForTests();
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
    const token = clockToken({ method: 'passkey' });
    status = 'submitted';
    reference = 'SUBMISSION-FROM-PAYER';
    mode = 'normal';
    proofEnabled = true;
    reviewOverrides = {};
    receipt = null;
    writes = [];
    configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
    const transport = getV2ClientScopeKey();
    const authority = authorizationIdentity(user);
    const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: authority });
    activateWriteUncertainty(principal, { transport, authority });
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      const { pathname } = new URL(url);
      const path = pathname.replace('/api/v2', '');
      if (path === '/auth/network-access') return record(clockNetwork());
      if (path === '/auth/assurance') return record({
        assurance: proofEnabled ? token.user.auth_security.session_assurance : { method: null, credential_id: null, verified_at: null, expires_at: null },
        password_verified_at: new Date(databaseNow - 30_000).toISOString(),
        password_fresh_until: new Date(databaseNow + 60_000).toISOString(),
        auth_clock: clockObservation(),
      });
      if (path === '/nhis/batches') return json(page([{ id: batchId, batch_number: 'SYNTHETIC-BATCH', status, currency: 'GHS', claim_count: 1, total_amount_minor: 15000, created_at: recordedAt }]));
      if (path === '/nhis/exports' || path === '/billing/insurance-providers') return json(page([]));
      if (path === `/nhis/batches/${batchId}/settlement-review`) {
        if (mode === 'denied') return json({ error: { code: 'patient_access_denied' } }, 403);
        return record({ batch_id: batchId, batch_number: 'SYNTHETIC-BATCH', status, currency: 'GHS', export_checksum: checksum, submission_reference: reference,
          claims: [reviewClaim({ status: status === 'exported' ? 'ready' : 'submitted' })], ...reviewOverrides });
      }
      if (path === `/nhis/batches/${batchId}/record-submission` && options.method === 'POST') {
        const input = JSON.parse(options.body);
        writes.push(input);
        reference = input.submission_reference;
        status = 'submitted';
        return record({ client_request_id: input.client_request_id, recorded_by_user_id: actorId, reviewed_input: input,
          result: { batch_id: batchId, batch_number: 'SYNTHETIC-BATCH', status, export_checksum: checksum, submission_reference: reference, submitted_at: recordedAt } });
      }
      if (path === '/nhis/remittance-imports' && options.method === 'POST') {
        const input = JSON.parse(options.body);
        writes.push(input);
        receipt = { client_request_id: input.client_request_id, recorded_by_user_id: actorId, reviewed_input: input,
          result: { id: input.client_request_id, batch_id: batchId, reference: input.reference, status: 'imported', currency: input.currency, total_paid_minor: input.total_paid_minor, imported_at: recordedAt } };
        if (mode === 'lost') throw new TypeError('Synthetic response loss after posting');
        if (mode === 'malformed') return new Response('{', { status: 200, headers: { 'Content-Type': 'application/json' } });
        return record(receipt);
      }
      if (path === '/nhis/remittance-imports') return json(page(receipt ? [receipt.result] : []));
      if (receipt && path === `/nhis/remittance-imports/${receipt.client_request_id}/receipt`) {
        if (mode === 'changed') return record({ ...receipt, reviewed_input: { ...receipt.reviewed_input, reference: 'DIFFERENT-REVIEWED-INPUT' }, result: { ...receipt.result, reference: 'DIFFERENT-REVIEWED-INPUT' } });
        return record(receipt);
      }
      throw new Error('Unexpected NHIS settlement test request');
    }));
    decision = await networkApi.current();
    binding.update({ confirmed: true, decision });
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    client.clear();
    __resetV2ApiClientForTests();
    window.__HMS_RUNTIME_CONFIG__ = oldRuntime;
    vi.unstubAllGlobals();
  });

  function mount() {
    render(<AuthContext.Provider value={{ user, sessionReady: true }}>
      <ReadOnlyModeProvider network={{ confirmed: true, decision }}>
        <QueryClientProvider client={client}><MemoryRouter><NhisClaimsArPage /></MemoryRouter></QueryClientProvider>
      </ReadOnlyModeProvider>
    </AuthContext.Provider>);
    return userEvent.setup();
  }

  async function reviewPayment(person) {
    await person.click(await screen.findByRole('button', { name: 'Post remittance' }));
    const dialog = within(screen.getByRole('dialog', { name: 'NHIS batch settlement' }));
    await person.type(await dialog.findByLabelText('Payer remittance reference'), 'PAYER-REMIT-001');
    await person.type(dialog.getByLabelText('Remittance total (GHS)'), '40.01');
    const payment = dialog.getByLabelText('Payment amount for claim SYNTHETIC-CLAIM');
    await person.type(payment, '150.01');
    fireEvent.change(dialog.getByLabelText('Payment date for claim SYNTHETIC-CLAIM'), { target: { value: date } });
    expect(dialog.getByRole('button', { name: 'Review remittance' })).toBeDisabled();
    await person.clear(payment);
    await person.type(payment, '40.01');
    await person.click(dialog.getByRole('button', { name: 'Review remittance' }));
    expect(dialog.getByRole('grid', { name: 'Reviewed payments' })).toHaveTextContent('40.01');
    expect(writes).toHaveLength(0);
    return dialog;
  }

  it('records an observed external submission only after reviewing the exact export checksum and payer reference', async () => {
    status = 'exported';
    reference = null;
    const person = mount();
    await person.click(await screen.findByRole('button', { name: 'Record external submission' }));
    const dialog = within(screen.getByRole('dialog', { name: 'NHIS batch settlement' }));
    await person.type(await dialog.findByLabelText('Payer submission reference'), 'VERIFIED-BY-PAYER');
    await person.click(dialog.getByRole('button', { name: 'Review submission record' }));
    expect(dialog.getByText('Saved export record checksum')).toBeInTheDocument();
    expect(dialog.getByText(checksum)).toBeInTheDocument();
    expect(dialog.getByText('SYNTHETIC-BATCH · 1 claim')).toBeInTheDocument();
    expect(writes).toHaveLength(0);
    await person.click(dialog.getByRole('button', { name: 'Save submission record' }));
    expect(await dialog.findByText('Submission record saved')).toBeInTheDocument();
    expect(writes).toEqual([{ client_request_id: expect.any(String), expected_export_checksum: checksum, submission_reference: 'VERIFIED-BY-PAYER' }]);
    await person.click(dialog.getByRole('button', { name: 'Close settlement review' }));
    expect(await screen.findByRole('button', { name: 'Post remittance' })).toBeInTheDocument();
  });

  it.each([
    [{ export_checksum: null }, 'This batch needs a saved NHIS export record.'],
    [{ export_checksum: [checksum] }, 'Batch review is unavailable.'],
    [{ claims: [reviewClaim({ status: 'draft' })] }, 'Every claim needs Ready status and a positive payer balance.'],
    [{ claims: [reviewClaim({ payer_receivable_minor: 0 })] }, 'Every claim needs Ready status and a positive payer balance.'],
  ])('blocks a submission when the current export record cannot support it (%j)', async (overrides, message) => {
    status = 'exported';
    reference = null;
    reviewOverrides = overrides;
    const person = mount();
    await person.click(await screen.findByRole('button', { name: 'Record external submission' }));
    const dialog = within(screen.getByRole('dialog', { name: 'NHIS batch settlement' }));
    expect(await dialog.findByText(message, { exact: false })).toBeInTheDocument();
    expect(dialog.queryByLabelText('Payer submission reference')).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Review submission record' })).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });

  it('posts a reviewed partial allocation and only sends exact minor units and reviewed claims', async () => {
    const person = mount();
    const dialog = await reviewPayment(person);
    await person.click(dialog.getByRole('button', { name: 'Post remittance' }));
    expect(await dialog.findByText('Remittance posted')).toBeInTheDocument();
    expect(writes).toEqual([{ client_request_id: expect.any(String), batch_id: batchId, reference: 'PAYER-REMIT-001', currency: 'GHS', total_paid_minor: 4001,
      allocations: [{ claim_id: claimId, expected_payer_receivable_minor: 15000, paid_amount_minor: 4001, paid_date: date }] }]);
  });

  it('uses only an exact positive original receipt to resolve an ambiguous post', async () => {
    mode = 'lost';
    const person = mount();
    const dialog = await reviewPayment(person);
    await person.click(dialog.getByRole('button', { name: 'Post remittance' }));
    await person.click(await dialog.findByRole('button', { name: 'Close and check original result' }));
    const check = await screen.findByRole('button', { name: 'Check original settlement result' });
    mode = 'changed';
    await person.click(check);
    expect(await screen.findByText(/No saved original result could be confirmed/)).toBeInTheDocument();
    expect(screen.queryByText('Remittance posted')).not.toBeInTheDocument();
    expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
    mode = 'normal';
    await person.click(check);
    expect(await screen.findByText('Remittance posted')).toBeInTheDocument();
    expect(writes).toHaveLength(1);
    await person.click(screen.getByRole('button', { name: 'Acknowledge original result' }));
    await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(0));
  });

  it('requires fresh passkey proof for posting', async () => {
    proofEnabled = false;
    const person = mount();
    await person.click(await screen.findByRole('button', { name: 'Post remittance' }));
    const dialog = within(screen.getByRole('dialog', { name: 'NHIS batch settlement' }));
    expect(await dialog.findByRole('button', { name: 'Verify identity' })).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Review remittance' })).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });

  it('treats an unreadable successful response as an ambiguous post', async () => {
    mode = 'malformed';
    const person = mount();
    const dialog = await reviewPayment(person);
    await person.click(dialog.getByRole('button', { name: 'Post remittance' }));
    expect(await dialog.findByRole('button', { name: 'Close and check original result' })).toBeInTheDocument();
    expect(writes).toHaveLength(1);
    expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  });

  it('hides inaccessible claim review', async () => {
    mode = 'denied';
    const person = mount();
    await person.click(await screen.findByRole('button', { name: 'Post remittance' }));
    await waitFor(() => expect(globalThis.fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/settlement-review'))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'NHIS batch settlement' })).not.toBeInTheDocument());
    expect(screen.queryByText('SYNTHETIC-CLAIM')).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });
});
