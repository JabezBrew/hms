import { v2Api, v2Request, v2RequestWithDispatchObserver } from '@/lib/api/v2/client';
import { assertExactWriteRecoveryReviewCurrent } from '@/lib/api/v2/writeUncertainty';

export const INSURANCE_CHANGE_PATH = '/api/v2/billing/insurance-administration/changes';
export const insuranceId = (value) => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const kinds = new Set(['provider', 'plan', 'patient_policy']);
function canonical(value) {
  return value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
}
const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const unavailable = () => new Error('The insurance record could not be confirmed.');

export function insuranceRecord(value, kind, id) {
  if (!insuranceId(value?.id) || (id && value.id !== id) || !kinds.has(kind) || value.fields?.kind !== kind
    || !Number.isSafeInteger(value.version) || value.version < 1 || typeof value.is_active !== 'boolean') throw unavailable();
  return value;
}

export function insuranceReceipt(value, requestId, actorId, expected) {
  const submitted = value?.reviewed_input;
  const saved = value?.result;
  if (!insuranceId(requestId) || !insuranceId(actorId) || value?.client_request_id !== requestId
    || value.recorded_by_user_id !== actorId || submitted?.client_request_id !== requestId
    || (expected && !same(submitted, expected))) throw unavailable();
  insuranceRecord(saved, submitted.fields?.kind, submitted.id);
  if (!same(saved.fields, submitted.fields) || saved.is_active !== submitted.is_active
    || (submitted.id === null ? saved.version !== 1 : ![submitted.expected_version, submitted.expected_version + 1].includes(saved.version))) throw unavailable();
  return value;
}

async function scopedClient(assertCurrent, validateResponse, onDispatch) {
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client');
  return createGeneratedClient((request) => {
    assertCurrent();
    const config = { ...request, validateResponse, skipAuthRefresh: true };
    return onDispatch ? v2RequestWithDispatchObserver(config, onDispatch) : v2Request(config);
  });
}

export const insuranceLifecycleApi = {
  async detail(kind, id, assertCurrent, signal) {
    const api = await scopedClient(assertCurrent);
    const response = await api.getBillingInsuranceRecord({ kind, id }, { signal });
    assertCurrent();
    return insuranceRecord(response?.data, kind, id);
  },
  async directory(kind, query, signal) {
    const operation = kind === 'provider' ? 'getBillingInsuranceProviders' : 'getBillingInsurancePlans';
    return v2Api[operation]({ query: { ...query, limit: 25 }, signal });
  },
  async write(input, actorId, { assertCurrent, onDispatch, signal }) {
    const api = await scopedClient(assertCurrent, (envelope) => {
      assertCurrent();
      insuranceReceipt(envelope?.data, input.client_request_id, actorId, input);
    }, onDispatch);
    return api.postBillingInsuranceChange(input, { signal });
  },
  async receipt(candidate, actorId, assertCurrent, signal) {
    const api = await scopedClient(assertCurrent);
    const result = await api.getBillingInsuranceChangeReceipt({ request_id: candidate.requestId }, { signal });
    assertCurrent();
    const receipt = insuranceReceipt(result?.data, candidate.requestId, actorId);
    assertExactWriteRecoveryReviewCurrent(result, candidate.entryId);
    return receipt;
  },
};
