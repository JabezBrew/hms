import * as transport from '@/lib/api/v2/client';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { assertWriteRecoveryReadCurrent, copyWriteResponseMetadata, getWriteUncertaintySnapshot, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { same, validId, exact } from '../model';
import { definition, definitionUnavailable, exactJson, historyPage, receipt, revision, validateCommand, verifiedReceipt } from './model';
import { definitionOperations, definitionWire, DefinitionContractUnavailable } from './wire';
const responses = new WeakMap();
const unknowns = new WeakSet();
const refusals = new WeakMap();
const unsent = new WeakSet();
export const isDefinitionLocallyUnsent = error => Boolean(error && unsent.has(error));
export function definitionWriteBlocked() {
  const value = getWriteUncertaintySnapshot(); return value.unavailable || value.entries.length > 0;
}
const refusalOwner = user => {
  const value = user?.accessContext || user;
  return exactJson([user?.id, ...['facility_id', 'active_profile', 'session_version', 'permission_version'].map(key => value?.[key])]);
};
const aborted = signal => { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); };
const actor = id => { if (!validId(id) || currentNetworkPrincipal()?.id !== id) throw definitionUnavailable(); };
const envelope = response => { if (!exact(response, ['data', 'meta']) || !response.meta || typeof response.meta !== 'object' || Array.isArray(response.meta)) throw definitionUnavailable(); };
const client = async (validate, observeDispatch = null) => {
  if (typeof transport.v2ApiWithResponseValidation !== 'function' || typeof transport.v2Request !== 'function') throw new DefinitionContractUnavailable();
  if (observeDispatch && typeof transport.v2RequestWithDispatchObserver !== 'function') throw new DefinitionContractUnavailable();
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client');
  if (typeof createGeneratedClient !== 'function') throw new DefinitionContractUnavailable();
  // The generated pickOptions forwards only known fields, so passing the
  // skip flag to an operation would silently drop it. Set the transport option
  // at the actual generated factory seam, with validation always enabled.
  return createGeneratedClient(request => {
    const configured = { ...request, validateResponse: validate, skipAuthRefresh: true };
    return observeDispatch ? transport.v2RequestWithDispatchObserver(configured, observeDispatch) : transport.v2Request(configured);
  });
};
export function currentDefinitionRead(value) {
  const response = value && responses.get(value);
  try { if (!response) return false; assertWriteRecoveryReadCurrent(response); return true; } catch { return false; }
}
function admitted(response, value, signal) {
  aborted(signal); assertWriteRecoveryReadCurrent(response); responses.set(value, response); return { value, response };
}
export class DefinitionReviewChanged extends Error {
  constructor() { super('The definition changed. Reload its current version and explicitly review the correction again.'); this.name = 'DefinitionReviewChanged'; }
}
export const isDefinitionWriteUnconfirmed = error => unknowns.has(error);
// A definite response may invalidate its own clock. This identity can settle
// only its exact already-owned refusal; it confers no read/write authority.
export function currentDefinitionRefusal(error, command, user = currentNetworkPrincipal()) {
  const proof = error && refusals.get(error);
  return Boolean(proof && proof.digest === command.digest && proof.owner === refusalOwner(user));
}
function uncertain(cause, response) {
  const error = copyWriteResponseMetadata(new Error('This definition request may already be recorded. Keep this exact review and check its original result.', { cause }), response || cause);
  unknowns.add(error);
  try { markWriteResponseUncertain(response || cause); } catch { /* Existing storage-fault barrier and retained RAM intent stay closed. */ }
  return error;
}
export async function dispatchReviewedCatalogCommand(command, { signal, current, onDispatch }, validate, send) {
  let dispatched = false;
  const validated = await client(validate,
    () => { dispatched = true; onDispatch(); });
  aborted(signal); actor(command.actorId); if (!current() || definitionWriteBlocked()) throw definitionUnavailable();
  const owner = refusalOwner(currentNetworkPrincipal());
  let response;
  try {
    // Exact generated command only. Authentication refresh must not rePOST.
    response = await send(validated);
    return { value: response.data, response };
  } catch (error) {
    // This negative proof comes only from our private observer at the actual
    // transport boundary, never from a status/code or a server-shaped field.
    if (!dispatched) { unsent.add(error); refusals.set(error, { owner, digest: command.digest }); throw error; }
    const code = String(error?.data?.error?.code || '');
    if (!response && error?.status >= 400 && error.status < 500 && !/unconfirmed|uncertain/.test(code) && !/^write_review(?:_|$)/.test(code)) {
      refusals.set(error, { owner, digest: command.digest }); throw error;
    }
    // Aborts, lost replies and malformed real200s remain unknown after call.
    throw uncertain(error, response);
  }
}
export { actor as requireCatalogActor, aborted as requireLiveCatalogSignal, client as catalogClient, envelope as assertCatalogEnvelope, admitted as admitCatalogRead };
export const definitionApi = {
  async current(id, { signal } = {}) {
    aborted(signal); if (!validId(id)) throw definitionUnavailable(); await definitionOperations(); aborted(signal);
    const response = await (await client(value => { envelope(value); definition(value.data, id); })).getLaboratoryTestDefinition({ id }, { signal });
    return admitted(response, response.data, signal);
  },
  async history(id, { cursor, limit = 25, signal } = {}) {
    aborted(signal); if (!validId(id) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (cursor !== undefined && (typeof cursor !== 'string' || !cursor))) throw definitionUnavailable();
    await definitionOperations(); aborted(signal);
    const response = await (await client(historyPage)).listLaboratoryTestDefinitionHistory({ id }, { query: { limit, ...(cursor ? { cursor } : {}) }, signal });
    return admitted(response, response, signal);
  },
  async revision(id, revisionId, { signal } = {}) {
    aborted(signal); if (!validId(id) || !validId(revisionId)) throw definitionUnavailable(); await definitionOperations(); aborted(signal);
    const response = await (await client(value => { envelope(value); revision(value.data, { id, revisionId }); })).getLaboratoryTestDefinitionRevision({ id, revision_id: revisionId }, { signal });
    return admitted(response, response.data, signal);
  },
  async write(candidate, { signal, current = () => false, onDispatch = () => {} } = {}) {
    const command = await validateCommand(candidate), wire = await definitionWire(command.input); aborted(signal); actor(command.actorId);
    if (!current() || definitionWriteBlocked()) throw definitionUnavailable();
    if (command.input.action === 'correct') {
      const observed = await this.current(command.input.subject_id, { signal });
      assertWriteRecoveryReadCurrent(observed.response);
      if (!same(observed.value, command.before)) throw new DefinitionReviewChanged();
    }
    aborted(signal); actor(command.actorId); if (!current() || definitionWriteBlocked()) throw definitionUnavailable();
    return dispatchReviewedCatalogCommand(command, { signal, current, onDispatch },
      value => { envelope(value); receipt(value.data, { requestId: command.input.input.client_request_id, actorId: command.actorId, command }); },
      client => command.input.action === 'create'
        ? client[wire.operation](wire.body, { signal })
        : client[wire.operation](wire.pathParams, wire.body, { signal }));
  },
  async original(requestId, actorId, { signal, command = null } = {}) {
    aborted(signal); if (!validId(requestId)) throw definitionUnavailable(); actor(actorId); await definitionOperations(); aborted(signal);
    const expected = { requestId, actorId, command };
    const response = await (await client(value => { envelope(value); receipt(value.data, expected); })).getOwnLaboratoryTestDefinitionCommand({ client_request_id: requestId }, { signal });
    const value = await verifiedReceipt(response.data, expected);
    return admitted(response, value, signal);
  },
};
