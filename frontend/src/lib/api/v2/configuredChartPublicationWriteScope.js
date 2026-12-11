import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './client';
import { prepareWriteIntent } from './writeReplayPolicy';

const family = 'api/v2/clinical/configured-chart-templates';
const root = `/${family}`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = value => typeof value === 'string' && uuid.test(value);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

function normalizeBounds(bounds) {
  if (!isObject(bounds)) return bounds;
  const normalized = { ...bounds };
  for (const key of ['unit', 'min', 'max', 'critical_low', 'critical_high']) {
    if (normalized[key] === null) delete normalized[key];
  }
  if (normalized.inclusive_critical === false) delete normalized.inclusive_critical;
  return normalized;
}

function normalizeConditionValue(value) {
  if (!isObject(value) || value.kind !== 'body_map' || value.value?.marker_label !== null) return value;
  const location = { ...value.value };
  delete location.marker_label;
  return { ...value, value: location };
}

function normalizeCondition(condition) {
  if (!isObject(condition?.test)) return condition;
  const test = { ...condition.test };
  if (Object.hasOwn(test, 'value')) test.value = normalizeConditionValue(test.value);
  if (Array.isArray(test.values)) test.values = test.values.map(normalizeConditionValue);
  return { ...condition, test };
}

// Serde emits optional nulls and the default comparison mode from a retained
// version. Normalize only those known defaults and retain every reviewed value.
function normalizeSchema(schema) {
  if (!isObject(schema) || !Array.isArray(schema.fields)) return schema;
  return { ...schema, fields: schema.fields.map(field => {
    if (!isObject(field)) return field;
    const normalized = { ...field };
    if (normalized.show_when === null) delete normalized.show_when;
    else if (normalized.show_when) normalized.show_when = normalizeCondition(normalized.show_when);
    if (isObject(field.rule)) {
      normalized.rule = { ...field.rule };
      if (Object.hasOwn(field.rule, 'bounds')) normalized.rule.bounds = normalizeBounds(field.rule.bounds);
      if (Array.isArray(field.rule.components)) normalized.rule.components = field.rule.components.map(part =>
        isObject(part) && Object.hasOwn(part, 'bounds') ? { ...part, bounds: normalizeBounds(part.bounds) } : part);
    }
    return normalized;
  }) };
}

async function publicationFingerprint(id, body, query, hash) {
  if (!isId(id) || !isId(body?.client_request_id)) return null;
  const verb = 'PUT';
  const path = `${root}/{id}`;
  const resolvedPath = `${root}/${id.toLowerCase()}`;
  const normalized = { ...body, client_request_id: body.client_request_id.toLowerCase(), schema: normalizeSchema(body.schema) };
  const intent = prepareWriteIntent({ path, resolvedPath, query: query || {}, body: normalized }, verb);
  return intent.replayable ? hash(intent.input) : null;
}

export function chartPublicationReceipt(envelope, requestId, actorId) {
  const receipt = envelope?.data;
  const result = receipt?.template;
  if (!isId(requestId) || !isId(actorId) || receipt?.client_request_id !== requestId ||
      receipt?.published_by_user_id !== actorId || !isId(result?.id) ||
      !Number.isSafeInteger(result.version) || result.version < 1 ||
      typeof result.active !== 'boolean' || !isObject(result.schema) ||
      typeof result.schema.title !== 'string' || !Array.isArray(result.schema.fields) ||
      !Number.isFinite(Date.parse(result.published_at))) throw new Error('The original chart publication could not be confirmed.');
  return receipt;
}

export function classifyChartPublicationWriteScope(path, request) {
  const parts = path.slice(root.length).split('/').filter(Boolean);
  if (request.method === 'PUT' && parts.length === 1 && isId(parts[0])) {
    return {
      family, excludeRead: true, retryTemplate: `PUT ${root}/:id`,
      intentFingerprint: (_request, hash) => publicationFingerprint(parts[0], request.body, request.query, hash),
    };
  }
  if ((request.method && request.method !== 'GET') || parts.length !== 2 || parts[0] !== 'publication-requests' || !isId(parts[1])) return { excludeRead: true };
  const requestId = parts[1];
  let verified;
  return {
    family, receiptRequestId: requestId,
    receiptMatches(envelope, principal) {
      verified = null;
      try { verified = chartPublicationReceipt(envelope, requestId, principal?.id); return true; }
      catch { return false; }
    },
    async receiptFingerprint(_envelope, hash) {
      if (!verified) throw new Error('The original chart publication could not be confirmed.');
      const { template } = verified;
      const fingerprint = await publicationFingerprint(template.id, {
        client_request_id: requestId, expected_version: template.version - 1, active: template.active, schema: template.schema,
      }, {}, hash);
      if (!fingerprint) throw new Error('The original chart publication could not be confirmed.');
      return fingerprint;
    },
  };
}

export async function chartPublicationRecoveryCandidate(store, origin) {
  const current = () => {
    const now = store.current();
    return origin.scope && origin.context?.authority && origin.context?.transport
      && now.scope === origin.scope && now.activation === origin.activation
      && now.context?.authority === origin.context.authority && now.context?.transport === origin.context.transport
      && origin.context.authority === currentNetworkAuthorityScope() && origin.context.transport === getV2ClientScopeKey();
  };
  if (!current()) return null;
  const hash = await store.digest(`family:${family}`);
  if (!current()) return null;
  const entries = store.load().entries.filter(entry => entry.scope === origin.scope);
  if (entries.length !== 1) return null;
  const [entry] = entries;
  return entry.family === hash && isId(entry.uuid) && !store.active(entry.id) ? { entryId: entry.id, requestId: entry.uuid } : null;
}
