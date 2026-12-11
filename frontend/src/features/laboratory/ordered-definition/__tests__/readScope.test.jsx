// Planned React Query/lifetime tests, UNRUN. Synthetic producer only; real
// scoped notifications, network clock, provider context and query admission.
import { StrictMode } from 'react';
import { webcrypto } from 'node:crypto';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { providerUser } from '@/features/auth/providerUser';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { clockToken, clockNetwork } from '@/features/auth/__tests__/clock-fixtures';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { networkApi } from '@/features/settings/network/api';
import { useObservationQuery } from '../readScope';
import { ids, result } from './fixtures';

const runtime = window.__HMS_RUNTIME_CONFIG__;
let user, decision, client, binding, token;
async function establish(value) {
  binding?.release(); user = value;
  const principal = { id: user.id, facility_id: user.accessContext.facility_id, active_profile: user.accessContext.active_profile, session_version: user.accessContext.session_version, permission_version: user.accessContext.permission_version };
  binding = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), principal, readOwnerValue: JSON.stringify(principal) });
  decision = await networkApi.current(); binding.update({ confirmed: true, decision });
}
function Wrapper({ children }) {
  return <AuthContext.Provider value={{ user }}><ReadOnlyModeProvider network={{ confirmed: true, decision }}><QueryClientProvider client={client}>{children}</QueryClientProvider></ReadOnlyModeProvider></AuthContext.Provider>;
}
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  token = clockToken({ ordinary: true }); configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'QA28', canRefreshSession: () => false });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: clockNetwork() }), { headers: { 'content-type': 'application/json' } })));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await establish(providerUser(adaptV2AuthTokenResponse({ data: token }), 'QA28'));
});
afterEach(() => { cleanup(); binding?.release(); client.clear(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
const key = ['laboratory', 'results', 'list', { search_hash: 'synthetic-hash' }];

it('masks old good data on malformed fresh response and when caller disables its reader', async () => {
  const read = vi.fn().mockResolvedValue({ results: [result()] });
  const view = renderHook(({ enabled }) => useObservationQuery({ queryKey: key, read, enabled }), { initialProps: { enabled: true }, wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  read.mockRejectedValueOnce(Object.assign(new Error('Synthetic invalid current observation'), { code: 'laboratory_observation_unavailable' }));
  await act(async () => { await view.result.current.refetch(); });
  await waitFor(() => expect(view.result.current.data).toBeUndefined());
  expect(client.getQueryData(view.result.current.observationQueryKey)?.results).toHaveLength(1);
  read.mockResolvedValueOnce({ results: [result()] }); await act(async () => { await view.result.current.refetch(); });
  await waitFor(() => expect(view.result.current.data).toBeDefined());
  view.rerender({ enabled: false }); expect(view.result.current.data).toBeUndefined();
});
it('does not publish a late first A or B read after A→B→A even when the query key returns to A', async () => {
  const pending = []; const read = vi.fn(() => new Promise(resolve => pending.push(resolve)));
  const original = user;
  const view = renderHook(() => useObservationQuery({ queryKey: key, read }), { wrapper: Wrapper });
  await waitFor(() => expect(pending).toHaveLength(1));
  await act(async () => { await establish({ ...original, accessContext: { ...original.accessContext, permission_version: original.accessContext.permission_version + 1 } }); });
  view.rerender(); await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => { await establish(original); }); view.rerender();
  await waitFor(() => expect(pending).toHaveLength(3));
  expect(view.result.current.data).toBeUndefined();
  await act(async () => { pending[0]({ results: [{ id: 'old-A' }] }); pending[1]({ results: [{ id: 'old-B' }] }); });
  expect(view.result.current.data).toBeUndefined();
  await act(async () => { pending[2]({ results: [{ id: 'current-A' }] }); });
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe('current-A'));
  const storedKeys = JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey));
  expect(storedKeys).toContain('ordered-definition-v1'); expect(storedKeys).not.toContain('Synthetic recorded definition');
});
it('survives StrictMode cleanup/resubscribe without admitting its abandoned first response', async () => {
  const pending = []; const read = vi.fn(() => new Promise(resolve => pending.push(resolve)));
  const view = renderHook(() => useObservationQuery({ queryKey: key, read }), { wrapper: ({ children }) => <StrictMode><Wrapper>{children}</Wrapper></StrictMode> });
  await waitFor(() => expect(pending.length).toBeGreaterThan(0));
  await act(async () => { pending.forEach(resolve => resolve({ results: [result()] })); });
  await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  view.unmount();
});
it.each([{ policy_version: 2 }, { read_only: true }])('rekeys and obtains a fresh admitted read after network change %j with the same user and transport', async change => {
  const read = vi.fn().mockResolvedValueOnce({ results: [result()] }).mockResolvedValueOnce({ results: [{ ...result(), id: ids[7] }] });
  const view = renderHook(() => useObservationQuery({ queryKey: key, read }), { wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(result().id));
  const oldKey = view.result.current.observationQueryKey, originalUser = user, transport = getV2ClientScopeKey();
  fetch.mockImplementation(async () => new Response(JSON.stringify({ data: { ...clockNetwork(), ...change } }), { headers: { 'content-type': 'application/json' } }));
  await act(async () => { decision = await networkApi.current(); binding.update({ confirmed: true, decision }); });
  view.rerender();
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(ids[7]));
  expect(read).toHaveBeenCalledTimes(2);
  expect(view.result.current.observationQueryKey).not.toEqual(oldKey);
  expect(user).toBe(originalUser); expect(getV2ClientScopeKey()).toBe(transport);
});
it('masks denial and requires a fresh read on restoration even when returning to a retained old cache key', async () => {
  client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
  const read = vi.fn().mockResolvedValueOnce({ results: [result()] }).mockResolvedValueOnce({ results: [{ ...result(), id: ids[7] }] });
  const seen = [];
  const view = renderHook(() => { const current = useObservationQuery({ queryKey: key, read }); seen.push(current.data?.results[0].id); return current; }, { wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(result().id));
  const oldKey = view.result.current.observationQueryKey;
  fetch.mockImplementation(async () => new Response(JSON.stringify({ data: { ...clockNetwork(), access_allowed: false, read_only: true } }), { headers: { 'content-type': 'application/json' } }));
  await act(async () => { decision = await networkApi.current(); binding.update({ confirmed: true, decision }); });
  view.rerender(); expect(view.result.current.data).toBeUndefined();
  expect(client.getQueryData(oldKey)?.results[0].id).toBe(result().id);
  fetch.mockImplementation(async () => new Response(JSON.stringify({ data: clockNetwork() }), { headers: { 'content-type': 'application/json' } }));
  await act(async () => { decision = await networkApi.current(); binding.update({ confirmed: true, decision }); });
  const restoredAt = seen.length; view.rerender();
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(ids[7]));
  expect(view.result.current.observationQueryKey).toEqual(oldKey);
  expect(read).toHaveBeenCalledTimes(2);
  expect(seen.slice(restoredAt)).not.toContain(result().id);
});

it('keeps equal rebuilt filters stable with real opaque digests and omitted undefined fields', async () => {
  const read = vi.fn().mockResolvedValue({ results: [result()] });
  const first = { search_hash: 'synthetic-opaque-filter', status: 'entered', category: undefined };
  const view = renderHook(({ filters }) => useObservationQuery({
    queryKey: ['laboratory', 'results', 'list', { filters }], readOwner: filters, read,
  }), { initialProps: { filters: first }, wrapper: Wrapper });
  await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  const previous = view.result.current.data, previousKey = view.result.current.observationQueryKey;
  view.rerender({ filters: { status: 'entered', search_hash: first.search_hash } });
  await act(async () => {});
  expect(view.result.current.data).toBe(previous); expect(view.result.current.observationQueryKey).toEqual(previousKey);
  expect(read).toHaveBeenCalledTimes(1);
});
