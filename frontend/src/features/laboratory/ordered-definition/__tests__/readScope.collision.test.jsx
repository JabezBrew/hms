// Controlled digest collisions only. Real provider, request-owner guard,
// network API/response clocks and read admission; synthetic HTTP/producer data.
// This does not demonstrate a natural hash collision or native authorization.
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { providerUser } from '@/features/auth/providerUser';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { clockToken, clockNetwork } from '@/features/auth/__tests__/clock-fixtures';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { currentNetworkAuthorityScope, networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { useNetworkRequestGuard } from '@/features/settings/network/useNetworkRequestGuard';
import { networkApi } from '@/features/settings/network/api';
import { usePatientChronicleStartup } from '@/features/patients/hooks/usePatientQueries';
import { useChronicleTimelineData } from '@/features/patients/chronicle/useChronicleTimelineData';
import { laboratoryApi } from '@/features/laboratory/api';
import { useLabOrders, usePaginatedLabOrders, useLabResults, usePaginatedLabResults } from '@/hooks/useLabQueries';
import { observationAdmitted, readObservation, useObservationQuery, useObservationScope } from '../readScope';
import { captured, ids, order, result } from './fixtures';

vi.mock('@/shared/lib/privateQueryKey', () => ({ hashQueryValue: () => 'controlled-colliding-digest' }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
const key = ['laboratory', 'results', 'list', { search_hash: 'opaque-collision-control' }];
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const json = (data, page) => new Response(JSON.stringify({ data, ...(page ? { page } : {}) }), { headers: { 'content-type': 'application/json' } });
let user, decision, client, bearer, networkOverrides, respond;

function Wrapper({ children }) {
  useNetworkRequestGuard(user, { confirmed: Boolean(decision), decision });
  return <AuthContext.Provider value={{ user, getAccessToken: () => bearer }}>
    <ReadOnlyModeProvider network={{ confirmed: Boolean(decision), decision }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ReadOnlyModeProvider>
  </AuthContext.Provider>;
}
async function confirm(view, props) {
  await act(async () => { decision = await networkApi.current(); });
  view.rerender(props);
  expect(networkClockCurrent(decision)).toBe(true);
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken({ ordinary: true }); bearer = token.access_token;
  user = providerUser(adaptV2AuthTokenResponse({ data: token }), 'QA28');
  decision = null; networkOverrides = {}; respond = () => { throw new Error('Unexpected synthetic route category'); };
  configureV2ApiClient({ getAccessToken: () => bearer, getFacilityCode: () => 'QA28', canRefreshSession: () => false });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => new URL(url).pathname === '/api/v2/auth/network-access'
    ? json({ ...clockNetwork(), ...networkOverrides }) : respond(url, options)));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(() => { cleanup(); client.clear(); __resetV2ApiClientForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

it.each([{ policy_version: 2 }, { read_only: true }])('revokes retained reads on actual network change despite equal digests %j', async change => {
  const pending = deferred();
  const read = vi.fn().mockResolvedValueOnce({ results: [result()] }).mockImplementationOnce(() => pending.promise);
  const view = renderHook(() => useObservationQuery({ queryKey: key, read }), { wrapper: Wrapper });
  await confirm(view); await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  const oldData = view.result.current.data, oldKey = view.result.current.observationQueryKey;
  const oldDecision = decision, originalAuthority = currentNetworkAuthorityScope(), transport = getV2ClientScopeKey();
  networkOverrides = change; await confirm(view);
  expect(networkClockCurrent(oldDecision)).toBe(true);
  expect(currentNetworkAuthorityScope()).toBe(originalAuthority); expect(getV2ClientScopeKey()).toBe(transport);
  expect(view.result.current.data).toBeUndefined(); expect(observationAdmitted(oldData)).toBe(false);
  expect(client.getQueryData(oldKey)).toBe(oldData);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(view.result.current.observationQueryKey).not.toEqual(oldKey);
  await act(async () => pending.resolve({ results: [{ ...result(), id: ids[7] }] }));
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(ids[7]));
});

it.each(['capabilities', 'features', 'patient_visibility', 'assurance_version'])('distinguishes exact same-JWT %s owner changes despite equal authority digests', async field => {
  const pending = deferred();
  const read = vi.fn().mockResolvedValueOnce({ results: [result()] }).mockImplementationOnce(() => pending.promise);
  const view = renderHook(() => useObservationQuery({ queryKey: key, read }), { wrapper: Wrapper });
  await confirm(view); await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  const oldData = view.result.current.data, oldKey = view.result.current.observationQueryKey;
  const oldDecision = decision, authority = currentNetworkAuthorityScope(), transport = getV2ClientScopeKey();
  user = structuredClone(user);
  if (field === 'capabilities') user.adminAccess.capabilities.push('synthetic.extra.read');
  else if (field === 'assurance_version') user.accessContext.auth_security.assurance_version += 1;
  else user.accessContext[field].push(field === 'features' ? 'synthetic-extra-feature' : 'synthetic-extra-visibility');
  view.rerender();
  expect(currentNetworkAuthorityScope()).toBe(authority); expect(getV2ClientScopeKey()).toBe(transport);
  expect(networkClockCurrent(oldDecision)).toBe(true);
  expect(view.result.current.data).toBeUndefined(); expect(observationAdmitted(oldData)).toBe(false);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(view.result.current.observationQueryKey).not.toEqual(oldKey);
  await act(async () => pending.resolve({ results: [{ ...result(), id: ids[7] }] }));
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(ids[7]));
});

it('keeps semantically equivalent rebuilt keys and canonical owner facts stable', async () => {
  const read = vi.fn().mockResolvedValue({ results: [result()] });
  let reordered = false;
  const view = renderHook(() => useObservationQuery({ queryKey: [...key.slice(0, -1), reordered
    ? { status: 'entered', ...key.at(-1) } : { ...key.at(-1), status: 'entered' }], read }), { wrapper: Wrapper });
  await confirm(view); await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  const oldData = view.result.current.data, oldKey = view.result.current.observationQueryKey;
  user = structuredClone(user); user.adminAccess.capabilities.reverse(); user.accessContext.features.reverse();
  user.accessContext.patient_visibility.reverse();
  user.accessContext.auth_security = Object.fromEntries(Object.entries(user.accessContext.auth_security).reverse());
  reordered = true;
  view.rerender(); await act(async () => {});
  expect(view.result.current.data).toBe(oldData); expect(view.result.current.observationQueryKey).toEqual(oldKey);
  expect(read).toHaveBeenCalledTimes(1); expect(observationAdmitted(oldData)).toBe(true);
});

it('requires a fresh exact target through A to B to A and keeps private target facts out of keys', async () => {
  const pendingB = deferred(), pendingA = deferred();
  const read = vi.fn().mockResolvedValueOnce({ results: [result()] })
    .mockImplementationOnce(() => pendingB.promise).mockImplementationOnce(() => pendingA.promise);
  const firstTarget = 'synthetic-private-target-A', otherTarget = 'synthetic-private-target-B';
  const view = renderHook(({ target }) => useObservationQuery({ queryKey: key, readOwner: { target }, read }),
    { initialProps: { target: firstTarget }, wrapper: Wrapper });
  await confirm(view, { target: firstTarget }); await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  const oldData = view.result.current.data;
  view.rerender({ target: otherTarget }); expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  view.rerender({ target: firstTarget }); expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(read.mock.calls[1][0].aborted).toBe(true);
  await act(async () => pendingB.resolve({ results: [{ ...result(), id: ids[6] }] }));
  expect(view.result.current.data).toBeUndefined(); expect(observationAdmitted(oldData)).toBe(false);
  await act(async () => pendingA.resolve({ results: [{ ...result(), id: ids[7] }] }));
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(ids[7]));
  const stored = JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey));
  for (const privateValue of [firstTarget, otherTarget, bearer, user.id, user.accessContext.facility_id]) expect(stored).not.toContain(privateValue);
});

