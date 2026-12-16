// These HTTP-boundary tests exercise the generated operations and shared transport.
import { webcrypto } from 'node:crypto';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '@/lib/api/v2/client';
import { createGeneratedClient } from '@/lib/api/v2/generated/client';
import { bindNetworkAccessGuard, networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { activateWriteUncertainty, acknowledgeWriteResponse, acknowledgeWriteReview, assertWriteRecoveryReadCurrent, getWriteUncertaintySnapshot, laboratoryDefinitionCommandRecoveryCandidate, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY } from '@/lib/api/v2/writeUncertainty';
import { writeChallenge } from '@/tests/writeChallenge';
import { networkApi } from '@/features/settings/network/api';
import { clockToken, clockNetwork } from '@/features/auth/__tests__/clock-fixtures';
import { jwtFor } from '@/features/auth/__tests__/fixtures';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { providerUser } from '@/features/auth/providerUser';
import { laboratoryCatalogApi } from '../../api';
import { prepareCommand as prepareAvailability } from '../../model';
import { result as availabilityResult, subject as availabilitySubject, input as availabilityInput } from '../../__tests__/fixtures';
import { currentDefinitionRead, currentDefinitionRefusal, definitionApi, isDefinitionLocallyUnsent, isDefinitionWriteUnconfirmed } from '../api';
import { definitionOperations, definitionWire, OPERATIONS } from '../wire';
import { prepareCommand } from '../model';
import { useDefinitionCommand } from '../useDefinitionCommand';
import { actorId, createInput, correctionInput, current, original, requestId, subjectId } from './fixtures';

const runtime = window.__HMS_RUNTIME_CONFIG__, facilityId = '66000000-0000-4000-8000-000000000006';
const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital', session_version: 1, permission_version: 1 };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const reply = value => json({ data: value, meta: {} });
const create = () => prepareCommand({ action: 'create', input: createInput() }, actorId);
let binding, authority, sessionToken, decision;
function coherentToken() {
  const value = clockToken({ ordinary: true });
  const claims = JSON.parse(atob(value.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  Object.assign(value.user, principal, { facility_code: 'QA29' });
  value.access_token = jwtFor(value, Object.fromEntries(['iat', 'exp', 'auth_time', 'session_id'].map(key => [key, claims[key]])));
  return value;
}
const potentialRefresh = () => ({ ...structuredClone(sessionToken), ordinary_confirmation: null });
// Real adapters construct the provider shape; the hook's lease is modeled at
// the current network-clock seam. These HTTP fixtures do not prove live auth.
function hookAccess() {
  const user = providerUser(adaptV2AuthTokenResponse({ data: sessionToken }), 'QA29');
  expect(user.accessContext).not.toHaveProperty('id');
  return { user, scope: 'synthetic-definition-owner', canWrite: true, canRecover: true, readReady: true,
    currentWriteAllowed: () => networkClockCurrent(decision), observation: { capture: () => ({ isCurrent: () => networkClockCurrent(decision) }) } };
}
async function heldAvailability() {
  const before = availabilitySubject(), input = availabilityInput(before), command = await prepareAvailability(input, actorId, before);
  const saved = (await availabilityResult(input, before)).receipt; saved.recorded_by_user_id = actorId; saved.subject.definition.catalog_changed_by_user_id = actorId;
  let reject;
  fetch.mockImplementationOnce(() => new Promise((_done, fail) => { reject = fail; }));
  const pending = laboratoryCatalogApi.write(command).catch(error => error);
  await vi.waitFor(() => expect(reject).toBeTypeOf('function'));
  return { command, saved, pending, lose: () => reject(new TypeError('Synthetic availability reply lost')) };
}
async function recoverAvailability(held, failure) {
  fetch.mockResolvedValueOnce(reply(held.saved)); await laboratoryCatalogApi.original(held.command.input.client_request_id, actorId, { command: held.command });
  acknowledgeWriteResponse(failure); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
}
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  sessionToken = coherentToken(); authority = 'synthetic-current-definition-authority';
  configureV2ApiClient({ getAccessToken: () => sessionToken.access_token, getFacilityCode: () => 'QA29', canRefreshSession: () => true });
  const transport = getV2ClientScopeKey(); binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: JSON.stringify(principal) }); activateWriteUncertainty(principal, { authority, transport });
  vi.stubGlobal('fetch', vi.fn(async () => reply(clockNetwork()))); decision = await networkApi.current(); binding.update({ confirmed: true, decision }); fetch.mockReset();
});
afterEach(() => { cleanup(); __resetV2ApiClientForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

it('requires all six actual compiled operations before any data dispatch', async () => {
  const descriptors = await definitionOperations(); expect(Object.keys(OPERATIONS)).toHaveLength(6);
  for (const [name, [method, hasBody, pathParamNames]] of Object.entries(OPERATIONS)) expect(descriptors[name]).toMatchObject({ operationId: name, method, hasBody, pathParamNames });
  expect(fetch).not.toHaveBeenCalled();
});
it('sends exact explicit inactive creation through the generated operation and signal', async () => {
  const command = await create(), saved = original(command), signal = new AbortController().signal, wire = await definitionWire(command.input);
  fetch.mockResolvedValueOnce(reply(saved)); const result = await definitionApi.write(command, { signal, current: () => true });
  expect(result.value).toEqual(saved); expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = fetch.mock.calls[0]; expect(new URL(url).pathname).toBe(wire.path); expect(options.method).toBe('POST'); expect(options.signal).toBe(signal);
  expect(JSON.parse(options.body)).toEqual(createInput()); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
it('rereads exact current definition and sends only the intentional partial clear', async () => {
  const before = current({ version: '9007199254740993' });
  const command = await prepareCommand({ action: 'correct', subjectId, before, input: correctionInput({ expected_version: before.version, changes: { category: null } }) }, actorId);
  fetch.mockResolvedValueOnce(reply(before)).mockResolvedValueOnce(reply(original(command)));
  await definitionApi.write(command, { current: () => true });
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'POST']);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ client_request_id: requestId, expected_version: '9007199254740993', changes: { category: null }, reason: command.input.input.reason });
});
it('refuses a stale exact review before POST rather than replacing its UUID or input', async () => {
  const before = current(), command = await prepareCommand({ action: 'correct', subjectId, before, input: correctionInput() }, actorId);
  fetch.mockResolvedValueOnce(reply(current({ version: '8' })));
  await expect(definitionApi.write(command, { current: () => true })).rejects.toMatchObject({ name: 'DefinitionReviewChanged' });
  expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][1].method).toBe('GET'); expect(command.input.input.client_request_id).toBe(requestId);
});
it('does not refresh authentication or rePOST after401 even when valid refresh is available', async () => {
  const command = await create(), wire = await definitionWire(command.input);
  fetch.mockImplementation(async (url, request) => new URL(url).pathname === '/api/v2/auth/refresh' ? reply(potentialRefresh()) : writeChallenge(url, request));
  const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(failure.status).toBe(401); expect(currentDefinitionRefusal(failure, command)).toBe(true); expect(isDefinitionWriteUnconfirmed(failure)).toBe(false);
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([wire.path]); expect(fetch.mock.calls[0][1].method).toBe('POST');
});
it('reaches ordinary refresh and a second generated POST when the skip protection is absent', async () => {
  const command = await create(), wire = await definitionWire(command.input), signal = new AbortController().signal;
  fetch.mockImplementationOnce((url, request) => writeChallenge(url, request)).mockResolvedValueOnce(reply(potentialRefresh())).mockResolvedValueOnce(reply(original(command)));
  const ordinary = createGeneratedClient(request => v2Request(request));
  await ordinary[wire.operation](wire.body, { signal });
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([wire.path, '/api/v2/auth/refresh', wire.path]);
  expect(fetch.mock.calls[2][1].body).toBe(fetch.mock.calls[0][1].body); expect(fetch.mock.calls[2][1].signal).toBe(signal);
});
it('keeps its genuine typed403 definite even when the response retires its own clock', async () => {
  const command = await create(); fetch.mockResolvedValueOnce(json({ error: { code: 'reauth_required' } }, 403));
  const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  const user = hookAccess().user;
  expect(currentDefinitionRefusal(failure, command, user)).toBe(true); expect(currentDefinitionRefusal(failure, command, { ...user, id: subjectId })).toBe(false);
  for (const changes of [{ facility_id: subjectId }, { active_profile: 'clinic' }, { session_version: 2 }, { permission_version: 2 }]) expect(currentDefinitionRefusal(failure, command, { ...user, accessContext: { ...user.accessContext, ...changes } })).toBe(false);
  expect(isDefinitionWriteUnconfirmed(failure)).toBe(false); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0); expect(networkClockCurrent(decision)).toBe(false);
});
it.each([[403, 'reauth_required'], [409, 'laboratory_test_code_conflict']])('settles actual provider-shaped API-to-hook refusal %s after its own response', async (status, code) => {
  const command = await create(), access = hookAccess(), hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  fetch.mockResolvedValueOnce(json({ error: { code } }, status)); await act(async () => { await hook.result.current.submit(command); });
  expect(hook.result.current.phase).toBe('idle'); expect(hook.result.current.unknown).toBe(false); expect(hook.result.current.command).toBeNull();
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0); expect(fetch).toHaveBeenCalledTimes(1);
  if (status === 403) expect(networkClockCurrent(decision)).toBe(false);
});
it('checks a live cross-workflow barrier on submit and waits for a new gesture after its real recovery', async () => {
  const command = await create(), held = await heldAvailability(); held.lose(); const otherFailure = await held.pending;
  const access = hookAccess(), hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  await act(async () => { await hook.result.current.submit(command); }); expect(hook.result.current.phase).toBe('idle');
  expect(hook.result.current.unknown).toBe(false); expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { await recoverAvailability(held, otherFailure); });
  expect(fetch.mock.calls.filter(([url, options]) => options.method === 'POST' && new URL(url).pathname === '/api/v2/laboratory/test-catalog')).toHaveLength(0);
  fetch.mockResolvedValueOnce(reply(original(command))); await act(async () => { await hook.result.current.submit(command); });
  expect(hook.result.current.phase).toBe('saved'); expect(fetch.mock.calls.filter(([url, options]) => options.method === 'POST' && new URL(url).pathname === '/api/v2/laboratory/test-catalog')).toHaveLength(1);
});
it('brands an actual admission-race refusal locally unsent rather than latching an impossible original UUID', async () => {
  const command = await create(), held = await heldAvailability(), access = hookAccess(), hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  const digest = crypto.subtle.digest.bind(crypto.subtle); let releaseAdmission, gated = false;
  vi.spyOn(crypto.subtle, 'digest').mockImplementation((algorithm, bytes) => {
    // The exact-command digest is JSON; the following salted shared scope hash
    // is inside beginWriteAttempt, after the feature's final live barrier check.
    if (!gated && !new TextDecoder().decode(bytes).startsWith('{')) {
      gated = true; return new Promise((resolve, reject) => { releaseAdmission = () => digest(algorithm, bytes).then(resolve, reject); });
    }
    return digest(algorithm, bytes);
  });
  let pending; act(() => { pending = hook.result.current.submit(command); });
  await vi.waitFor(() => expect(releaseAdmission).toBeTypeOf('function'));
  held.lose(); const otherFailure = await held.pending; await act(async () => { releaseAdmission(); await pending; });
  expect(hook.result.current.phase).toBe('idle'); expect(hook.result.current.unknown).toBe(false); expect(hook.result.current.command).toBeNull();
  expect(hook.result.current.error).toContain('not submitted'); expect(fetch).toHaveBeenCalledTimes(1); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  await act(async () => { await recoverAvailability(held, otherFailure); }); expect(hook.result.current.phase).toBe('idle');
  fetch.mockResolvedValueOnce(reply(original(command))); await act(async () => { await hook.result.current.submit(command); });
  expect(hook.result.current.phase).toBe('saved'); expect(fetch.mock.calls.filter(([url, options]) => options.method === 'POST' && new URL(url).pathname === '/api/v2/laboratory/test-catalog')).toHaveLength(1);
});
it('keeps a genuine pending-marker storage refusal locally unsent without clearing the storage barrier', async () => {
  const command = await create(), access = hookAccess(), hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new DOMException('Synthetic storage unavailable', 'QuotaExceededError'); });
  await act(async () => { await hook.result.current.submit(command); });
  expect(fetch).not.toHaveBeenCalled(); expect(hook.result.current.phase).toBe('idle'); expect(hook.result.current.unknown).toBe(false); expect(getWriteUncertaintySnapshot().unavailable).toBe(true);
});
it('does not accept a server-shaped local-refusal code as proof that no fetch occurred', async () => {
  const command = await create(); fetch.mockResolvedValueOnce(json({ error: { code: 'write_review_storage_unavailable' } }, 409));
  const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(isDefinitionLocallyUnsent(failure)).toBe(false); expect(currentDefinitionRefusal(failure, command)).toBe(false); expect(isDefinitionWriteUnconfirmed(failure)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
});
it('rejects malformed real200 before the shared transport acknowledges a command', async () => {
  const command = await create(), malformed = original(command); delete malformed.revision.after.version;
  fetch.mockResolvedValueOnce(reply(malformed)); const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(isDefinitionWriteUnconfirmed(failure)).toBe(true); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1); expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
});
it('retains the exact intent when local recovery storage fails after a real200', async () => {
  const command = await create(), saved = original(command);
  fetch.mockImplementationOnce(async () => { vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new DOMException('Synthetic storage unavailable', 'QuotaExceededError'); }); return reply(saved); });
  const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(isDefinitionWriteUnconfirmed(failure)).toBe(true); expect(isDefinitionLocallyUnsent(failure)).toBe(false); expect(currentDefinitionRefusal(failure, command)).toBe(false); expect(getWriteUncertaintySnapshot().unavailable).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
});
it('retains the actual hook intent and UUID when storage fails after the server reply', async () => {
  const command = await create(), access = hookAccess(), hook = renderHook(() => useDefinitionCommand(access, vi.fn()));
  fetch.mockImplementationOnce(async () => { vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new DOMException('Synthetic storage unavailable', 'QuotaExceededError'); }); return reply(original(command)); });
  await act(async () => { await hook.result.current.submit(command); });
  expect(hook.result.current.unknown).toBe(true); expect(hook.result.current.command).toBe(command); expect(hook.result.current.reset()).toBe(false);
  expect(getWriteUncertaintySnapshot().unavailable).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
});
it.each([
  ['create', 'created_at'], ['create', 'updated_at'], ['create', 'recorded_at'],
  ['correct', 'updated_at'], ['correct', 'catalog_changed_at'], ['correct', 'recorded_at'],
])('refuses malformed200 %s publication field %s before acknowledgment and on exact recovery', async (action, field) => {
  const before = current(), command = action === 'create' ? await create() : await prepareCommand({ action: 'correct', subjectId, before, input: correctionInput() }, actorId);
  const malformed = original(command), adverse = action === 'create' ? '2026-11-05T12:00:00.000002Z' : '2026-11-05T12:01:00.000002001Z';
  if (field === 'recorded_at') malformed.revision.recorded_at = adverse; else malformed.revision.after[field] = adverse;
  if (action === 'correct') fetch.mockResolvedValueOnce(reply(before));
  fetch.mockResolvedValueOnce(reply(malformed)); const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(isDefinitionWriteUnconfirmed(failure)).toBe(true); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1); expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(reply(malformed)); await expect(definitionApi.original(requestId, actorId, { command })).rejects.toThrow();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false); expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});
