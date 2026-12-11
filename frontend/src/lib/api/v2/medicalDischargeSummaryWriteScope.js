import { prepareWriteIntent } from './writeReplayPolicy';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function classifyMedicalSummaryScope(path, method) {
  const match = /^\/api\/v2\/discharges\/([^/]+)\/medical-summary(?:\/requests\/([^/]+))?$/.exec(path);
  const caseId = match?.[1];
  const requestId = match?.[2];
  if (!UUID.test(caseId)) return { excludeRead: true };
  const family = 'api/v2/discharges/medical-summary';
  if (method === 'POST' && !requestId) {
    return { family, excludeRead: true, retryTemplate: 'POST /api/v2/discharges/:id/medical-summary' };
  }
  if (method !== 'GET' || !UUID.test(requestId)) return { excludeRead: true };
  return {
    family,
    receiptRequestId: requestId,
    receiptMatches({ data }, principal) {
      return data?.client_request_id === requestId && data.discharge_case_id === caseId
        && data.submitted_by_user_id === principal?.id && UUID.test(principal?.id)
        && UUID.test(data.note_id) && UUID.test(data.template_revision_id)
        && Number.isSafeInteger(data.note_version) && data.note_version > 0
        && Number.isFinite(Date.parse(data.submitted_at)) && data.replayed === true;
    },
    receiptFingerprint({ data }, digest) {
      return digest(prepareWriteIntent({
        path: '/api/v2/discharges/{discharge_case_id}/medical-summary',
        resolvedPath: `/api/v2/discharges/${caseId}/medical-summary`,
        query: {},
        body: {
          client_request_id: requestId,
          note_id: data.note_id,
          expected_version: data.note_version,
          expected_template_revision_id: data.template_revision_id,
        },
      }, 'POST').input);
    },
  };
}
