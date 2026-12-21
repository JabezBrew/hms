import { getV2ClientScopeKey } from './client';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { prepareWriteIntent } from './writeReplayPolicy';

const family = 'api/v2/clinical/configured-charts';
const pathTemplate = '/api/v2/patients/{patient_id}/clinical/configured-charts';
const retryRoot = '/api/v2/patients/:id/clinical/configured-charts';
const routes = {
  assignment: ['POST', '', ''],
  transition: ['PATCH', '/{id}', '/:id'],
  observation: ['POST', '/{id}/observations', '/:id/observations'],
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = value => typeof value === 'string' && uuid.test(value);
const id = value => isId(value) ? value.toLowerCase() : value;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const isVersion = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const statuses = new Set(['active', 'paused', 'completed', 'discontinued']);
const unavailable = () => new Error('The original chart change could not be confirmed.');

// Preserve PostgreSQL's six fractional digits and parse the explicit zone
// separately from the fraction. Browser observation forms submit milliseconds.
function measurementTime(value) {
  const match = typeof value === 'string'
    && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:[0-5]\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return null;
  const ms = Date.parse(match[1] + match[3]);
  if (!Number.isFinite(ms)) return null;
  const micros = (match[2] || '').padEnd(6, '0').slice(0, 6);
  const fraction = micros.endsWith('000') ? micros.slice(0, 3) : micros;
  return new Date(ms).toISOString().slice(0, -5) + '.' + fraction + 'Z';
}

export function chartDiscontinuationReasonStatus(value) {
  if (typeof value !== 'string' || value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) return 'invalid';
  if (!/\P{White_Space}/u.test(value)) return 'omitted';
  return Array.from(value).length <= 1000 ? 'valid' : 'invalid';
}

export function chartTransitionMatches(input, result, receipt) {
  if (!isVersion(input.expected_version) || result?.version !== input.expected_version + 1
      || (input.interval_minutes != null && result.interval_minutes !== input.interval_minutes)
      || result.status !== input.status) return false;
  const reason = input.discontinuation_reason ?? undefined;
  const evidence = result.discontinuation;
  if (result.status !== 'discontinued' || evidence === undefined) {
    return reason === undefined && evidence === undefined;
  }
  const recordedAt = measurementTime(evidence?.changed_at);
  return isId(evidence?.changed_by) && Boolean(recordedAt)
    && (!receipt || (evidence.changed_by === receipt.actor_user_id && recordedAt === measurementTime(receipt.recorded_at)))
    && evidence.reason === reason
    && (reason === undefined || chartDiscontinuationReasonStatus(reason) === 'valid');
}

function reviewedBody(kind, body) {
  const reviewed = { ...body, client_request_id: id(body.client_request_id) };
  if (kind === 'transition' && reviewed.discontinuation_reason == null) delete reviewed.discontinuation_reason;
  if (kind === 'assignment') {
    reviewed.template_id = id(body.template_id);
    for (const key of ['encounter_id', 'admission_id']) {
      if (reviewed[key] == null) delete reviewed[key];
      else reviewed[key] = id(body[key]);
    }
  }
  if (kind === 'observation') {
    reviewed.measured_at = measurementTime(body.measured_at);
    if (!reviewed.measured_at || !isObject(body.values)) return null;
    reviewed.values = Object.fromEntries(Object.entries(body.values).map(([key, value]) => {
      if (value?.kind !== 'body_map' || !isObject(value.value) || value.value.marker_label != null) {
        return [key, value];
      }
      const location = { ...value.value };
      delete location.marker_label;
      return [key, { ...value, value: location }];
    }));
  }
  return reviewed;
}

function wireFingerprint(kind, patient, assignment, body, query, hash) {
  const [method, suffix] = routes[kind];
  const root = pathTemplate.replace('{patient_id}', id(patient));
  const request = {
    path: pathTemplate + suffix,
    resolvedPath: root + suffix.replace('{id}', id(assignment)),
    query: query || {},
    body,
  };
  const intent = prepareWriteIntent(request, method);
  return intent.replayable ? hash(intent.input) : null;
}

function commandFingerprint(kind, patient, assignment, body, query, hash) {
  if (!isId(patient) || !isId(body?.client_request_id) || (kind !== 'assignment' && !isId(assignment))) return null;
  const input = reviewedBody(kind, body);
  return input && wireFingerprint(kind, patient, assignment, input, query, hash);
}

function legacyObservationFingerprints(receipt, hash) {
  const { patient_id: patient, assignment_id: assignment, command } = receipt;
  const body = reviewedBody('observation', command.reviewed_input);
  if (!body) return [];
  const nullable = Object.entries(body.values).filter(([, value]) =>
    value.kind === 'body_map' && isObject(value.value) && !Object.hasOwn(value.value, 'marker_label'));
  if (nullable.length === 0) return [];
  // Earlier markers hash raw wire input. Their storage cannot distinguish
  // omitted labels from explicit nulls. Confirm only an exact old hash and
  // bound work when many marker labels were left empty.
  const masks = nullable.length <= 5
    ? Array.from({ length: (2 ** nullable.length) - 1 }, (_, index) => index + 1)
    : [null];
  return Promise.all(masks.map(mask => {
    const values = { ...body.values };
    for (const [index, [key, value]] of nullable.entries()) {
      if (mask === null || (mask & (2 ** index))) {
        values[key] = { ...value, value: { ...value.value, marker_label: null } };
      }
    }
    return wireFingerprint('observation', patient, assignment, { ...body, values }, {}, hash);
  }));
}

function hasTemplate(template) {
  return isId(template?.id) && isVersion(template.version)
    && typeof template.schema?.title === 'string' && Array.isArray(template.schema.fields)
    && template.schema.fields.every(field => typeof field?.key === 'string'
      && typeof field.label === 'string' && isObject(field.rule));
}

export function chartCommandReceipt(envelope, { kind, patient, requestId, actorId }) {
  const receipt = envelope?.data;
  const command = receipt?.command;
  const result = command?.result;
  const input = command?.reviewed_input;
  if (!Object.hasOwn(routes, kind) || !isId(patient) || !isId(requestId) || !isId(actorId)
      || receipt?.patient_id !== id(patient) || receipt.client_request_id !== id(requestId)
      || receipt.actor_user_id !== id(actorId) || !isId(receipt.assignment_id)
      || command?.kind !== kind || input?.client_request_id !== id(requestId)
      || !Number.isFinite(Date.parse(receipt.recorded_at))) throw unavailable();

  if (kind === 'observation') {
    const time = measurementTime(result?.measured_at);
    if (result?.id !== id(requestId) || result.assignment_id !== receipt.assignment_id
        || !isVersion(input.assignment_version) || !time || time !== measurementTime(input.measured_at)
        || !isObject(input.values) || !isObject(result.values) || !Array.isArray(result.critical_fields)
        || !hasTemplate(command.template)) throw unavailable();
    const rules = new Map(command.template.schema.fields.map(field => [field.key, field.rule.kind]));
    if (Object.entries(input.values).some(([key, value]) =>
      !rules.has(key) || rules.get(key) === 'calculated' || JSON.stringify(result.values[key]) !== JSON.stringify(value))
        || Object.keys(result.values).some(key => !Object.hasOwn(input.values, key) && rules.get(key) !== 'calculated')
        || result.critical_fields.some(key => !Object.hasOwn(result.values, key))) throw unavailable();
  } else {
    if (result?.id !== receipt.assignment_id || result.patient_id !== id(patient)
        || !hasTemplate(result.template) || !statuses.has(result.status)
        || !Number.isFinite(Date.parse(result.created_at))) throw unavailable();
    if (kind === 'assignment' && (receipt.assignment_id !== id(requestId) || result.version !== 1
        || result.status !== 'active' || result.template.id !== input.template_id
        || result.template.version !== input.template_version || result.interval_minutes !== input.interval_minutes
        || result.encounter_id !== input.encounter_id
        || result.admission_id !== input.admission_id)) throw unavailable();
    if (kind === 'transition' && !chartTransitionMatches(input, result, receipt)) throw unavailable();
  }
  return receipt;
}

export function classifyChartCommandWriteScope(path, request) {
  const match = /^\/api\/v2\/patients\/([^/]+)\/clinical\/configured-charts(\/.*)?$/.exec(path);
  if (!isId(match?.[1])) return { excludeRead: true };
  const patient = match[1];
  const parts = match[2] ? match[2].slice(1).split('/') : [];
  const method = request.method ?? 'GET';
  if (method === 'GET' && parts.length === 3 && parts[0] === 'command-requests'
      && Object.hasOwn(routes, parts[1]) && isId(parts[2])) {
    const [, kind, requestId] = parts;
    let verified;
    return {
      family, receiptRequestId: requestId, extraReference: patient,
      receiptMatches(envelope, principal) {
        verified = null;
        try {
          verified = chartCommandReceipt(envelope, { kind, patient, requestId, actorId: principal?.id });
          return true;
        } catch { return false; }
      },
      async receiptFingerprint(_envelope, hash) {
        const fingerprint = verified && await commandFingerprint(kind, patient, verified.assignment_id, verified.command.reviewed_input, {}, hash);
        if (!fingerprint) throw unavailable();
        return fingerprint;
      },
      legacyReceiptFingerprints: kind === 'observation'
        ? (_envelope, hash) => verified ? legacyObservationFingerprints(verified, hash) : []
        : undefined,
    };
  }

  let kind;
  if (method === 'POST' && !match[2]) kind = 'assignment';
  if (method === 'PATCH' && parts.length === 1 && isId(parts[0])) kind = 'transition';
  if (method === 'POST' && parts.length === 2 && isId(parts[0]) && parts[1] === 'observations') kind = 'observation';
  if (!kind) return { excludeRead: true };
  return {
    family, primary: patient, excludeRead: true, retryTemplate: method + ' ' + retryRoot + routes[kind][2],
    intentFingerprint: (_request, hash) => commandFingerprint(kind, patient, parts[0], request.body, request.query, hash),
  };
}

export async function chartCommandRecoveryCandidate(patient, store, origin) {
  const current = () => {
    const live = store.current();
    return origin.scope && origin.context?.authority && origin.context?.transport
      && origin.scope === live.scope && origin.activation === live.activation
      && origin.context.authority === live.context?.authority && origin.context.transport === live.context?.transport
      && origin.context.authority === currentNetworkAuthorityScope() && origin.context.transport === getV2ClientScopeKey();
  };
  if (!isId(patient) || !current()) return null;
  const [familyHash, patientHash] = await Promise.all([
    store.digest('family:' + family), store.digest('reference:' + id(patient)),
  ]);
  if (!current()) return null;
  const entries = store.load().entries.filter(entry => entry.scope === origin.scope);
  if (entries.length !== 1) return null;
  const [entry] = entries;
  if (entry.family !== familyHash || entry.primary_reference !== patientHash
      || !isId(entry.uuid) || store.active(entry.id)) return null;
  const kinds = entry.operation.startsWith('PATCH ') ? ['transition'] : ['assignment', 'observation'];
  return { entryId: entry.id, requestId: entry.uuid, kinds };
}
