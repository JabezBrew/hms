import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { acknowledgeWriteResponse, activateWriteUncertainty, getWriteUncertaintySnapshot, laboratoryPanelMembershipCommandRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { MembershipWriteUnconfirmed, membershipApi } from '../api';
import { membershipCommand, membershipInputDigest } from '../model';
import { actorId, baseline, panel, panelId, proposal, requestId, revisionId, stamp } from './fixtures';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const authority = 'synthetic-panel-operation-authority';
const principal = { id: actorId, facility_id: panelId, active_profile: 'hospital', session_version: 1, permission_version: 1 };
let binding;
const response = value => new Response(JSON.stringify({ data: value, meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic-panel-bearer', getFacilityCode: () => 'HMS', canRefreshSession: () => false, canUseSession: () => true });
  const transport = getV2ClientScopeKey();
  binding = bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: 'synthetic-panel-owner' });
  binding.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal, { authority, transport });
  const initial = getWriteUncertaintySnapshot();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot()).not.toBe(initial));
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => { binding?.release(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

async function commandAndReceipt() {
  const body = membershipCommand(proposal, 'Synthetic reason', requestId);
  const command = { panelId, actorId, body, reviewed: proposal };
  const receipt = { client_request_id: requestId, reviewed_input: body, input_digest: await membershipInputDigest(panelId, body),
    revision: { id: revisionId, reviewed: proposal, resulting_panel: { ...panel, version: '9007199254740996', membership_generation: '5',
      is_facility_modified: true, catalog_changed_at: stamp }, changed: true, recorded_by_user_id: actorId, recorded_at: stamp } };
  return { command, receipt };
}

it('uses actual generated readonly preview and correction operations and validates a successful original before confirmation', async () => {
  const { command, receipt } = await commandAndReceipt();
  fetch.mockResolvedValueOnce(response(baseline)).mockResolvedValueOnce(response(receipt));
  await expect(membershipApi.preview(panelId, { mode: 'current' })).resolves.toMatchObject({ value: baseline });
  const observed = vi.fn();
  await expect(membershipApi.write(command, { current: () => true, onDispatch: observed })).resolves.toMatchObject({ value: receipt });
  expect(observed).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls.map(([url, options]) => [new URL(url).pathname, options.method, JSON.parse(options.body)])).toEqual([
    [`/api/v2/laboratory/panels/${panelId}/membership-previews`, 'POST', { mode: 'current' }],
    [`/api/v2/laboratory/panels/${panelId}/membership`, 'POST', command.body],
  ]);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});

it('retains a lost generated write and records review only through the exact receipt of the original actor and input', async () => {
  const { command, receipt } = await commandAndReceipt();
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost response'));
  const uncertain = await membershipApi.write(command, { current: () => true, onDispatch: vi.fn() }).catch(error => error);
  expect(uncertain).toBeInstanceOf(MembershipWriteUnconfirmed);
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
  await expect(laboratoryPanelMembershipCommandRecoveryCandidate()).resolves.toBe(requestId);

  fetch.mockResolvedValueOnce(response(baseline));
  await membershipApi.preview(panelId, { mode: 'current' });
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
  fetch.mockResolvedValueOnce(response({ ...receipt, input_digest: 'a'.repeat(64) }));
  await expect(membershipApi.original(requestId, actorId, { command })).rejects.toThrow();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
  fetch.mockResolvedValueOnce(response(receipt));
  await expect(membershipApi.original(requestId, actorId, { command })).resolves.toMatchObject({ value: receipt });
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: true }]);
  expect(new URL(fetch.mock.calls.at(-1)[0]).pathname).toBe(`/api/v2/laboratory/panel-membership-commands/${requestId}`);
  acknowledgeWriteResponse(uncertain);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});
