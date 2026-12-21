import { webcrypto } from 'node:crypto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { clockNetwork, clockToken, databaseNow } from '@/features/auth/__tests__/clock-fixtures';
import { failure, json } from '@/features/auth/__tests__/fixtures';
import { networkApi } from '@/features/settings/network/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import {
  activateWriteUncertainty, getWriteUncertaintySnapshot, invalidateWriteRecoveryReads,
  resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY,
} from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { AuditExportAction } from './AuditExportAction';

const previousRuntime = window.__HMS_RUNTIME_CONFIG__;
const day = '2026-10-17';
let auth, decision, writes, receipt, read;

async function bind() {
  const principal = { id: auth.user.id, facility_id: auth.user.accessContext.facility_id, active_profile: 'hospital' };
  const transport = getV2ClientScopeKey();
  const authority = authorizationIdentity(auth.user);
  const guard = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: 'audit-test' });
  activateWriteUncertainty(principal, { authority, transport });
  decision = await networkApi.current();
  guard.update({ confirmed: true, decision });
}

beforeEach(async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  vi.stubGlobal('crypto', webcrypto);
  __resetV2ApiClientForTests();
  const token = clockToken();
  auth = {
    sessionReady: true,
    getAccessToken: () => token.access_token,
    user: {
      id: token.user.id, facilityCode: 'HMS', adminAccess: { capabilities: ['admin.authority.manage'] },
      accessContext: { ...token.user, features: ['admin'] },
    },
  };
  configureV2ApiClient({ getAccessToken: auth.getAccessToken, getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  writes = 0;
  receipt = null;
  read = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/network-access')) return json(clockNetwork());
    if (path.endsWith('/admin/audit-exports') && options.method === 'POST') {
      writes++;
      receipt = {
        ...JSON.parse(options.body), prepared_at: new Date(databaseNow).toISOString(),
        expires_at: new Date(databaseNow + 900000).toISOString(), event_count: 1,
      };
      throw new TypeError('Synthetic lost response');
    }
    if (receipt && path.endsWith('/admin/audit-exports/' + receipt.request_id)) return read();
    throw new Error('Unexpected request');
  }));
  await bind();
});
afterEach(() => {
  cleanup();
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = previousRuntime;
});

function click(name) {
  fireEvent.click(screen.getByRole('button', { name }));
}
function open() {
  render(<AuthContext.Provider value={auth}><ReadOnlyModeProvider network={{ confirmed: true, decision }}>
    <AuditExportAction />
  </ReadOnlyModeProvider></AuthContext.Provider>);
  click('Prepare audit export');
}
async function losePreparation() {
  open();
  const start = screen.getByLabelText('From (UTC)');
  const end = screen.getByLabelText('Through (UTC)');
  fireEvent.change(start, { target: { value: day } });
  fireEvent.change(end, { target: { value: day } });
  click('Prepare export');
  // The original input must be frozen even while the pending-request lookup awaits its digest.
  expect(start).toBeDisabled();
  expect(end).toBeDisabled();
  await screen.findByText(/export could not be confirmed/);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  const marker = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(marker).toContain(receipt.request_id);
  expect(marker).not.toContain(day);
  expect(marker).not.toContain(auth.getAccessToken());
  expect(writes).toBe(1);
}

it('keeps review blocked across a reload and mismatched receipt without issuing another preparation', async () => {
  await losePreparation();
  cleanup();
  resetWriteUncertaintyForTests({ preserveStorage: true });
  await bind();
  await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  open();
  read.mockResolvedValueOnce(json({ ...receipt, start_date: '2026-10-16' }));
  click('Find saved export');
  await screen.findByText(/status is unknown/i);
  expect(screen.queryByRole('button', { name: /acknowledge|download|retry preparation/i })).toBeNull();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  read.mockResolvedValueOnce(json(receipt));
  click('Find saved export');
  await screen.findByRole('button', { name: 'Acknowledge saved export' });
  expect(screen.getByLabelText('From (UTC)')).toHaveValue(day);
  expect(screen.getByLabelText('Through (UTC)')).toHaveValue(day);
  click('Acknowledge saved export');
  await screen.findByRole('button', { name: 'Download CSV' });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
  expect(writes).toBe(1);
});

it('rejects a generic missing receipt and allows only exact unavailable evidence to release the original marker', async () => {
  await losePreparation();
  read.mockResolvedValueOnce(failure('not_found', 404));
  click('Check saved export');
  await screen.findByText(/status is unknown/i);
  expect(screen.queryByRole('button', { name: /acknowledge/i })).toBeNull();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  read.mockResolvedValueOnce(failure('audit_export_unavailable', 404));
  click('Check saved export');
  await screen.findByRole('button', { name: 'Acknowledge unavailable export' });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  click('Acknowledge unavailable export');
  await screen.findByRole('button', { name: 'Prepare export' });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
  expect(writes).toBe(1);
});

it('can start a new export after an acknowledged recovered receipt is no longer available', async () => {
  await losePreparation();
  cleanup();
  open();
  read.mockResolvedValueOnce(json(receipt));
  click('Find saved export');
  await screen.findByRole('button', { name: 'Acknowledge saved export' });
  click('Acknowledge saved export');
  await screen.findByRole('button', { name: 'Download CSV' });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
  read.mockResolvedValueOnce(failure('audit_export_unavailable', 404));
  click('Check saved export');
  await screen.findByText(/unavailable or has expired/);
  expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
  expect(screen.getByRole('button', { name: /^(New|Prepare) export$/ })).toBeEnabled();
  expect(writes).toBe(1);
});

it('requires fresh evidence if a denial invalidates a saved receipt before acknowledgement', async () => {
  await losePreparation();
  read.mockResolvedValueOnce(json(receipt));
  click('Check saved export');
  await screen.findByRole('button', { name: 'Acknowledge saved export' });
  invalidateWriteRecoveryReads();
  click('Acknowledge saved export');
  await screen.findByText(/review changed/i);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Check saved export' })).toBeEnabled();
  expect(writes).toBe(1);
});