it.each([409, 500])('retains explicit unconfirmed%d as uncertain rather than a definite conflict', async status => {
  const command = await create(); fetch.mockResolvedValueOnce(json({ error: { code: 'laboratory_definition_write_unconfirmed' } }, status));
  const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(isDefinitionWriteUnconfirmed(failure)).toBe(true); expect(currentDefinitionRefusal(failure, command)).toBe(false); expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
});
it('keeps ordinary current/history/revision reads distinct from the exact original acknowledgment', async () => {
  const command = await create(), saved = original(command); fetch.mockRejectedValueOnce(new TypeError('Synthetic original reply lost'));
  const failure = await definitionApi.write(command, { current: () => true }).catch(error => error);
  expect(await laboratoryDefinitionCommandRecoveryCandidate()).toBe(requestId);
  fetch.mockResolvedValueOnce(reply(saved.revision.after)); const detail = await definitionApi.current(subjectId); expect(currentDefinitionRead(detail.value)).toBe(true); assertWriteRecoveryReadCurrent(detail.response);
  fetch.mockResolvedValueOnce(json({ data: [], meta: {}, page: { limit: 25, has_next: false, next_cursor: null } })); await definitionApi.history(subjectId);
  fetch.mockResolvedValueOnce(reply(saved.revision)); await definitionApi.revision(subjectId, saved.revision.id);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(reply(saved)); const recovered = await definitionApi.original(requestId, actorId, { command }); assertWriteRecoveryReadCurrent(recovered.response);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true); acknowledgeWriteResponse(failure); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
  expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});
