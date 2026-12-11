import { v2Request, v2RequestWithDispatchObserver } from '@/lib/api/v2/client';
import { assertExactWriteRecoveryReviewCurrent } from '@/lib/api/v2/writeUncertainty';

export const BILLING_CATALOG_METADATA_PATH = '/api/v2/billing/catalog-administration';
export const BILLING_CATALOG_CHANGE_PATH = `${BILLING_CATALOG_METADATA_PATH}/changes`;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isCatalogId = (value) => typeof value === 'string' && uuid.test(value);

const failReceipt = () => new Error('The original catalog change could not be confirmed.');

function canonical(value) {
  return value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    : value;
}

function record(value, id) {
  if (!isCatalogId(value?.id) || (id && value.id !== id)
    || !Number.isSafeInteger(value.version) || value.version < 1 || typeof value.name !== 'string'
    || typeof value.active !== 'boolean' || (value.description !== null && typeof value.description !== 'string')) {
    throw failReceipt();
  }
  return value;
}

export function validateCatalogReceipt(value, requestId, actorId, expectedInput) {
  const input = value?.reviewed_input;
  const change = input?.change;
  const result = value?.result;
  if (!isCatalogId(requestId) || !isCatalogId(actorId) || value?.recorded_by_user_id !== actorId
    || input?.client_request_id !== requestId || typeof value.changed !== 'boolean'
    || !change || !result
    || (expectedInput && JSON.stringify(canonical(input)) !== JSON.stringify(canonical(expectedInput)))) {
    throw failReceipt();
  }
  const service = change.action === 'correct_service';
  if (result.kind !== (service ? 'service' : 'category')) throw failReceipt();
  const item = record(service ? result.service : result.category, change.id);
  if (change.action === 'create_category') {
    if (!value.changed || item.version !== 1 || !item.active) throw failReceipt();
  } else if (!isCatalogId(change.id) || !Number.isSafeInteger(change.expected_version)
    || item.version !== change.expected_version + Number(value.changed)) {
    throw failReceipt();
  }
  switch (change.action) {
    case 'set_category_availability':
      if (item.active !== change.active) throw failReceipt();
      break;
    case 'correct_service':
      if (!change.category
        || (change.category.action === 'clear' && item.category_id !== null)
        || (change.category.action === 'assign' && item.category_id !== change.category.id)) {
        throw failReceipt();
      }
      // The corrected service and category metadata share the editable text fields.
      if (item.name !== change.name || item.description !== change.description) throw failReceipt();
      break;
    case 'create_category':
    case 'edit_category':
      if (item.name !== change.name || item.description !== change.description) throw failReceipt();
      break;
    default: throw failReceipt();
  }
  return value;
}

async function scopedClient(assertCurrent, validateResponse, onDispatch) {
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client');
  return createGeneratedClient((request) => {
    assertCurrent();
    const target = { ...request, validateResponse, skipAuthRefresh: true };
    return onDispatch ? v2RequestWithDispatchObserver(target, onDispatch) : v2Request(target);
  });
}

export const billingCatalogMetadataApi = {
  async categories(query, assertCurrent, signal) {
    const api = await scopedClient(assertCurrent);
    const result = await api.getBillingCatalogCategories({ query: { ...query, limit: 25 }, signal });
    assertCurrent();
    if (!Array.isArray(result?.data)) throw failReceipt();
    result.data.forEach((item) => record(item));
    return result;
  },
  async detail(kind, id, assertCurrent, signal) {
    const api = await scopedClient(assertCurrent);
    const method = kind === 'service' ? 'getBillingCatalogServiceMetadata' : 'getBillingCatalogCategory';
    const result = await api[method]({ id }, { signal });
    assertCurrent();
    return record(result.data, id);
  },
  async publish(input, actorId, { assertCurrent, onDispatch, signal }) {
    const api = await scopedClient(assertCurrent, (envelope) => {
      assertCurrent();
      validateCatalogReceipt(envelope?.data, input.client_request_id, actorId, input);
    }, onDispatch);
    return api.postBillingCatalogChange(input, { signal });
  },
  async recover(candidate, actorId, assertCurrent, signal) {
    const api = await scopedClient(assertCurrent);
    const response = await api.getBillingCatalogChangeReceipt({ request_id: candidate.requestId }, { signal });
    assertCurrent();
    const value = validateCatalogReceipt(response?.data, candidate.requestId, actorId);
    assertExactWriteRecoveryReviewCurrent(response, candidate.entryId);
    return value;
  },
};
