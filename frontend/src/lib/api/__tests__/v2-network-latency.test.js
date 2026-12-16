import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recordNetworkLatency } from '@/shared/lib/networkProfile';
import { __resetV2ApiClientForTests, v2Request } from '../v2/client';

vi.mock('@/shared/lib/networkProfile', () => ({ recordNetworkLatency: vi.fn() }));
const path = '/api/v2/health/ready';
const runtime = window.__HMS_RUNTIME_CONFIG__;
let tick;

beforeEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: '/api/v2' };
  tick = 1_000;
  vi.spyOn(performance, 'now').mockImplementation(() => tick);
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it('observes only elapsed time to response headers, excluding body and validation work', async () => {
  const response = Response.json({ data: { status: 'ready' } });
  fetch.mockImplementationOnce(async () => {
    tick += 450;
    return response;
  });
  const result = await v2Request({
    path,
    validateResponse: () => {
      tick += 2_500;
      expect(recordNetworkLatency).toHaveBeenCalledExactlyOnceWith(450);
    },
  });
  expect(result.data.status).toBe('ready');
  expect(recordNetworkLatency).toHaveBeenCalledExactlyOnceWith(450);
});

it('does not record failed or aborted transfers and preserves AbortError', async () => {
  const controller = new AbortController();
  fetch.mockImplementationOnce(async () => {
    tick += 900;
    controller.abort();
    return Response.json({ data: {} });
  }).mockRejectedValueOnce(new TypeError('synthetic connection loss'));
  await expect(v2Request({ path, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  await expect(v2Request({ path })).rejects.toMatchObject({ status: 0 });
  expect(recordNetworkLatency).not.toHaveBeenCalled();
});

it('keeps successful reads and authorization denials intact if timing fails', async () => {
  recordNetworkLatency.mockImplementation(() => { throw new Error('synthetic observer failure'); });
  fetch.mockResolvedValueOnce(Response.json({ data: { status: 'ready' } }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'permission_denied' } }, { status: 403 }));
  await expect(v2Request({ path })).resolves.toEqual({ data: { status: 'ready' } });
  await expect(v2Request({ path })).rejects.toMatchObject({ status: 403 });
  expect(fetch).toHaveBeenCalledTimes(2);
});
