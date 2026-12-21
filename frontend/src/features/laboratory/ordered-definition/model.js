const FIELDS = ['state', 'catalog_version', 'captured_at', 'code', 'name', 'category', 'specimen_type', 'result_unit'];
const MAX_VERSION = '9223372036854775807';

export function observationUnavailable() {
  const error = new Error('The recorded laboratory definition could not be confirmed. Refresh this view before continuing.');
  error.code = 'laboratory_observation_unavailable';
  return error;
}

export function exactCatalogVersion(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value)
    && (value.length < MAX_VERSION.length || (value.length === MAX_VERSION.length && value <= MAX_VERSION));
}

function recordedInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  // Date.parse normalizes impossible calendar days; wire observations must not.
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const [hour, minute, second] = value.slice(11, 19).split(':').map(Number);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (!value.endsWith('Z')) { const [offsetHour, offsetMinute] = value.slice(-5).split(':').map(Number); if (offsetHour > 23 || offsetMinute > 59) return false; }
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function orderedDefinition(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== FIELDS.length || !FIELDS.every(key => Object.hasOwn(value, key))) throw observationUnavailable();
  if (value.state === 'legacy_unknown') {
    if (!FIELDS.slice(1).every(key => value[key] === null)) throw observationUnavailable();
  } else if (value.state === 'captured') {
    if (!exactCatalogVersion(value.catalog_version) || !recordedInstant(value.captured_at)
      || !['code', 'name', 'specimen_type'].every(key => typeof value[key] === 'string')
      || !['category', 'result_unit'].every(key => value[key] === null || typeof value[key] === 'string')) throw observationUnavailable();
  } else throw observationUnavailable();
  return Object.freeze(Object.fromEntries(FIELDS.map(key => [key, value[key]])));
}

export function observedLabResult(value) {
  if (!value || typeof value !== 'object') throw observationUnavailable();
  const definition = orderedDefinition(value.ordered_definition);
  return { ...value, ordered_definition: definition, test_name: definition.state === 'captured' ? definition.name : value.test_name,
    flag: value.is_critical === true ? 'critical' : 'unassessed' };
}

export function observedLabOrder(value) {
  if (!value || !Array.isArray(value.order_tests)) throw observationUnavailable();
  return { ...value, order_tests: value.order_tests.map(row => {
    if (!row?.test || typeof row.test !== 'object') throw observationUnavailable();
    const definition = orderedDefinition(row.test.ordered_definition);
    const test = definition.state === 'captured'
      ? { ...row.test, name: definition.name, short_name: definition.name, code: definition.code, specimen_type: definition.specimen_type, unit: definition.result_unit, result_unit: definition.result_unit, ordered_definition: definition }
      : { ...row.test, ordered_definition: definition };
    return { ...row, test };
  }) };
}

// Exact order reads and verification share this check before either admits
// patient context. No worklist or result search is a source of delta values.
const OPTIONAL_CONTEXT_FIELDS = ['ward_name', 'bed_number', 'clinic_name', 'ordering_clinician'];
const CONTEXT_FIELDS = new Set(['patient_name', 'date_of_birth', 'sex', 'prior_results', ...OPTIONAL_CONTEXT_FIELDS]);
const DELTA_FIELDS = new Set(['test_id', 'value', 'unit', 'verified_at']);
const nullableText = value => value === null || typeof value === 'string';

function predates(verifiedAt, orderedAt) {
  const difference = Date.parse(verifiedAt) - Date.parse(orderedAt);
  if (difference !== 0) return difference < 0;
  // PostgreSQL can distinguish two events in the same millisecond.
  const fraction = value => (value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0');
  return fraction(verifiedAt) < fraction(orderedAt);
}

function checkPatientContext(order) {
  const context = order.patient_context;
  if (context == null) return;
  if (!order.patient_id || !recordedInstant(order.ordered_at)
    || typeof context.patient_name !== 'string' || typeof context.sex !== 'string'
    || typeof context.date_of_birth !== 'string' || !recordedInstant(context.date_of_birth + 'T00:00:00Z')
    || !OPTIONAL_CONTEXT_FIELDS.every(key => nullableText(context[key]))
    || Object.keys(context).some(key => !CONTEXT_FIELDS.has(key))
    || !Array.isArray(context.prior_results) || context.prior_results.length > order.order_tests.length) throw observationUnavailable();
  const remaining = new Set();
  for (const row of order.order_tests) {
    if (!row.test_id || row.test_id !== row.test.id) throw observationUnavailable();
    remaining.add(row.test_id);
  }
  for (const result of context.prior_results) {
    if (typeof result?.test_id !== 'string' || !result.test_id || !remaining.delete(result.test_id)
      || Object.keys(result).some(key => !DELTA_FIELDS.has(key))
      || typeof result.value !== 'string' || !nullableText(result.unit)
      || !recordedInstant(result.verified_at)
      || !predates(result.verified_at, order.ordered_at)) throw observationUnavailable();
  }
}

export function validateLaboratoryResponse(kind, response) {
  if (kind === 'order') {
    observedLabOrder(response?.data);
    checkPatientContext(response.data);
  } else if (kind === 'result') observedLabResult(response?.data);
  else if (kind === 'orders' || kind === 'results') {
    if (!Array.isArray(response?.data)) throw observationUnavailable();
    response.data.forEach(kind === 'orders' ? observedLabOrder : observedLabResult);
  } else if (kind === 'bulk-results') {
    if (!Array.isArray(response?.data?.results)) throw observationUnavailable();
    response.data.results.forEach(observedLabResult);
  } else throw observationUnavailable();
}

export const observedName = (definition, current) => definition?.state === 'captured' ? definition.name : current;
export function observationLabel(definition) {
  return definition.state === 'captured' ? 'Definition recorded with order' : 'Historical definition not recorded';
}
export const observationErrorCode = error => error?.code || error?.data?.error?.code;
export const isObservationUnconfirmed = error => observationErrorCode(error) === 'write_response_unconfirmed';
// Stable callback identity lets the generic transport reuse the actual generated client.
export const laboratoryResponseValidators = Object.freeze(Object.fromEntries(['order', 'result', 'orders', 'results', 'bulk-results'].map(kind => [kind, response => validateLaboratoryResponse(kind, response)])));
