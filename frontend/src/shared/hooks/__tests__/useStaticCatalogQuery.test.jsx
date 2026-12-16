import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { catalogFixture } from '@/tests/staticCatalogFixture';
import { clearAllCockpitCaches } from '@/lib/cockpit-cache';
import { invalidateServerClockReads } from '@/shared/lib/serverClock';
import { useStaticCatalogQuery } from '../useStaticCatalogQuery';

const queryKey = ['synthetic', 'services'];
const metadata = { pageSize: 25, rows: 2 };
const config = {
  catalog: 'services', variant: 25, eligible: true,
  project: data => ({ pageSize: 25, rows: data.length }),
};
let fixture;

function mount(queryFn, settings = config) {
  return renderHook(() => ({ client: useQueryClient(), result: useStaticCatalogQuery({
    queryFn, queryKey, retry: false, gcTime: 0,
  }, settings) }), { wrapper: fixture.wrapper });
}

async function seed() {
  const source = [{ id: '10101010-0000-4000-8000-000000000099', label: 'private fixture' }, {}];
  const view = mount(async () => source);
  await waitFor(() => expect(fixture.records.size).toBe(1));
  const [record] = fixture.records.values();
  expect(record.value).toEqual({ nonPhi: true, metadata });
  expect(record.userId).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(record)).not.toMatch(/private fixture|10101010-|synthetic\.token/);
  view.unmount();
  fixture.adapter.getRecord.mockClear();
  return record;
}

beforeEach(() => { fixture = catalogFixture(); });
afterEach(() => {
  cleanup();
  fixture.reset();
});

it('hydrates only display metadata and keeps the live read pending until an authorized answer', async () => {
  await seed();
  const { promise, resolve } = Promise.withResolvers();
  const queryFn = vi.fn(() => promise);
  const { result } = mount(queryFn);
  expect(queryFn).toHaveBeenCalledOnce();
  await waitFor(() => expect(result.current.result.catalogMetadata).toEqual(metadata));
  expect(result.current.result.isLoading).toBe(true);
  expect(result.current.result.data).toBeUndefined();
  expect(result.current.client.getQueryData(queryKey)).toBeUndefined();
  const live = [{ id: 3 }];
  await act(async () => resolve(live));
  await waitFor(() => expect(result.current.result.data).toEqual(live));
  expect(result.current.result.catalogMetadata).toBeNull();
  await waitFor(() => expect([...fixture.records.values()][0].value.metadata.rows).toBe(1));
});

it('retires metadata on a fast background failure even if the fetching state was batched', async () => {
  const queryFn = vi.fn().mockResolvedValueOnce([{}, {}]).mockRejectedValueOnce(new Error('unavailable'));
  const { result } = mount(queryFn);
  await waitFor(() => expect(fixture.records.size).toBe(1));
  await act(async () => { await result.current.result.refetch(); });
  await waitFor(() => expect(fixture.records.size).toBe(0));
  expect(result.current.result.catalogMetadata).toBeNull();
});

it('does not reuse a previous loading preview when a retry finds an expired record', async () => {
  const prior = await seed();
  const { promise, reject } = Promise.withResolvers();
  const queryFn = vi.fn().mockReturnValueOnce(promise).mockReturnValue(new Promise(() => {}));
  const { result } = mount(queryFn);
  await waitFor(() => expect(result.current.result.catalogMetadata).toEqual(metadata));
  await act(async () => { reject(new Error('unavailable')); });
  await waitFor(() => expect(fixture.records.size).toBe(0));
  fixture.adapter.getRecord.mockResolvedValueOnce({ ...prior, expiresAt: Date.now() - 1 });
  act(() => { void result.current.result.refetch(); });
  await waitFor(() => expect(fixture.adapter.getRecord).toHaveBeenCalledTimes(2));
  expect(result.current.result.isLoading).toBe(true);
  expect(result.current.result.catalogMetadata).toBeNull();
});