it.each([
  ['orders', useLabOrders, 'getLabOrders', order],
  ['paginated orders', usePaginatedLabOrders, 'getLabOrdersPaginated', order],
  ['results', useLabResults, 'getLabResults', result],
  ['paginated results', usePaginatedLabResults, 'getLabResultsPaginated', result],
])('binds actual %s filters across equal search digests and A to B to A', async (_label, useList, method, row) => {
  const firstSearch = 'synthetic private search A', otherSearch = 'synthetic private search B';
  const pendingB = deferred(), pendingA = deferred();
  // Only the producer is synthetic. The actual list hook, filter sanitizer,
  // provider, guard, response clock and admission implementation remain real.
  const producer = vi.spyOn(laboratoryApi, method).mockResolvedValueOnce({ results: [row()] })
    .mockImplementationOnce(() => pendingB.promise).mockImplementationOnce(() => pendingA.promise);
  const view = renderHook(({ filters }) => useList(filters), { initialProps: { filters: { search: firstSearch } }, wrapper: Wrapper });
  await confirm(view, { filters: { search: firstSearch } });
  await waitFor(() => expect(view.result.current.data?.results).toHaveLength(1));
  const oldData = view.result.current.data, oldKey = view.result.current.observationQueryKey;
  view.rerender({ filters: { search: firstSearch } }); await act(async () => {});
  expect(producer).toHaveBeenCalledTimes(1); expect(view.result.current.observationQueryKey).toEqual(oldKey);
  view.rerender({ filters: { search: otherSearch } }); expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(producer).toHaveBeenCalledTimes(2));
  view.rerender({ filters: { search: firstSearch } }); expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(producer).toHaveBeenCalledTimes(3));
  expect(producer.mock.calls[1][1].signal.aborted).toBe(true); expect(observationAdmitted(oldData)).toBe(false);
  await act(async () => pendingB.resolve({ results: [{ ...row(), id: ids[6] }] }));
  expect(view.result.current.data).toBeUndefined();
  await act(async () => pendingA.resolve({ results: [{ ...row(), id: ids[7] }] }));
  await waitFor(() => expect(view.result.current.data?.results[0].id).toBe(ids[7]));
  const stored = JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey));
  expect(stored).not.toContain(firstSearch); expect(stored).not.toContain(otherSearch);
});

