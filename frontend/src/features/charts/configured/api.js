import { useSyncExternalStore } from 'react';
import { getV2ClientScopeKey, subscribeV2ClientScope, v2Api, v2Request } from '@/lib/api/v2/client';
import { keyWith } from '@/shared/lib/queryKeys';
import { chartPublicationReceipt } from '@/lib/api/v2/configuredChartPublicationWriteScope';
import { chartTransitionMatches } from '@/lib/api/v2/configuredChartCommandWriteScope';

const templates = '/api/v2/clinical/configured-chart-templates';
const assignments = '/api/v2/patients/{patient_id}/clinical/configured-charts';

export const configuredChartKeys = (scope, ...parts) => keyWith('configured-charts', scope, ...parts);
export function useConfiguredChartScope() {
  return useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
}

function responseError() { return new Error('The chart response could not be confirmed.'); }

function list(path, { pathParams, query, signal }) {
  return v2Request({ path, pathParams, query, signal, validateResponse: response => {
    if (!Array.isArray(response?.data) || typeof response?.page?.has_next !== 'boolean') throw responseError();
  } });
}

async function detail(path, { id, patientId, assignmentId, method, body, signal, matches }) {
  const response = await v2Request({ path, pathParams: { id: assignmentId || id, patient_id: patientId }, method, body, signal, validateResponse: envelope => {
    if (envelope?.data?.id !== id || (patientId && !assignmentId && envelope.data.patient_id !== patientId) || (assignmentId && envelope.data.assignment_id !== assignmentId)) throw responseError();
    if (matches && !matches(envelope.data)) throw responseError();
  } });
  return response.data;
}

export const chartApi = {
  templates: (query, signal) => list(templates, { query, signal }),
  template: (id, signal) => detail(`${templates}/{id}`, { id, signal }),
  async originalPublication(requestId, actorId, signal) {
    const response = await v2Request({
      path: `${templates}/publication-requests/{request_id}`, pathParams: { request_id: requestId }, signal,
      validateResponse: envelope => { chartPublicationReceipt(envelope, requestId, actorId); },
    });
    return { response, receipt: chartPublicationReceipt(response, requestId, actorId) };
  },
  originalCommand: (patientId, kind, requestId, signal) => v2Api.getConfiguredChartCommandReceipt(
    { patient_id: patientId, kind, request_id: requestId },
    { signal },
  ),
  publish: (id, body) => detail(`${templates}/{id}`, { id, method: 'PUT', body }),
  assignments: (patientId, query, signal) => list(assignments, { pathParams: { patient_id: patientId }, query, signal }),
  assignment: (patientId, id, signal) => detail(`${assignments}/{id}`, { id, patientId, signal }),
  async assign(patientId, body) {
    const response = await v2Request({ path: assignments, pathParams: { patient_id: patientId }, method: 'POST', body, validateResponse: envelope => {
      if (envelope?.data?.id !== body.client_request_id || envelope.data.patient_id !== patientId || envelope.data.template?.id !== body.template_id || envelope.data.template?.version !== body.template_version) throw responseError();
    } });
    return response.data;
  },
  change: (patientId, id, body) => detail(`${assignments}/{id}`, {
    id, patientId, method: 'PATCH', body, matches: result => chartTransitionMatches(body, result),
  }),
  observations: (patientId, id, query, signal) => list(`${assignments}/{id}/observations`, { pathParams: { patient_id: patientId, id }, query, signal }),
  record: (patientId, assignmentId, body) => detail(`${assignments}/{id}/observations`, { id: body.client_request_id, patientId, assignmentId, method: 'POST', body }),
  trend: (patientId, id, query, signal) => list(`${assignments}/{id}/trend`, { pathParams: { patient_id: patientId, id }, query, signal }),
};
