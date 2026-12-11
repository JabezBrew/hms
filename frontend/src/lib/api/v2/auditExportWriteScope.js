import { prepareWriteIntent } from './writeReplayPolicy';

const FAMILY = 'api/v2/admin/audit-exports';
const PATH = `/${FAMILY}`;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RECEIPT = new RegExp(`^${PATH}/([^/]+)$`);
const DOWNLOAD = new RegExp(`^${PATH}/([^/]+)/download$`);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isAuditExportDownload(method, path) {
  return method === 'POST' && UUID.test(path.match(DOWNLOAD)?.[1] ?? '');
}

export function isAuditExportUnavailableReceipt(method, path, status, error) {
  return method === 'GET' && status === 404 && error?.code === 'audit_export_unavailable'
    && UUID.test(path.match(RECEIPT)?.[1] ?? '');
}

export function classifyAuditExportWriteScope(path, request) {
  if (request.method === 'POST' && path === PATH) {
    return { family: FAMILY, retryTemplate: `POST ${PATH}`, replayRequestId: request.body?.request_id, excludeRead: true, auditExportOnly: true };
  }
  const requestId = path.match(RECEIPT)?.[1];
  if (request.method !== 'GET' || !UUID.test(requestId ?? '')) return { excludeRead: true };
  return {
    family: FAMILY,
    receiptRequestId: requestId,
    receiptMatches: ({ data }, _principal, context) => context.auditExportUnavailable || (data?.request_id === requestId
      && DATE.test(data.start_date) && DATE.test(data.end_date)
      && Date.parse(data.expires_at) - Date.parse(data.prepared_at) === 900_000
      && Number.isInteger(data.event_count) && data.event_count >= 0 && data.event_count <= 250),
    // An authorized exact UUID absence can only release its audit-local marker.
    // It cannot attest to submitted dates, a committed result, or other workflows.
    receiptFingerprint: ({ data }, digest, context) => context.auditExportUnavailable ? null : digest(prepareWriteIntent({
      path: PATH,
      resolvedPath: PATH,
      query: {},
      body: { request_id: requestId, start_date: data.start_date, end_date: data.end_date },
    }, 'POST').input),
  };
}

export async function auditExportRecoveryCandidate(store) {
  try {
    const { scope, activation } = store.current();
    if (!scope) return null;
    const family = await store.digest(`family:${FAMILY}`);
    if (store.current().activation !== activation) return null;
    const matches = store.load().entries.filter((entry) => entry.scope === scope && entry.family === family);
    if (matches.length !== 1 || store.active(matches[0].id) || !UUID.test(matches[0].uuid ?? '')) return null;
    return { requestId: matches[0].uuid, reviewId: matches[0].id };
  } catch {
    return null;
  }
}