it.each([
  ['Date', () => ({ status: new Date('2026-11-04T12:00:00Z') })],
  ['Map', () => new Map([['status', 'entered']])],
  ['Set', () => new Set(['entered'])],
  ['nonfinite number', () => ({ status: Infinity })],
  ['cycle', () => { const value = {}; value.self = value; return value; }],
  ['sparse array', () => new Array(2)],
])('conceals and disables unsupported %s ownership without serializing it into a query', async (_label, create) => {
  const invalid = create(), read = vi.fn();
  const view = renderHook(() => useObservationQuery({ queryKey: ['laboratory', invalid], readOwner: invalid, read }), { wrapper: Wrapper });
  await confirm(view); await act(async () => {});
  expect(view.result.current.data).toBeUndefined(); expect(view.result.current.error).toBeInstanceOf(Error);
  expect(read).not.toHaveBeenCalled();
  expect(view.result.current.observationQueryKey.slice(0, 2)).toEqual(['laboratory', 'observation-unavailable']);
});

it('rejects accessor ownership without executing its getter', async () => {
  const getter = vi.fn(() => 'synthetic private accessor'), read = vi.fn();
  const invalid = Object.defineProperty({}, 'search', { enumerable: true, get: getter });
  const view = renderHook(() => useObservationQuery({ queryKey: ['laboratory', invalid], readOwner: invalid, read }), { wrapper: Wrapper });
  await confirm(view); await act(async () => {});
  expect(view.result.current.data).toBeUndefined(); expect(read).not.toHaveBeenCalled(); expect(getter).not.toHaveBeenCalled();
});

it('refuses a held scope capture after its exact context changes and returns', async () => {
  const view = renderHook(({ target }) => useObservationScope(true, { target }), { initialProps: { target: 'A' }, wrapper: Wrapper });
  await confirm(view, { target: 'A' }); const held = view.result.current;
  view.rerender({ target: 'B' }); view.rerender({ target: 'A' });
  const read = vi.fn().mockResolvedValue({ results: [result()] });
  await expect(readObservation(held, read)).rejects.toMatchObject({ name: 'AbortError' });
  expect(read).not.toHaveBeenCalled();
});

function ObservationProbe({ label, target, read }) {
  const query = useObservationQuery({ queryKey: key, readOwner: { target }, read });
  return <div><output aria-label={label}>{query.data?.results[0].id || 'unavailable'}</output>
    <button type="button" onClick={() => { void query.refetch(); }}>Refresh {label}</button></div>;
}

