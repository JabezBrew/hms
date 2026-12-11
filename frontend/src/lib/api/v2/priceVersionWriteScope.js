import { prepareWriteIntent } from './writeReplayPolicy';
import { PRICE_VERSION_PATH, priceVersionRequest } from '@/features/billing/api/priceVersions';

const FAMILY = 'api/v2/billing/service-price-versions';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function classifyPriceVersionScope(path, request) {
  const serviceId = request.pathParams?.id;
  if (!UUID.test(serviceId || '')) return { excludeRead: true };
  if (request.method === 'POST' && path.endsWith('/price-versions')) {
    return { family: FAMILY, primary: serviceId, retryTemplate: 'POST /api/v2/billing/service-catalog/:id/price-versions', excludeRead: true };
  }
  const requestId = request.pathParams?.request_id;
  if (!UUID.test(requestId || '')) return { excludeRead: true };
  return {
    family: FAMILY,
    receiptRequestId: requestId,
    receiptMatches: ({ data }, principal) => data?.service_id === serviceId
      && data?.client_request_id === requestId && data?.published_by_user_id === principal?.id
      && Boolean(data?.version?.baseline_price_id),
    receiptFingerprint: ({ data }, digest) => digest(prepareWriteIntent({
      path: PRICE_VERSION_PATH,
      resolvedPath: PRICE_VERSION_PATH.replace('{id}', serviceId),
      query: {},
      body: priceVersionRequest(requestId, data.version, data.reason),
    }, 'POST').input),
  };
}

export async function findPriceVersionRecovery(store, serviceId) {
  const scope = store.current();
  if (!scope.scope || !UUID.test(serviceId)) return null;
  const [family, reference] = await Promise.all([
    store.digest(`family:${FAMILY}`), store.digest(`reference:${serviceId.toLowerCase()}`),
  ]);
  if (scope.activation !== store.current().activation) return null;
  const rows = store.load().entries.filter((entry) => entry.scope === scope.scope
    && entry.family === family && entry.primary_reference === reference);
  if (rows.length !== 1 || store.active(rows[0].id) || !UUID.test(rows[0].uuid || '')) return null;
  return { requestId: rows[0].uuid, reviewId: rows[0].id };
}
