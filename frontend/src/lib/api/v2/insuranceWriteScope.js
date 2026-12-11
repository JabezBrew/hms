import { INSURANCE_CHANGE_PATH, insuranceId, insuranceReceipt } from '@/features/billing/api/insuranceLifecycle';
import { prepareWriteIntent } from './writeReplayPolicy';

const FAMILY = 'api/v2/billing/insurance-record-changes';

export function classifyInsuranceWriteScope(path, method) {
  if (path === INSURANCE_CHANGE_PATH && method === 'POST') {
    return { family: FAMILY, retryTemplate: `POST ${INSURANCE_CHANGE_PATH}`, excludeRead: true };
  }
  const receiptPath = path.startsWith(`${INSURANCE_CHANGE_PATH}/`);
  const requestId = receiptPath ? path.slice(INSURANCE_CHANGE_PATH.length + 1) : null;
  if (method !== 'GET' || !insuranceId(requestId)) return { excludeRead: true };
  let validated;
  return {
    family: FAMILY,
    receiptRequestId: requestId,
    receiptMatches(envelope, principal) {
      try {
        validated = insuranceReceipt(envelope?.data, requestId, principal?.id);
        return true;
      } catch {
        return false;
      }
    },
    receiptFingerprint(_envelope, digest) {
      return digest(prepareWriteIntent({ path: INSURANCE_CHANGE_PATH, resolvedPath: INSURANCE_CHANGE_PATH,
        query: {}, body: validated.reviewed_input }, 'POST').input);
    },
  };
}

export async function insuranceRecoveryCandidate(store) {
  const previous = store.current();
  if (!previous.scope) return null;
  const family = await store.digest(`family:${FAMILY}`);
  if (store.current().activation !== previous.activation) return null;
  const matches = store.load().entries.filter((entry) => entry.scope === previous.scope && entry.family === family);
  return matches.length === 1 && !store.active(matches[0].id) && insuranceId(matches[0].uuid)
    ? { requestId: matches[0].uuid, entryId: matches[0].id } : null;
}
