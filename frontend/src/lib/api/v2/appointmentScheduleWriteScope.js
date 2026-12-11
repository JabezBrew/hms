import { validateScheduleReceipt } from '@/features/appointments/series/scheduledSeriesApi';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './session';
import { prepareWriteIntent } from './writeReplayPolicy';

const path = '/api/v2/scheduling/appointment-series/schedules';
const receiptPath = new RegExp(`^${path}/requests/([^/]+)$`);
const retryTemplate = `POST ${path}`;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const utcTime = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z$/;
const validId = (value) => typeof value === 'string' && uuid.test(value);

function normalizedTime(time) {
  const match = utcTime.exec(time);
  if (!match || !Number.isFinite(Date.parse(time))) throw new Error('Invalid scheduled booking time');
  return `${match[1]}.${(match[2] ?? '').padEnd(6, '0')}Z`;
}

function originalInput(plan, requestId) {
  const { patient_id, clinic_id, service_id, execute_at, expires_at, occurrences } = plan;
  return { client_request_id: requestId, patient_id, clinic_id, service_id, execute_at, expires_at, occurrences };
}

function intentDigest(input, digest) {
  return digest(prepareWriteIntent({ path, resolvedPath: path, query: {}, body: input }, 'POST').input);
}

function normalizedInput(plan, requestId) {
  try {
    const input = originalInput(plan, requestId);
    const ids = [requestId, input.patient_id, input.clinic_id, input.service_id];
    if (!ids.every(validId) || input.occurrences.length < 2 || input.occurrences.length > 50) return null;
    return {
      client_request_id: requestId.toLowerCase(),
      patient_id: input.patient_id.toLowerCase(),
      clinic_id: input.clinic_id.toLowerCase(),
      service_id: input.service_id.toLowerCase(),
      execute_at: normalizedTime(input.execute_at),
      expires_at: normalizedTime(input.expires_at),
      occurrences: input.occurrences.map((row) => ({
        session_id: row.session_id.toLowerCase(),
        practitioner_user_id: row.practitioner_user_id === null ? null : row.practitioner_user_id.toLowerCase(),
        starts_at: normalizedTime(row.starts_at),
        ends_at: normalizedTime(row.ends_at),
      })).sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
    };
  } catch {
    return null;
  }
}

function fingerprint(plan, requestId, digest) {
  const normalized = normalizedInput(plan, requestId);
  return normalized ? intentDigest(normalized, digest) : null;
}

export function classifyAppointmentScheduleScope(resolvedPath, request) {
  if (request.method === 'POST' && resolvedPath === path) {
    return { family: path, excludeRead: true, retryTemplate,
      intentFingerprint: ({ body }, digest) => fingerprint(body, body?.client_request_id, digest) };
  }
  const requestId = receiptPath.exec(resolvedPath)?.[1];
  const patientId = request.query?.patient_id;
  if (request.method !== 'GET' || !validId(requestId) || !validId(patientId)) {
    return { family: path, excludeRead: true };
  }
  return {
    family: path,
    receiptRequestId: requestId,
    receiptMatches(response, principal) {
      try {
        validateScheduleReceipt(response.data, { requestId, patientId, principal });
        return Boolean(normalizedInput(response.data.schedule, response.data.client_request_id));
      }
      catch { return false; }
    },
    receiptFingerprint: ({ data }, digest) => fingerprint(data.schedule, data.client_request_id, digest),
    legacyReceiptFingerprints: ({ data }, digest) => {
      const original = originalInput(data.schedule, data.client_request_id);
      const possible = [intentDigest(original, digest)];
      // The former UI serialized these two fields with Date.toISOString().
      // Only reconstruct that input when it does not discard saved precision.
      if ([original.execute_at, original.expires_at].every((time) => normalizedTime(time).endsWith('000Z'))) {
        possible.push(intentDigest({ ...original, execute_at: new Date(original.execute_at).toISOString(),
          expires_at: new Date(original.expires_at).toISOString() }, digest));
      }
      return Promise.all(possible);
    },
  };
}

export async function findScheduleRecovery(store, origin, patientId) {
  const current = () => {
    const live = store.current();
    return origin.scope && live.scope === origin.scope && live.activation === origin.activation
      && origin.context?.authority && live.context?.authority === origin.context.authority
      && currentNetworkAuthorityScope() === origin.context.authority
      && live.context?.transport === origin.context.transport && getV2ClientScopeKey() === origin.context.transport;
  };
  if (!current() || !validId(patientId)) return null;
  const [family, patient] = await Promise.all([
    store.digest(`family:${path}`),
    store.digest(`reference:${patientId.toLowerCase()}`),
  ]);
  if (!current()) return null;
  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope && entry.family === family
    && entry.primary_reference === patient);
  const [entry] = entries;
  return entries.length === 1 && validId(entry.uuid) && !store.active(entry.id)
    ? { requestId: entry.uuid, entryId: entry.id }
    : null;
}
