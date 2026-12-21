import { webcrypto } from 'node:crypto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindServerClock } from '@/shared/lib/serverClock';
import TransferRoute from '../TransferRoute';

const fixtureId = index => `24242424-0000-4000-8000-${String(index).padStart(12, '0')}`;
const ids = Array.from({ length: 8 }, (_, index) => fixtureId(index + 31));
const [actorId, facilityId, transferId, itemId, sourceId, destinationId, firstBatchId, secondBatchId] = ids;
const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' };
const at = '2026-10-30T12:00:00Z';
const stockTransfer = {
  id: transferId, item_id: itemId, item_name: 'Synthetic supply', from_location_id: sourceId,
  to_location_id: destinationId, quantity: 2, status: 'requested', created_at: at, requested_unit: ' raw pack ',
};
const locations = [{ id: sourceId, name: 'Synthetic source' }, { id: destinationId, name: 'Synthetic destination' }];
const dispatchedLots = [
  { allocation_no: 1, source_batch_id: firstBatchId, batch_number: 'Batch A', expires_on: '2027-02-10', dispatched: 1 },
  { allocation_no: 2, source_batch_id: secondBatchId, batch_number: 'Batch B', expires_on: null, dispatched: 1 },
].map(lot => ({ ...lot, isolated_at_source: null, isolated_at_destination: null, unlocated: null, source_return_released: false }));
const next = { approve: 'approved', dispatch: 'in_transit', receive: 'completed', cancel: 'cancelled' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const page = data => ({ data, page: { limit: 20, has_next: false, next_cursor: null } });
let user, decision, client, row, detailChanges, failure, receipt, posts, custodyStatus, custodyLots, custodyReads;

function bind() {
  const transport = getV2ClientScopeKey(), authority = authorizationIdentity(user);
  bindServerClock(decision, { tokenRemaining: () => 60000, remaining: () => 60000 });
  bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal }).update({ confirmed: true, decision });
  activateWriteUncertainty(principal, { authority, transport });
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-TRANSFER-TOKEN', getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  user = { id: actorId, adminAccess: { capabilities: ['inventory.manage', 'inventory.view', 'patient.demographics.view'] },
    accessContext: { facility_id: facilityId, active_profile: 'hospital', features: ['inventory'], patient_visibility: ['demographics'] } };
  decision = { classification: 'onsite', policy_version: 1, access_allowed: true, read_only: false };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  row = { ...stockTransfer };
  detailChanges = {};
  failure = null;
  receipt = null;
  posts = [];
  custodyStatus = 200;
  custodyLots = dispatchedLots;
  custodyReads = 0;
  bind();
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith(`/transfers/${transferId}/commands`) && init.method === 'POST') {
      const body = JSON.parse(init.body);
      posts.push(body);
      if (failure?.startsWith('stock_transfer_')) return json({ error: { code: failure, message: 'Do not display raw server text' } }, 409);
      const saved = { ...body, transfer_id: transferId, status: next[body.action], recorded_at: at };
      receipt = saved;
      row = { ...row, status: saved.status };
      if (failure === 'lost') throw new TypeError('Connection lost');
      if (failure === 'malformed') return json({ data: { ...saved, expected_status: 'approved' } });
      return json({ data: saved });
    }
    if (path.endsWith(`/transfer-commands/${receipt?.client_request_id}`)) return json({ data: receipt });
    if (path.endsWith(`/transfers/${transferId}/exception-review`)) {
      custodyReads += 1;
      if (custodyStatus !== 200) return json({ error: { code: 'stock_transfer_denied' } }, custodyStatus);
      return json({ data: {
        transfer_id: transferId, item_id: itemId, from_location_id: sourceId, to_location_id: destinationId,
        requested_unit: row.requested_unit, reason: null, recorded_by_current_actor: false, lots: custodyLots,
      } });
    }
    if (path.endsWith(`/transfers/${transferId}`)) return json({ data: { ...row, ...detailChanges } });
    if (path.endsWith('/transfers')) return json(page([row]));
    if (path.endsWith('/storage-locations')) return json(page(locations));
    throw new Error(`Unexpected synthetic endpoint ${path}`);
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  delete window.__HMS_RUNTIME_CONFIG__;
});

