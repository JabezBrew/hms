import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey, v2Request } from '@/lib/api/v2/session';
import { bindNetworkAccessGuard, isNetworkWorkflowWrite } from '@/lib/api/v2/networkAccessGuard';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { classifyWriteScope } from '@/lib/api/v2/writeScopeRouter';
import { actorId, panelId, requestId } from './fixtures';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const prefix = '/api/v2/laboratory/panels';
const read = { method: 'POST', path: `${prefix}/{panel_id}/membership-previews`, pathParams: { panel_id: panelId }, body: { mode: 'current' } };
const denied = () => new Response(JSON.stringify({ error: { code: 'permission_denied' } }), { status: 403, headers: { 'content-type': 'application/json' } });
let token;
const configure = () => configureV2ApiClient({ getAccessToken: () => token, getFacilityCode: () => 'HMS', canRefreshSession: () => false });
function bind() {
  const binding = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic-panel-authority',
    principal: { id: actorId, facility_id: panelId, active_profile: 'hospital', session_version: 1, permission_version: 1 }, readOwnerValue: 'synthetic-panel-reader' });
  binding.update({ confirmed: true, decision: { access_allowed: true, read_only: true, classification: 'offsite', policy_version: 1 } });
}
beforeEach(() => {
  __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  token = 'synthetic-panel-read-A'; configure(); bind();
  vi.stubGlobal('fetch', vi.fn(async () => denied()));
});
afterEach(() => { __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

it('admits only the exact read-only panel preview POST and proves its current denial without recording a write', async () => {
  const actual = await v2Request(read).catch(error => error);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(new URL(fetch.mock.calls[0][0]).pathname).toBe(`${prefix}/${panelId}/membership-previews`);
  expect(isCurrentReadDenial(actual)).toBe(true);
  expect(isCurrentReadDenial({ ...actual })).toBe(false);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
  expect(isNetworkWorkflowWrite('POST', `${prefix}/{panel_id}/membership`)).toBe(true);
  expect(isNetworkWorkflowWrite('POST', `${prefix}/invalid/membership-previews`)).toBe(true);
  expect(isNetworkWorkflowWrite('POST', `${prefix}/${panelId}/membership-previews/extra`)).toBe(true);
});

it('refuses a delayed preview denial after an A to B to A owner transition', async () => {
  let reply;
  fetch.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
  const result = v2Request(read).catch(error => error);
  token = 'synthetic-panel-read-B'; configure(); bind();
  token = 'synthetic-panel-read-A'; configure(); bind();
  reply(denied());
  expect(isCurrentReadDenial(await result)).toBe(false);
});

it('keeps previews, history and availability distinct from the original panel command', async () => {
  const classify = (method, resolvedPath) => classifyWriteScope({ method, resolvedPath });
  const member = await classify('POST', `${prefix}/${panelId}/membership`);
  const availability = await classify('POST', `${prefix}/${panelId}/availability`);
  expect(member.family).not.toBe(availability.family);
  expect(await classify('POST', `${prefix}/${panelId}/membership-previews`)).toEqual({ excludeRead: true });
  expect(await classify('GET', `${prefix}/${panelId}/membership-history`)).toEqual({ excludeRead: true });
  const receipt = await classify('GET', `/api/v2/laboratory/panel-membership-commands/${requestId}`);
  expect(receipt).toMatchObject({ family: member.family, receiptRequestId: requestId });
});
