import { useSyncExternalStore } from 'react';
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api, v2Request } from '@/lib/api/v2/client';
import { keyWith } from '@/shared/lib/queryKeys';
import { chartTransitionMatches } from '@/lib/api/v2/configuredChartCommandWriteScope';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const assignments = '/api/v2/patients/{patient_id}/clinical/configured-charts';

export const configuredChartKeys = (scope, ...parts) => keyWith('configured-charts', scope, ...parts);
export function useConfiguredChartScope() {
  return useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
}

function responseError() { return new Error('The chart response could not be confirmed.'); }

function list(path, { pathParams, query, signal, onReadDenied }) {
  return v2Request({ path, pathParams, query, signal, onReadDenied, validateResponse: response => {
    if (!Array.isArray(response?.data) || typeof response?.page?.has_next !== 'boolean') throw responseError();
  } });
}

async function detail(path, { id, patientId, assignmentId, method, body, signal, matches, onReadDenied }) {
  const response = await v2Request({ path, pathParams: { id: assignmentId || id, patient_id: patientId }, method, body, signal, onReadDenied, validateResponse: envelope => {
    if (envelope?.data?.id !== id || (patientId && !assignmentId && envelope.data.patient_id !== patientId) || (assignmentId && envelope.data.assignment_id !== assignmentId)) throw responseError();
    if (matches && !matches(envelope.data)) throw responseError();
  } });
  return response.data;
}

export const chartApi = {
  readings: (patientId, query, signal, onReadDenied) => list('/api/v2/patients/{patient_id}/clinical/chart-entries', {
    pathParams: { patient_id: patientId }, query, signal, onReadDenied,
  }),
  async recordRound(patientId, body) {
    const { readings, encounter_id, visit_id, measured_at } = body;
    await v2Request({
      path: '/api/v2/patients/{patient_id}/clinical/observation-rounds',
      pathParams: { patient_id: patientId }, method: 'POST', body,
      validateResponse: ({ data }) => {
        const round = data?.[0]?.observation_round_id;
        if (!uuid.test(round) || !Array.isArray(data) || data.length !== readings.length
          || new Set(data.map(row => row.id)).size !== readings.length
          || new Set(data.map(row => row.entry_type)).size !== readings.length
          || data.some(row => !uuid.test(row.id) || row.observation_round_id !== round || row.patient_id !== patientId
            || row.encounter_id !== encounter_id || (visit_id && row.visit_id !== visit_id)
            || Date.parse(row.measured_at) !== Date.parse(measured_at)
            || !readings.some(r => row.entry_type === r.entry_type && row.value === r.value && (row.unit ?? null) === (r.unit ?? null)))) throw responseError();
      },
    });
  },
  originalCommand: (patientId, kind, requestId, signal) => v2Api.getConfiguredChartCommandReceipt(
    { patient_id: patientId, kind, request_id: requestId },
    { signal },
  ),
  assignments: (patientId, query, signal, onReadDenied) => list(assignments, { pathParams: { patient_id: patientId }, query, signal, onReadDenied }),
  assignment: (patientId, id, signal, onReadDenied) => detail(`${assignments}/{id}`, { id, patientId, signal, onReadDenied }),
  async assign(patientId, body) {
    const response = await v2Request({ path: assignments, pathParams: { patient_id: patientId }, method: 'POST', body, validateResponse: envelope => {
      if (envelope?.data?.id !== body.client_request_id || envelope.data.patient_id !== patientId || envelope.data.template?.id !== body.template_id || envelope.data.template?.version !== body.template_version || envelope.data.interval_minutes !== body.interval_minutes || (envelope.data.admission_id ?? null) !== (body.admission_id ?? null) || (envelope.data.encounter_id ?? null) !== (body.encounter_id ?? null)) throw responseError();
    } });
    return response.data;
  },
  change: (patientId, id, body) => detail(`${assignments}/{id}`, {
    id, patientId, method: 'PATCH', body, matches: result => chartTransitionMatches(body, result),
  }),
  observations: (patientId, id, query, signal, onReadDenied) => list(`${assignments}/{id}/observations`, { pathParams: { patient_id: patientId, id }, query, signal, onReadDenied }),
  record: (patientId, assignmentId, body) => detail(`${assignments}/{id}/observations`, { id: body.client_request_id, patientId, assignmentId, method: 'POST', body }),
  trend: (patientId, id, query, signal, onReadDenied) => list(`${assignments}/{id}/trend`, { pathParams: { patient_id: patientId, id }, query, signal, onReadDenied }),
};