it('keeps simultaneous equal-digest observers independent through one unmount, abort and remount', async () => {
  const pending = deferred();
  const first = vi.fn().mockResolvedValueOnce({ results: [result()] })
    .mockImplementationOnce(() => pending.promise).mockResolvedValueOnce({ results: [{ ...result(), id: ids[7] }] });
  const second = vi.fn().mockResolvedValue({ results: [{ ...result(), id: ids[6] }] });
  const probes = showFirst => <>
    {showFirst && <ObservationProbe key="first" label="first observation" target="synthetic-private-first-target" read={first} />}
    <ObservationProbe key="second" label="second observation" target="synthetic-private-second-target" read={second} />
  </>;
  const view = render(probes(true), { wrapper: Wrapper });
  await act(async () => { decision = await networkApi.current(); }); view.rerender(probes(true));
  await waitFor(() => expect(screen.getByLabelText('first observation')).toHaveTextContent(result().id));
  await waitFor(() => expect(screen.getByLabelText('second observation')).toHaveTextContent(ids[6]));
  expect(first).toHaveBeenCalledTimes(1); expect(second).toHaveBeenCalledTimes(1);
  const initialQueries = client.getQueryCache().getAll().filter(query => query.getObserversCount() > 0
    && key.slice(0, 3).every((part, index) => query.queryKey[index] === part));
  expect(initialQueries).toHaveLength(2); expect(initialQueries[0].queryKey).not.toEqual(initialQueries[1].queryKey);
  const retainedSecond = initialQueries.find(query => query.state.data?.results?.[0]?.id === ids[6]);
  const secondKey = retainedSecond.queryKey, secondData = retainedSecond.state.data;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh first observation' }));
  await waitFor(() => expect(first).toHaveBeenCalledTimes(2));
  view.rerender(probes(false)); expect(first.mock.calls[1][0].aborted).toBe(true);
  await act(async () => pending.resolve({ results: [{ ...result(), id: ids[5] }] }));
  expect(screen.queryByLabelText('first observation')).not.toBeInTheDocument();
  expect(screen.getByLabelText('second observation')).toHaveTextContent(ids[6]);
  expect(client.getQueryData(secondKey)).toBe(secondData); expect(observationAdmitted(secondData)).toBe(true);
  view.rerender(probes(true));
  await waitFor(() => expect(screen.getByLabelText('first observation')).toHaveTextContent(ids[7]));
  expect(screen.getByLabelText('second observation')).toHaveTextContent(ids[6]);
  expect(first).toHaveBeenCalledTimes(3); expect(second).toHaveBeenCalledTimes(1);
});

it.each([false, true])('seeds only the exact patient timeline under equal digests (different patient: %s)', async differentPatient => {
  const otherPatient = '28282828-0000-4000-8000-000000000099';
  const entry = { id: ids[3], entry_id: ids[3], type: 'lab_result', entry_type: 'lab_result', timestamp: '2026-05-01T09:00:00Z',
    title: 'Synthetic result', data: result(captured()) };
  respond = (url, { signal }) => {
    if (new URL(url).pathname.endsWith('/chronicle')) return json({ generated_at: '2026-11-04T12:05:00Z',
      patient: { id: ids[1], patient_code: 'SYNTHETIC-28', display_name: 'Synthetic patient' }, active_context: {},
      lab_results: [result()], summaries: { labs: [result()] }, timeline: { data: [entry], page: { limit: 20, has_next: false, next_cursor: null } } });
    if (new URL(url).pathname.endsWith('/chronicle/timeline')) return new Promise((_resolve, reject) => {
      const abort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    });
    throw new Error('Unexpected synthetic route category');
  };
  const view = renderHook(() => {
    const startup = usePatientChronicleStartup(ids[1]);
    const timeline = useChronicleTimelineData({ activeFilter: 'all', canFetchClinical: true, chronicleContext: startup.data,
      debouncedSearch: '', isWardRoundMode: false, patientId: differentPatient ? otherPatient : ids[1],
      resolvedVisitScope: 'all', rustV2Mode: true, selectedEncounterId: null });
    return { startup, timeline };
  }, { wrapper: Wrapper });
  await confirm(view); await waitFor(() => expect(view.result.current.startup.data?.timeline).toBeDefined());
  expect(observationAdmitted(view.result.current.startup.data.timeline)).toBe(true);
  if (differentPatient) {
    expect(view.result.current.timeline.timelineDisplayData).toBeUndefined();
    const targetQueries = client.getQueryCache().getAll().filter(query => query.queryKey.includes(otherPatient) && query.queryKey.includes('timeline'));
    expect(targetQueries.length).toBeGreaterThan(0);
    expect(targetQueries.every(query => query.state.data === undefined)).toBe(true);
  } else {
    await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages[0].results[0].id).toBe(ids[3]));
    expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/chronicle/timeline'))).toHaveLength(0);
  }
});
