import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './session';

const family = 'api/v2/wards/primary-team-allocations';
const commandRoute = 'POST /api/v2/wards/:id/primary-team-allocations';
const route = /^\/api\/v2\/wards\/([^/]+)\/primary-team-allocations(?:\/requests\/([^/]+))?$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const nil = '00000000-0000-0000-0000-000000000000';
const inputFields = new Set(['client_request_id', 'unit_id', 'expected_unit_version', 'expected_allocation_version', 'enabled']);

const validId = value => typeof value === 'string' && uuid.test(value) && value !== nil;
const validVersion = value => Number.isSafeInteger(value) && value > 0;
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const sameId = (left, right) => validId(left) && validId(right) && left.toLowerCase() === right.toLowerCase();
const validProvenance = value => typeof value?.enabled === 'boolean' && validVersion(value.version)
  && validId(value.configured_by_user_id) && validTime(value.configured_at);

function reviewedIntent(input) {
  if (!validId(input?.client_request_id) || !validId(input.unit_id) || typeof input.enabled !== 'boolean'
    || !validVersion(input.expected_unit_version)
    || (input.expected_allocation_version != null && !validVersion(input.expected_allocation_version))
    || Object.keys(input).some(key => !inputFields.has(key))) return null;
  // UUID casing and an absent Option field are normalized by the Rust DTO.
  return [input.client_request_id.toLowerCase(), input.unit_id.toLowerCase(), input.expected_unit_version,
    input.expected_allocation_version ?? null, input.enabled];
}

function fingerprint(digest, wardId, input) {
  const reviewed = reviewedIntent(input);
  return reviewed && digest(JSON.stringify([family, wardId.toLowerCase(), ...reviewed]));
}

function matchesReceipt(value, wardId, requestId, principal) {
  const input = value?.reviewed_input;
  if (!sameId(value?.ward_id, wardId) || !sameId(value.recorded_by_user_id, principal?.id)
    || !sameId(input?.client_request_id, requestId) || !reviewedIntent(input)
    || !Object.hasOwn(input, 'expected_allocation_version') || !sameId(value.team?.unit_id, input.unit_id)
    || typeof value.team.unit_name !== 'string' || !validTime(value.recorded_at)
    || !validProvenance(value.allocation) || value.allocation.enabled !== input.enabled) return false;
  const { previous, allocation } = value;
  if (previous === null) return input.expected_allocation_version === null && input.enabled
    && allocation.version === 1 && sameId(allocation.configured_by_user_id, principal.id);
  if (!validProvenance(previous) || previous.version !== input.expected_allocation_version) return false;
  return previous.enabled === input.enabled
    ? allocation.version === previous.version && allocation.configured_at === previous.configured_at
      && sameId(allocation.configured_by_user_id, previous.configured_by_user_id)
    : allocation.version === previous.version + 1 && sameId(allocation.configured_by_user_id, principal.id);
}

export function classifyWardPrimaryTeamAllocationWriteScope(path, method) {
  const [, wardId, requestId] = route.exec(path) ?? [];
  if (!validId(wardId)) return { excludeRead: true };
  if (method === 'POST' && !requestId) {
    return {
      family, primary: wardId, retryTemplate: commandRoute, excludeRead: true,
      intentFingerprint: (request, digest) => fingerprint(digest, wardId, request.body),
    };
  }
  if (method !== 'GET' || !validId(requestId)) return { excludeRead: true };
  return {
    family, receiptRequestId: requestId, extraReference: wardId,
    receiptMatches: (envelope, principal) => matchesReceipt(envelope?.data, wardId, requestId, principal),
    receiptFingerprint: (envelope, digest) => fingerprint(digest, wardId, envelope.data.reviewed_input),
  };
}

export async function findWardPrimaryTeamAllocationRecovery(store, origin, wardId) {
  const current = () => {
    const live = store.current();
    const { authority, transport } = origin.context ?? {};
    return origin.scope && live.scope === origin.scope && live.activation === origin.activation && authority && transport
      && live.context?.authority === authority && currentNetworkAuthorityScope() === authority
      && live.context?.transport === transport && getV2ClientScopeKey() === transport;
  };
  if (!validId(wardId) || !current()) return null;
  const [familyHash, reference] = await Promise.all([
    store.digest(`family:${family}`), store.digest(`reference:${wardId.toLowerCase()}`),
  ]);
  if (!current()) return null;
  const entries = store.load().entries.filter(entry => entry.scope === origin.scope);
  if (entries.some(entry => store.active(entry.id))) return null;
  const candidates = entries.filter(entry => entry.family === familyHash && entry.primary_reference === reference);
  const [entry] = candidates;
  return candidates.length === 1 && validId(entry.uuid) && entry.receipt_fingerprint
    ? { requestId: entry.uuid, entryId: entry.id }
    : null;
}