it('rejects a late IndexedDB read after logout', async () => {
  const prior = await seed();
  const { promise, resolve } = Promise.withResolvers();
  fixture.adapter.getRecord.mockReturnValueOnce(promise);
  const { result } = mount(() => new Promise(() => {}));
  await waitFor(() => expect(fixture.adapter.getRecord).toHaveBeenCalledOnce());
  await act(async () => {
    await clearAllCockpitCaches({ reason: 'logout' });
    resolve(prior);
  });
  expect(result.current.result.catalogMetadata).toBeNull();
  expect(fixture.records.size).toBe(0);
});

it('does not reuse old storage when a lifecycle clear fails', async () => {
  await seed();
  fixture.adapter.clearRecords.mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(clearAllCockpitCaches({ reason: 'logout' })).rejects.toThrow('storage unavailable');
  const { result } = mount(async () => [{}]);
  await waitFor(() => expect(result.current.result.isSuccess).toBe(true));
  expect(fixture.adapter.getRecord).not.toHaveBeenCalled();
  expect(fixture.adapter.putRecord).toHaveBeenCalledOnce();
});

it('clears disk metadata on transport denial even if that observer unmounts immediately', async () => {
  await seed();
  const open = mount(() => new Promise(() => {}));
  await waitFor(() => expect(open.result.current.result.catalogMetadata).toEqual(metadata));
  act(() => {
    invalidateServerClockReads(true);
    open.unmount();
  });
  await waitFor(() => expect(fixture.records.size).toBe(0));
  const next = mount(() => new Promise(() => {}));
  await waitFor(() => expect(fixture.adapter.getRecord).toHaveBeenCalledTimes(2));
  expect(next.result.current.result.catalogMetadata).toBeNull();
});

it('hides previews immediately on loss of network confirmation and never persists that response', async () => {
  await seed();
  const { promise, resolve } = Promise.withResolvers();
  const { result } = mount(() => promise);
  await waitFor(() => expect(result.current.result.catalogMetadata).toEqual(metadata));
  act(() => fixture.binding.update({ confirmed: false, decision: null }));
  expect(result.current.result.catalogMetadata).toBeNull();
  await act(async () => resolve([{}]));
  await waitFor(() => expect(result.current.result.isSuccess).toBe(true));
  expect(fixture.adapter.putRecord).toHaveBeenCalledOnce();
});

it('does not cross network policy or page boundaries', async () => {
  await seed();
  const first = mount(() => new Promise(() => {}), {
    ...config, variant: 100, project: data => ({ pageSize: 100, rows: data.length }),
  });
  await waitFor(() => expect(fixture.adapter.getRecord).toHaveBeenCalledOnce());
  expect(first.result.current.result.catalogMetadata).toBeNull();
  first.unmount();
  fixture.binding.update({
    confirmed: true, decision: { ...fixture.network.decision, policy_version: 2 },
  });
  const next = mount(() => new Promise(() => {}));
  await waitFor(() => expect(fixture.adapter.getRecord).toHaveBeenCalledTimes(2));
  expect(next.result.current.result.catalogMetadata).toBeNull();
});

it.each(['offline storage', 'sensitive', 'expired session', 'no crypto'])('leaves live data available without persistence for %s', async reason => {
  if (reason === 'offline storage') {
    fixture.adapter.getRecord.mockRejectedValueOnce(new Error('unavailable'));
    fixture.adapter.putRecord.mockRejectedValueOnce(new Error('unavailable'));
  }
  if (reason === 'expired session') fixture.auth.sessionReady = false;
  if (reason === 'no crypto') vi.stubGlobal('crypto', {});
  const { result } = mount(async () => [{}], { ...config, eligible: reason !== 'sensitive' });
  await waitFor(() => expect(result.current.result.isSuccess).toBe(true));
  expect(result.current.result.catalogMetadata).toBeNull();
  expect(fixture.records.size).toBe(0);
  if (reason !== 'offline storage') {
    expect(fixture.adapter.putRecord).not.toHaveBeenCalled();
    expect(fixture.adapter.getRecord).not.toHaveBeenCalled();
  }
});
