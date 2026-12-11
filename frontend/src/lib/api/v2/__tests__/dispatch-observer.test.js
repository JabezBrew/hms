// UNRUN transport controls. No035 operation/descriptor is supplied here.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, v2Request, v2RequestWithDispatchObserver } from '../client';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const request = () => ({ method: 'GET', path: '/api/v2/laboratory/test-administration' });
const reply = () => new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } });
beforeEach(() => {
  __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  configureV2ApiClient({ canRefreshSession: () => false }); vi.stubGlobal('fetch', vi.fn(async () => reply()));
});
afterEach(() => { __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
it('observes only the actual invocation after local session admission succeeds', async () => {
  const events = []; fetch.mockImplementationOnce(async () => { events.push('fetch'); return reply(); });
  await v2RequestWithDispatchObserver(request(), () => events.push('dispatch'));
  expect(events).toEqual(['dispatch', 'fetch']);
});
it('never observes a locally refused request before fetch', async () => {
  configureV2ApiClient({ canUseSession: () => false }); const observer = vi.fn();
  await expect(v2RequestWithDispatchObserver(request(), observer)).rejects.toMatchObject({ status: 403 });
  expect(observer).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
});
it('keeps ordinary request behavior and ignores observer failure without changing I/O', async () => {
  const ordinary = await v2Request(request()), observed = await v2RequestWithDispatchObserver(request(), () => { throw new Error('Synthetic observer failure'); });
  expect(observed).toEqual(ordinary); expect(fetch.mock.calls[1]).toEqual(fetch.mock.calls[0]);
});
it('requires the explicit opt-in function and rejects an invalid observer without fetch', async () => {
  await expect(v2RequestWithDispatchObserver(request(), null)).rejects.toThrow(TypeError); expect(fetch).not.toHaveBeenCalled();
  const lookalike = vi.fn(); await v2Request({ ...request(), observeDispatch: lookalike }); expect(lookalike).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledTimes(1);
});