it('keeps404 original lookup unresolved with no replacement POST', async () => {
  const command = await create(); fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply')); await definitionApi.write(command, { current: () => true }).catch(() => {});
  fetch.mockResolvedValueOnce(json({ error: { code: 'laboratory_catalog_not_found' } }, 404)); await expect(definitionApi.original(requestId, actorId, { command })).rejects.toMatchObject({ status: 404 });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false); expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});
it.each(['actor', 'digest', 'subject'])('refuses a corrupt original %s without marking its notice reviewed', async fault => {
  const command = await create(), saved = original(command); fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply')); await definitionApi.write(command, { current: () => true }).catch(() => {});
  if (fault === 'actor') saved.revision.recorded_by_user_id = subjectId;
  if (fault === 'digest') saved.input_digest = '0'.repeat(64);
  if (fault === 'subject') saved.revision.subject_id = actorId;
  fetch.mockResolvedValueOnce(reply(saved)); await expect(definitionApi.original(requestId, actorId)).rejects.toThrow(); expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
});
it('uses opaque reload discovery and a separate current acknowledgment without persisting input bodies', async () => {
  const command = await create(), saved = original(command); fetch.mockRejectedValueOnce(new TypeError('Synthetic lost reply')); await definitionApi.write(command, { current: () => true }).catch(() => {});
  const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY); for (const secret of [command.input.input.reason, command.input.input.name, 'expected_version']) expect(stored).not.toContain(secret);
  resetWriteUncertaintyForTests({ preserveStorage: true }); activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1)); expect(await laboratoryDefinitionCommandRecoveryCandidate()).toBe(requestId);
  const id = getWriteUncertaintySnapshot().entries[0].id; await expect(acknowledgeWriteReview(id, principal)).rejects.toThrow();
  fetch.mockResolvedValueOnce(reply(saved)); await definitionApi.original(requestId, actorId); expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  await acknowledgeWriteReview(id, principal); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
it('preserves AbortSignal and refuses foreign actors before any POST', async () => {
  const command = await create(), abort = new AbortController(); abort.abort();
  await expect(definitionApi.current(subjectId, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
  await expect(definitionApi.write({ ...command, actorId: subjectId }, { current: () => true })).rejects.toThrow(); expect(fetch).not.toHaveBeenCalled();
});
