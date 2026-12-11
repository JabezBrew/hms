import { BILLING_CATALOG_CHANGE_PATH, isCatalogId, validateCatalogReceipt } from '@/features/billing/api/billingCatalogMetadata';
import { prepareWriteIntent } from './writeReplayPolicy';

const family = 'api/v2/billing/catalog-administration';

export function classifyBillingCatalogMetadataScope(path, method) {
  if (path === BILLING_CATALOG_CHANGE_PATH && method === 'POST') {
    return { family, retryTemplate: `POST ${BILLING_CATALOG_CHANGE_PATH}`, excludeRead: true };
  }
  const requestId = path.startsWith(`${BILLING_CATALOG_CHANGE_PATH}/`) ? path.slice(BILLING_CATALOG_CHANGE_PATH.length + 1) : null;
  if (method !== 'GET' || !isCatalogId(requestId)) return { excludeRead: true };
  let validated;
  return {
    family,
    receiptRequestId: requestId,
    receiptMatches(envelope, principal) {
      try {
        validated = validateCatalogReceipt(envelope?.data, requestId, principal?.id);
        return true;
      } catch {
        return false;
      }
    },
    receiptFingerprint(_envelope, digest) {
      return digest(prepareWriteIntent({
        path: BILLING_CATALOG_CHANGE_PATH, resolvedPath: BILLING_CATALOG_CHANGE_PATH,
        query: {}, body: validated.reviewed_input,
      }, 'POST').input);
    },
  };
}

export async function findBillingCatalogChangeRecovery(store) {
  const previous = store.current();
  if (!previous.scope) return null;
  const fingerprint = await store.digest(`family:${family}`);
  if (store.current().activation !== previous.activation) return null;
  const matches = store.load().entries.filter((entry) => entry.scope === previous.scope && entry.family === fingerprint);
  return matches.length === 1 && !store.active(matches[0].id) && isCatalogId(matches[0].uuid)
    ? { requestId: matches[0].uuid, entryId: matches[0].id } : null;
}
