import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';

export const PRICE_VERSION_PATH = '/api/v2/billing/service-catalog/{id}/price-versions';

export function priceVersionRequest(id, version, reason) {
  return {
    client_request_id: id,
    baseline_price_id: version.baseline_price_id,
    amount_minor: version.amount_minor,
    effective_from: version.effective_from,
    effective_until: version.effective_until,
    reason,
  };
}

function readReceipt(envelope, serviceId, requestId) {
  const receipt = envelope?.data;
  const version = receipt?.version;
  if (receipt?.service_id !== serviceId || receipt.client_request_id !== requestId
      || typeof receipt.published_by_user_id !== 'string' || typeof receipt.reason !== 'string'
      || !version?.id || !version.baseline_price_id || version.currency !== 'GHS' || !Number.isSafeInteger(version.amount_minor)
      || !/^\d{4}-\d{2}-\d{2}$/.test(version.effective_from) || !/^\d{4}-\d{2}-\d{2}$/.test(version.effective_until)) {
    throw new Error('The saved price version could not be confirmed.');
  }
  return receipt;
}

export const priceVersionsApi = {
  async baseline(serviceId, signal) {
    const { data } = await v2Api.getBillingServicePriceBaseline({ id: serviceId }, { signal });
    if (!data?.id || !/^\d{4}-\d{2}-\d{2}$/.test(data.utc_day) || data.currency !== 'GHS'
        || !Number.isSafeInteger(data.amount_minor)) throw new Error('The baseline price could not be confirmed.');
    return data;
  },
  history(serviceId, cursor, signal) {
    return v2Api.getBillingServicePriceVersions({ id: serviceId }, { query: { cursor, limit: 25 }, signal });
  },
  async receipt(serviceId, requestId, signal) {
    return readReceipt(await v2Api.getBillingServicePriceReceipt({ id: serviceId, request_id: requestId }, { signal }), serviceId, requestId);
  },
  async publish(serviceId, request) {
    const client = v2ApiWithResponseValidation((response) => {
      const receipt = readReceipt(response, serviceId, request.client_request_id);
      const saved = priceVersionRequest(receipt.client_request_id, receipt.version, receipt.reason);
      if (Object.entries(request).some(([key, value]) => saved[key] !== value)) {
        throw new Error('The saved price version differs from the reviewed command.');
      }
    });
    return (await client.postBillingServicePriceVersion({ id: serviceId }, request)).data;
  },
};
