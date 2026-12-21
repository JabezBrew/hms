import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import {
  acknowledgeWriteReview, activateWriteUncertainty, auditExportRecoveryCandidate,
  getNonAuditWriteUncertaintySnapshot, getWriteUncertaintySnapshot, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const requestId = '21db5b84-350e-45f5-a7e2-7522cb075c42';
const principal = { id: 'f20a2342-166f-42c2-a276-2fe45ea4096f', facility_id: '580c488e-088f-4258-878c-ffd5ab23090f', active_profile: 'hospital' };
const path = '/api/v2/admin/audit-exports';
const body = { request_id: requestId, start_date: '2026-12-02', end_date: '2026-12-04' };
const receipt = { ...body, prepared_at: '2026-12-10T08:00:00Z', expires_at: '2026-12-10T08:15:00Z', event_count: 1 };
const originalRuntime = window.__HMS_RUNTIME_CONFIG__;

function bind(readOnly = false) {
  const authority = 'synthetic-audit-authority';
  configureV2ApiClient({ getAccessToken: () => 'synthetic-audit-token', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  const transport = getV2ClientScopeKey();
  bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: 'synthetic-audit-owner' })
    .update({ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal, { authority, transport });
}

const prepare = (input = body) => v2Request({ method: 'POST', path, body: input });
const read = () => v2Request({ path: `${path}/{request_id}`, pathParams: { request_id: requestId } });
const download = () => v2Request({ method: 'POST', path: `${path}/{request_id}/download`, pathParams: { request_id: requestId } });
const json = (data) => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  __resetV2ApiClientForTests();
  bind();
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
});

it('permits only exact preparation retry after the reply is lost', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply'));
  await expect(prepare()).rejects.toMatchObject({ status: 0 });
  await expect(prepare({ ...body, end_date: '2026-12-03' })).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(json(receipt));
  await prepare();
  expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('reviews the same saved UUID and submitted dates after reload', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply'));
  await expect(prepare()).rejects.toMatchObject({ status: 0 });
  resetWriteUncertaintyForTests({ preserveStorage: true });
  bind();
  await vi.waitFor(async () => expect(await auditExportRecoveryCandidate()).toMatchObject({ requestId }));
  fetch.mockResolvedValueOnce(json({ ...receipt, end_date: '2026-12-03' }));
  await read();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(json(receipt));
  await read();
  const entry = getWriteUncertaintySnapshot().entries[0];
  expect(entry.reviewed).toBe(true);
  await acknowledgeWriteReview(entry.id, principal);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('keeps writable network requirements without creating an uncertain workflow after a lost file response', async () => {
  bind(true);
  await expect(download()).rejects.toMatchObject({ status: 403 });
  expect(fetch).toHaveBeenCalledTimes(0);
  bind();
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost download reply'));
  await expect(download()).rejects.toMatchObject({ status: 0 });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('does not let a local export preparation marker block unrelated writes', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply'));
  await expect(prepare()).rejects.toMatchObject({ status: 0 });
  fetch.mockResolvedValueOnce(json({}));
  await v2Request({ method: 'POST', path: '/api/v2/admin/positions', body: {} });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
});

it('accepts only authorized exact unavailability evidence for retiring a local marker', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply'));
  await expect(prepare()).rejects.toMatchObject({ status: 0 });
  const unavailable = (code) => new Response(JSON.stringify({ error: { code } }), { status: 404, headers: { 'content-type': 'application/json' } });
  fetch.mockResolvedValueOnce(unavailable('not_found'));
  await expect(read()).rejects.toMatchObject({ status: 404 });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(unavailable('audit_export_unavailable'));
  await expect(v2Request({ path: `${path}/{request_id}`, pathParams: { request_id: principal.id } })).rejects.toMatchObject({ status: 404 });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(unavailable('audit_export_unavailable'));
  await expect(read()).rejects.toMatchObject({ status: 404 });
  const entry = getWriteUncertaintySnapshot().entries[0];
  expect(entry.reviewed).toBe(true);
  await acknowledgeWriteReview(entry.id, principal);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('keeps audit-only uncertainty local while preserving all other barriers in non-audit workflows', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply'));
  await expect(prepare()).rejects.toMatchObject({ status: 0 });
  const view = getNonAuditWriteUncertaintySnapshot();
  expect(view).toBe(getNonAuditWriteUncertaintySnapshot());
  expect(view).toEqual({ entries: [], unavailable: false });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost ordinary reply'));
  const create = () => v2Request({ method: 'POST', path: '/api/v2/admin/positions', body: {} });
  await expect(create()).rejects.toMatchObject({ status: 0 });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(2);
  expect(getNonAuditWriteUncertaintySnapshot().entries).toEqual([getWriteUncertaintySnapshot().entries[1]]);
  await expect(create()).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([undefined, 'true'])('preserves the broader barrier for a legacy or malformed audit marker (%s)', async flag => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply'));
  await expect(prepare()).rejects.toMatchObject({ status: 0 });
  const stored = JSON.parse(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY));
  stored.entries[0].audit_export_only = flag;
  sessionStorage.setItem(WRITE_UNCERTAINTY_KEY, JSON.stringify(stored));
  resetWriteUncertaintyForTests({ preserveStorage: true });
  bind();
  await vi.waitFor(() => expect(getNonAuditWriteUncertaintySnapshot().entries).toHaveLength(1));
  expect(getNonAuditWriteUncertaintySnapshot()).toBe(getWriteUncertaintySnapshot());
  expect(fetch).toHaveBeenCalledOnce();
});
