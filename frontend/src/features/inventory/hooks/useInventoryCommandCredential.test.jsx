import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockObservation, clockToken, databaseNow } from '@/features/auth/__tests__/clock-fixtures';
import { json } from '@/features/auth/__tests__/fixtures';
import { __resetV2ApiClientForTests, configureV2ApiClient } from '@/lib/api/v2/client';
import { queryClient } from '@/lib/react-query';
import { invalidateServerClockReads } from '@/shared/lib/serverClock';
import { useInventoryCommandCredential } from './useInventoryCommandCredential';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const access = { canRecover: true, requestScope: 'test-scope' };
let client;
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  __resetV2ApiClientForTests();
  client = new QueryClient({ defaultOptions: queryClient.getDefaultOptions() });
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (!url.endsWith('/auth/assurance') || options.method !== 'GET') throw new Error('Unexpected request');
    return json({
      auth_clock: clockObservation(), assurance: token.user.auth_security.session_assurance,
      password_verified_at: new Date(databaseNow - 840000).toISOString(),
      password_fresh_until: new Date(databaseNow + 60000).toISOString(),
    });
  }));
});
afterEach(() => {
  cleanup();
  client.clear();
  __resetV2ApiClientForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

function mount() {
  return renderHook(needed => useInventoryCommandCredential(access, needed), {
    initialProps: true,
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

it('checks the actual deadline before an action even if the page was suspended through expiry', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
  const { result } = mount();
  await waitFor(() => expect(result.current.ready).toBe(true));
  const canProceed = result.current.current;
  expect(canProceed()).toBe(true);
  clock.mockReturnValue(60100);
  expect(canProceed()).toBe(false);
  expect(fetch).toHaveBeenCalledOnce();
});

it('requires a new server check for recovery if a disabled review observer still retains a stale proof', async () => {
  const review = mount();
  await waitFor(() => expect(review.result.current.ready).toBe(true));
  const canProceed = review.result.current.current;
  review.rerender(false);
  invalidateServerClockReads(true);
  expect(canProceed()).toBe(false);
  const recovery = mount();
  expect(recovery.result.current.current()).toBe(false);
  await waitFor(() => expect(recovery.result.current.ready).toBe(true));
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rechecks a retained review observer when network access resumes after denial', async () => {
  const review = mount();
  await waitFor(() => expect(review.result.current.ready).toBe(true));
  review.rerender(false);
  invalidateServerClockReads(true);
  review.rerender(true);
  expect(review.result.current.current()).toBe(false);
  await waitFor(() => expect(review.result.current.ready).toBe(true));
  expect(fetch).toHaveBeenCalledTimes(2);
});
