import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useOnlineStatusWithReconnect } from '@/hooks/useOnlineStatus';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../api/v2/client';
import { bindNetworkAccessGuard } from '../api/v2/networkAccessGuard';
import { isHospitalEdge } from '../hospital-edge';
import { queryClient } from '../react-query';

const { runtime, previous } = vi.hoisted(() => {
  const previous = window.__HMS_RUNTIME_CONFIG__;
  const runtime = Object.freeze({
    hospitalEdge: 'true', apiMode: 'rust-v2', apiBaseUrl: '/api', v2ApiBaseUrl: '/api/v2', wsUrl: '',
  });
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  return { runtime, previous };
});

const alive = () => Response.json({ data: { service: 'hms-api', status: 'alive' } });
let online;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn());
  online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  queryClient.mount();
});

afterEach(() => {
  cleanup();
  queryClient.unmount();
  queryClient.clear();
  onlineManager.setOnline(true);
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
afterAll(() => { window.__HMS_RUNTIME_CONFIG__ = previous; });

function dropWan() {
  online.mockReturnValue(false);
  window.dispatchEvent(new Event('offline'));
}

function mutate(mutationFn) {
  return queryClient.getMutationCache().build(queryClient, { mutationFn }).execute();
}

it('requires the explicit Edge flag and the fixed same-origin V2 deployment', () => {
  expect(isHospitalEdge()).toBe(true);
  for (const overrides of [
    { hospitalEdge: undefined }, { hospitalEdge: 'false' }, { hospitalEdge: '$HMS_HOSPITAL_EDGE' },
    { apiMode: 'django' }, { apiBaseUrl: '//external.invalid/api' },
    { v2ApiBaseUrl: 'https://external.invalid/api/v2' }, { wsUrl: 'wss://external.invalid' },
  ]) {
    window.__HMS_RUNTIME_CONFIG__ = { ...runtime, ...overrides };
    expect(isHospitalEdge()).toBe(false);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('shares an anonymous LAN check across polling and connection hooks and recovers without a WAN event', async () => {
  queryClient.unmount();
  online.mockReturnValue(false);
  fetch.mockResolvedValueOnce(alive()).mockRejectedValueOnce(new TypeError()).mockResolvedValueOnce(alive());
  queryClient.mount();
  const status = renderHook(useOnlineStatusWithReconnect);
  const poll = renderHook(() => useFallbackPollInterval(10_000));
  expect(status.result.current.isOnline).toBe(false);
  expect(poll.result.current).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/v2/health/alive', {
    mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal),
  });
  expect(status.result.current.isOnline).toBe(true);
  expect(poll.result.current).toBe(10_000);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(status.result.current.isOnline).toBe(false);
  expect(poll.result.current).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(status.result.current.showReconnected).toBe(true);
  expect(navigator.onLine).toBe(false);
  expect(poll.result.current).toBe(10_000);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('executes reads and a single user mutation immediately, even before the link recovers', async () => {
  fetch.mockRejectedValueOnce(new TypeError()).mockResolvedValueOnce(alive());
  dropWan();
  await vi.advanceTimersByTimeAsync(0);
  expect(onlineManager.isOnline()).toBe(false);
  const read = vi.fn(async () => true);
  const write = vi.fn().mockRejectedValue(new TypeError());
  await expect(queryClient.fetchQuery({ queryKey: ['synthetic'], queryFn: read })).resolves.toBe(true);
  await expect(mutate(async () => 'acknowledged')).resolves.toBe('acknowledged');
  await expect(mutate(write)).rejects.toBeInstanceOf(TypeError);
  expect(queryClient.isMutating()).toBe(0);
  expect(write).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(5000);
  expect(onlineManager.isOnline()).toBe(true);
  await queryClient.resumePausedMutations();
  expect(write).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledOnce();
});

it('does not admit a write without a current session and network decision even on a healthy LAN', async () => {
  fetch.mockResolvedValueOnce(alive());
  dropWan();
  await vi.advanceTimersByTimeAsync(0);
  expect(onlineManager.isOnline()).toBe(true);
  const write = () => v2Request({ method: 'POST', path: '/api/v2/appointments' });
  configureV2ApiClient({ canUseSession: () => false });
  await expect(mutate(write)).rejects.toMatchObject({
    status: 403, data: { error: { code: 'session_confirmation_pending' } },
  });
  configureV2ApiClient({ canUseSession: () => true });
  const binding = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'opaque' });
  try {
    await expect(mutate(write)).rejects.toMatchObject({
      status: 403, data: { error: { code: 'network_access_unconfirmed' } },
    });
    binding.update({ confirmed: true, decision: { access_allowed: false } });
    await expect(mutate(write)).rejects.toMatchObject({
      status: 403, data: { error: { code: 'network_access_denied' } },
    });
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    binding.release();
  }
});

it('does not mistake a portal, malformed result or error status for a local HMS response', async () => {
  fetch.mockResolvedValueOnce(new Response('<html>'))
    .mockResolvedValueOnce(Response.json({ data: { service: 'another', status: 'alive' } }))
    .mockResolvedValueOnce(Response.json({ data: { service: 'hms-api', status: 'alive' } }, { status: 503 }));
  dropWan();
  for (const amount of [0, 5000, 5000]) {
    await vi.advanceTimersByTimeAsync(amount);
    expect(onlineManager.isOnline()).toBe(false);
  }
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('keeps active reviews mounted when only the WAN drops', async () => {
  fetch.mockResolvedValueOnce(alive());
  const transitions = vi.fn();
  const stop = onlineManager.subscribe(transitions);
  try {
    dropWan();
    await vi.advanceTimersByTimeAsync(0);
    expect(onlineManager.isOnline()).toBe(true);
    expect(transitions).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it('defers an offline event in a hidden tab until visible and removes listeners on unmount', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fetch.mockResolvedValueOnce(alive());
  dropWan();
  expect(fetch).not.toHaveBeenCalled();
  expect(onlineManager.isOnline()).toBe(false);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  expect(onlineManager.isOnline()).toBe(true);
  queryClient.unmount();
  try {
    dropWan();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    online.mockReturnValue(true);
    queryClient.mount();
  }
});

it('aborts stalled checks, pauses in hidden tabs and ignores superseded responses', async () => {
  let expired;
  let finish;
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  fetch.mockImplementationOnce(() => new Promise(resolve => { expired = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new TypeError());
  dropWan();
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expired(alive());
  await vi.advanceTimersByTimeAsync(0);
  expect(onlineManager.isOnline()).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  finish(alive());
  await vi.advanceTimersByTimeAsync(60_000);
  expect(onlineManager.isOnline()).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  online.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(onlineManager.isOnline()).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(3);
});
