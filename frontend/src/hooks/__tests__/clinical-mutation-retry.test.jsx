import { webcrypto } from 'node:crypto';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryClient } from '@/lib/react-query';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY } from '@/lib/api/v2/writeUncertainty';
import { useCreateConsentGrant } from '../useConsentQueries';
import { useBulkVerifyLabResults, useVerifyLabResult } from '../useLabQueries';

const principal = { id: '73000000-0000-4000-8000-000000000001', facility_id: '73000000-0000-4000-8000-000000000002', active_profile: 'hospital' };
const patient = '73000000-0000-4000-8000-000000000003';
const resultId = '73000000-0000-4000-8000-000000000004';
const cases = [
  ['consent creation', useCreateConsentGrant, { patient_id: patient, scope: 'internal_care_team', purpose: 'Synthetic consent' }, 'consent_create', '/consents'],
  ['single laboratory verification', useVerifyLabResult, { id: resultId }, 'lab_result_verify', `/laboratory/results/${resultId}/verify`],
  ['bulk laboratory verification', useBulkVerifyLabResults, { result_ids: [resultId] }, 'lab_results_bulk_verify', '/laboratory/results/bulk-verify'],
];
const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const oldDefaults = queryClient.getDefaultOptions();
const reply = (status, code) => new Response(JSON.stringify({ error: { code, message: 'Synthetic write response', details: {} }, request_id: 'synthetic-request' }), { status, headers: { 'content-type': 'application/json' } });
const wrapper = ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  __resetV2ApiClientForTests();
  sessionStorage.clear();
  queryClient.clear();
  // Use the real application's retry policy; only shorten its backoff for this test.
  queryClient.setDefaultOptions({ ...oldDefaults, mutations: { ...oldDefaults.mutations, retryDelay: 0 } });
  configureV2ApiClient({ getAccessToken: () => 'synthetic-token', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic-authority', principal }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal);
});
afterEach(() => {
  cleanup(); onlineManager.setOnline(true); queryClient.clear(); queryClient.setDefaultOptions(oldDefaults);
  __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = oldRuntime;
});

describe.each(cases)('%s uses the production mutation policy', (_name, hook, payload, prefix, path) => {
  it('handles a disconnected submission immediately and never sends it on reconnect', async () => {
    const dispatches = [];
    fetch.mockImplementation(async () => {
      dispatches.push(onlineManager.isOnline() ? 'reconnected' : 'disconnected');
      throw new TypeError('Synthetic network loss');
    });
    const { result } = renderHook(hook, { wrapper });
    onlineManager.setOnline(false);
    let completion;
    await act(async () => {
      completion = result.current.mutateAsync(payload).then(() => 'saved', () => 'failed');
    });
    // Observe both outcomes so a regression records the delayed dispatch
    // instead of just hanging until the test harness times out.
    await waitFor(() => expect(result.current.isPaused || result.current.isError).toBe(true));
    const paused = result.current.isPaused;
    await act(async () => {
      onlineManager.setOnline(true);
      await queryClient.resumePausedMutations();
      expect(await completion).toBe('failed');
    });
    expect({ paused, dispatches }).toEqual({ paused: false, dispatches: ['disconnected'] });
    expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
    await act(async () => { await expect(result.current.mutateAsync(payload)).rejects.toBeDefined(); });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not automatically repeat a dispatched write after a definite error', async () => {
    fetch.mockImplementation(() => Promise.resolve(reply(409, `${prefix}_failed`)));
    const { result } = renderHook(hook, { wrapper });
    await act(async () => { await expect(result.current.mutateAsync(payload)).rejects.toBeDefined(); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(`http://localhost:8080/api/v2${path}`);
    expect(fetch.mock.calls[0][1].method).toBe('POST');
    expect(getWriteUncertaintySnapshot().entries).toEqual([]);
    // A definite rejection allows a deliberate new attempt, but no automatic POST.
    await act(async () => { await expect(result.current.mutateAsync(payload)).rejects.toBeDefined(); });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retains the opaque review barrier on an unconfirmed write and blocks another dispatch', async () => {
    fetch.mockImplementation(() => Promise.resolve(reply(409, `${prefix}_write_unconfirmed`)));
    const { result } = renderHook(hook, { wrapper });
    await act(async () => { await expect(result.current.mutateAsync(payload)).rejects.toBeDefined(); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
    const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
    for (const privateValue of [patient, resultId, principal.id, principal.facility_id, 'Synthetic consent', 'synthetic-token']) expect(stored).not.toContain(privateValue);
    await act(async () => { await expect(result.current.mutateAsync(payload)).rejects.toBeDefined(); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  });
});

it('rejects an unconfirmed session before dispatch and cannot resume it as a newly confirmed session', async () => {
  let confirmed = false;
  configureV2ApiClient({ canUseSession: () => confirmed });
  const { result } = renderHook(useCreateConsentGrant, { wrapper });
  onlineManager.setOnline(false);
  await act(async () => {
    await expect(result.current.mutateAsync(cases[0][2])).rejects.toThrow('Current session access is being checked');
  });
  confirmed = true;
  onlineManager.setOnline(true);
  await queryClient.resumePausedMutations();
  expect(fetch).not.toHaveBeenCalled();
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});

it('preserves the production retry for reads', async () => {
  const read = vi.fn().mockRejectedValueOnce(new TypeError('Synthetic transient read')).mockResolvedValueOnce('saved value');
  await expect(queryClient.fetchQuery({ queryKey: ['synthetic-retry-control'], queryFn: read, retryDelay: 0 })).resolves.toBe('saved value');
  expect(read).toHaveBeenCalledTimes(2);
});