function mount() {
  return render(<QueryClientProvider client={client}><AuthContext.Provider value={{ user }}>
    <ReadOnlyModeProvider network={{ confirmed: true, decision }}><MemoryRouter initialEntries={['/inventory/transfers']}>
      <TransferRoute />
    </MemoryRouter></ReadOnlyModeProvider>
  </AuthContext.Provider></QueryClientProvider>);
}

const cards = () => screen.getByRole('list', { name: 'Transfer request cards' });
async function begin(action) {
  await screen.findByRole('heading', { name: 'Transfer Requests' }, { timeout: 4000 });
  fireEvent.click(await within(cards()).findByRole('button', { name: `${action} Synthetic supply` }));
  return screen.findByRole('dialog', { name: action });
}

it('approves, dispatches and receives the same scoped request from explicit reviews', async () => {
  mount();
  for (const [action, status, label] of [['approve', 'requested', 'Approve'], ['dispatch', 'approved', 'Dispatch stock'], ['receive', 'in_transit', 'Receive stock']]) {
    const dialog = await begin(label);
    const confirm = await within(dialog).findByRole('button', { name: `Confirm ${label.toLowerCase()}` });
    expect(within(dialog).getByText(sourceId)).toBeVisible();
    expect(within(dialog).getByText(destinationId)).toBeVisible();
    expect(within(dialog).getByText('" raw pack "', { normalizer: value => value })).toBeVisible();
    if (action === 'receive') {
      const lots = within(dialog).getByRole('grid', { name: 'Dispatched lots' });
      expect(within(lots).getByText('Batch A')).toBeVisible();
      expect(within(lots).getByText('2027-02-10')).toBeVisible();
      expect(within(lots).getByText('Batch B')).toBeVisible();
      expect(within(lots).getByText('Unknown')).toBeVisible();
    }
    expect(custodyReads).toBe(action === 'receive' ? 1 : 0);
    expect(posts).toHaveLength(['requested', 'approved', 'in_transit'].indexOf(status));
    fireEvent.click(confirm);
    await within(dialog).findByText('Transfer action recorded');
    expect(posts.at(-1)).toEqual({ client_request_id: expect.stringMatching(/^[a-f0-9-]{36}$/), action, expected_status: status });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close review' }));
  }
  await within(cards()).findByText('Completed');
  expect(within(cards()).queryByRole('button', { name: /cancel transfer/i })).toBeNull();
  expect(new Set(posts.map(post => post.client_request_id)).size).toBe(3);
  expect(custodyReads).toBe(2);
});

it.each(['denied', 'incomplete'])('conceals %s custody and offers no receive confirmation', async (problem) => {
  row.status = 'in_transit';
  if (problem === 'denied') custodyStatus = 403;
  else custodyLots = dispatchedLots.slice(0, 1);
  mount();
  const dialog = await begin('Receive stock');
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Dispatched lots could not be confirmed.');
  expect(within(dialog).queryByRole('grid', { name: 'Dispatched lots' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Confirm receive stock' })).toBeNull();
  expect(posts).toHaveLength(0);
});

it('stops before posting when the exact dispatched lots change after review', async () => {
  row.status = 'in_transit';
  mount();
  const dialog = await begin('Receive stock');
  const confirm = await within(dialog).findByRole('button', { name: 'Confirm receive stock' });
  custodyLots = [{ ...dispatchedLots[0], batch_number: 'Changed batch' }, dispatchedLots[1]];
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Dispatched lots could not be confirmed.');
  expect(within(dialog).queryByRole('grid', { name: 'Dispatched lots' })).toBeNull();
  expect(posts).toHaveLength(0);
  expect(custodyReads).toBe(2);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('pages immutable dispatched lots without fetching additional stock data', async () => {
  row = { ...row, status: 'in_transit', quantity: 21 };
  custodyLots = Array.from({ length: row.quantity }, (_, index) => ({ ...dispatchedLots[0],
    allocation_no: index + 1, source_batch_id: fixtureId(index + 100), batch_number: `Dispatched batch ${index + 1}`,
  }));
  mount();
  const dialog = await begin('Receive stock');
  const lots = within(await within(dialog).findByRole('grid', { name: 'Dispatched lots' }));
  expect(lots.getByText('Dispatched batch 20')).toBeVisible();
  expect(lots.queryByText('Dispatched batch 21')).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next lots' }));
  expect(lots.getByText('Dispatched batch 21')).toBeVisible();
  expect(lots.queryByText('Dispatched batch 20')).toBeNull();
  expect(custodyReads).toBe(1);
  expect(posts).toHaveLength(0);
});

it('refuses a stale detail before confirmation', async () => {
  detailChanges = { requested_unit: 'changed unit' };
  mount();
  const dialog = await begin('Approve');
  await within(dialog).findByRole('alert');
  expect(within(dialog).queryByRole('button', { name: /confirm/i })).toBeNull();
  expect(posts).toHaveLength(0);
});

it('does not dispatch when the current transfer changes after the review opened', async () => {
  mount();
  const dialog = await begin('Approve');
  const confirm = await within(dialog).findByRole('button', { name: 'Confirm approve' });
  detailChanges = { status: 'cancelled' };
  fireEvent.click(confirm);
  await within(dialog).findByRole('alert');
  expect(posts).toHaveLength(0);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it.each([
  ['stock_transfer_insufficient_stock', 'enough unexpired stock'],
  ['stock_transfer_references_unavailable', 'both locations'],
  ['stock_transfer_status_conflict', 'transfer status changed'],
  ['stock_transfer_other', 'The transfer could not advance'],
])('explains dispatch rejection %s without retrying', async (code, message) => {
  row.status = 'approved';
  failure = code;
  mount();
  const dialog = await begin('Dispatch stock');
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Confirm dispatch stock' }));
  const alert = await within(dialog).findByRole('alert');
  expect(alert).toHaveTextContent(message);
  expect(alert).not.toHaveTextContent('raw server text');
  expect(row.status).toBe('approved');
  expect(posts).toHaveLength(1);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it.each(['lost', 'malformed'])('requires the exact original result and a separate acknowledgment after %s', async (mode) => {
  failure = mode;
  const view = mount();
  const dialog = await begin('Cancel transfer');
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Confirm cancel transfer' }));
  await within(dialog).findByText(/may already be recorded/);
  expect(posts).toHaveLength(1);
  const data = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(data).not.toContain(transferId);
  expect(data).not.toContain('expected_status');
  view.unmount();
  resetWriteUncertaintyForTests({ preserveStorage: true });
  bind();
  mount();
  const recovery = await screen.findByRole('region', { name: 'Transfer recovery' });
  expect(getWriteUncertaintySnapshot().entries).toEqual([expect.objectContaining({ reviewed: false })]);
  const original = receipt;
  receipt = { ...original, expected_status: 'approved' };
  fireEvent.click(within(recovery).getByRole('button', { name: 'Find original transfer action' }));
  await within(recovery).findByRole('alert');
  expect(within(recovery).queryByRole('button', { name: /acknowledge/i })).toBeNull();
  receipt = original;
  fireEvent.click(within(recovery).getByRole('button', { name: 'Find original transfer action' }));
  const acknowledge = await within(recovery).findByRole('button', { name: 'Acknowledge original transfer action' });
  expect(getWriteUncertaintySnapshot().entries).toEqual([expect.objectContaining({ reviewed: true })]);
  fireEvent.click(acknowledge);
  await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(0));
  expect(posts).toHaveLength(1);
});

it.each(['read-only', 'offsite', 'ordinary reader', 'old unit'])('leaves lifecycle actions absent for %s', async (restriction) => {
  if (restriction === 'read-only') decision.read_only = true;
  if (restriction === 'offsite') decision.classification = 'offsite';
  if (restriction === 'ordinary reader') user.adminAccess.capabilities = ['inventory.view', 'patient.demographics.view'];
  if (restriction === 'old unit') row.requested_unit = null;
  bind();
  mount();
  await within(await screen.findByRole('list', { name: 'Transfer request cards' })).findByText('Synthetic supply');
  expect(within(cards()).queryByRole('button', { name: /approve|dispatch stock|receive stock|cancel transfer/i })).toBeNull();
  expect(posts).toHaveLength(0);
});
