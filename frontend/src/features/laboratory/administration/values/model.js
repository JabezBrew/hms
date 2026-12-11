import { exact, inputDigest, same, validId, validKind } from '../model';
import { normalizeCatalogText, version } from '../definitions/model';

export const MAX_RANGES = 32;
const MAX_PRICE_MINOR = 9_999_999_999;
const bounds = /^-?(0|[1-9][0-9]{0,5})(\.[0-9]{1,4})?$/;
const id = value => validId(value) && value === value.toLowerCase();
export const unavailable = () => new Error('Catalogue values could not be confirmed. Refresh and review again.');
const requireEvidence = condition => { if (!condition) throw unavailable(); };

export const harmonisedChemistryReference = 'https://www.rcpa.edu.au/pathology-resources/rcpa-manual/general-information/ig/table-6-harmonised-reference-intervals-for-chem/table-6-harmonised-reference-intervals-for-chem';

const adultChemistry = new Map([
  ['Sodium', { code: '2951-2', lower: '135', upper: '145' }],
  ['Chloride', { code: '2075-0', lower: '95', upper: '110' }],
]);

export function hasPublishedChemistryDraft(testName) {
  return adultChemistry.has(testName);
}

export function publishedChemistryDraft(testName, facilityAssay) {
  const entry = adultChemistry.get(testName);
  if (!entry) throw new Error('No published candidate is mapped to this test.');
  return {
    label: `${testName}, age 18 to under 120, serum/plasma (draft)`,
    lower: entry.lower,
    upper: entry.upper,
    unit: 'mmol/L',
    source_citation: publishedRangeCitation({
      reference: `RCPA Manual, Table 6, ${testName} (LN-RCPA ${entry.code})`,
      assay: facilityAssay,
      specimen: 'Serum or plasma',
      population: 'Age 18 to under 120 years',
    }),
  };
}

export function publishedRangeCitation({ assay, specimen, population, reference, sourceVersion = '' }) {
  const facts = [[reference, 'the publication and exact table or entry'], [assay, 'the assay or method'],
    [specimen, 'the specimen'], [population, 'the applicable population']]
    .map(([value, label]) => normalizeCatalogText(value, 150, 600, label));
  return normalizeCatalogText(
    `${facts[0]}. Assay: ${facts[1]}. Specimen: ${facts[2]}. Population: ${facts[3]}.${sourceVersion.trim() ? ` Source version or date: ${normalizeCatalogText(sourceVersion, 70, 280, 'the source version or date')}.` : ''}`,
    500, 2000, 'a source citation',
  );
}

export function parsePrice(text) {
  if (text === '') return null;
  const parts = /^(0|[1-9][0-9]{0,7})(?:\.([0-9]{1,2}))?$/.exec(text);
  if (!parts) throw new Error('Enter a GHS list price with up to eight whole digits and two decimal places.');
  return { currency: 'GHS', amount_minor: 100 * Number(parts[1]) + Number((parts[2] || '').padEnd(2, '0')) };
}

export function priceInput(price) {
  if (price === null) return '';
  const minor = String(price.amount_minor).padStart(3, '0');
  return minor.slice(0, -2) + '.' + minor.slice(-2);
}

function scaledThreshold(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !bounds.test(value)) {
    throw new Error('Enter a threshold with up to six whole digits and four decimal places.');
  }
  const sign = value.startsWith('-') ? -1 : 1;
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return sign * (10_000 * Number(whole) + Number(fraction.padEnd(4, '0')));
}

function normalizeValues(kind, value) {
  requireEvidence(validKind(kind) && exact(value, ['list_price', 'reference_ranges']));
  const { list_price, reference_ranges } = value;
  requireEvidence(list_price === null || (exact(list_price, ['currency', 'amount_minor']) && list_price.currency === 'GHS'
    && Number.isSafeInteger(list_price.amount_minor) && list_price.amount_minor >= 0 && list_price.amount_minor <= MAX_PRICE_MINOR));
  requireEvidence(Array.isArray(reference_ranges) && reference_ranges.length <= MAX_RANGES && (kind === 'test' || reference_ranges.length === 0));
  const labels = new Set();
  const ranges = reference_ranges.map(range => {
    requireEvidence(exact(range, ['label', 'lower', 'upper', 'unit', 'source_citation']));
    const label = normalizeCatalogText(range.label, 120, 480, 'a range label');
    const unit = normalizeCatalogText(range.unit, 30, 120, 'a unit');
    const source_citation = normalizeCatalogText(range.source_citation, 500, 2000, 'a source citation');
    const lower = scaledThreshold(range.lower), upper = scaledThreshold(range.upper);
    if (lower === null && upper === null) throw new Error('Enter at least one threshold for each range.');
    if (lower !== null && upper !== null && lower > upper) throw new Error('The lower threshold must be at or below the upper threshold.');
    if (labels.has(label)) throw new Error('Give each reference range a distinct label.');
    labels.add(label);
    return { label, lower: range.lower, upper: range.upper, unit, source_citation };
  });
  return { list_price, reference_ranges: ranges };
}

function normalizeInput(kind, subject_id, input) {
  requireEvidence(id(subject_id) && exact(input, ['client_request_id', 'expected_version', 'values', 'reason'])
    && id(input.client_request_id) && version(input.expected_version));
  return { kind, subject_id, input: { ...input, values: normalizeValues(kind, input.values),
    reason: normalizeCatalogText(input.reason, 1000, 4000, 'a reason') } };
}

export function valuesState(kind, value, subjectId) {
  requireEvidence(id(subjectId) && exact(value, ['kind', 'subject_id', 'version', 'values']) && value.kind === kind
    && value.subject_id === subjectId && version(value.version) && same(normalizeValues(kind, value.values), value.values));
  return value;
}

export async function prepareValues(before, body, actorId) {
  requireEvidence(id(actorId) && before && before.version === body?.expected_version);
  valuesState(before.kind, before, before.subject_id);
  const input = normalizeInput(before.kind, before.subject_id, body);
  return { actorId, before, input, digest: await inputDigest(input) };
}

export function reviewedValues(value) {
  requireEvidence(exact(value, ['kind', 'subject_id', 'input'])
    && same(normalizeInput(value.kind, value.subject_id, value.input), value));
  return value;
}

export function valuesReceipt(value, { requestId, actorId, command = null }) {
  requireEvidence(exact(value, ['id', 'client_request_id', 'input_digest', 'reviewed_input', 'before', 'after', 'changed', 'recorded_at', 'recorded_by_user_id'])
    && id(value.id) && value.client_request_id === requestId && id(requestId) && id(actorId) && value.recorded_by_user_id === actorId
    && typeof value.input_digest === 'string' && /^[0-9a-f]{64}$/.test(value.input_digest)
    && typeof value.recorded_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value.recorded_at)
    && Number.isFinite(Date.parse(value.recorded_at)));
  const { before, after, changed } = value;
  valuesState(before?.kind, before, before?.subject_id);
  valuesState(before.kind, after, before.subject_id);
  const reviewed = { kind: before.kind, subject_id: before.subject_id, input: value.reviewed_input };
  reviewedValues(reviewed);
  requireEvidence(reviewed.input.client_request_id === requestId && reviewed.input.expected_version === before.version
    && same(reviewed.input.values, after.values) && changed === !same(before.values, after.values)
    && BigInt(after.version) === BigInt(before.version) + (changed ? 1n : 0n));
  if (command) requireEvidence(same(command.before, before) && same(command.input, reviewed) && command.digest === value.input_digest);
  return value;
}

export async function verifyValuesReceipt(value, expected) {
  valuesReceipt(value, expected);
  const { kind, subject_id } = value.before;
  requireEvidence(await inputDigest({ kind, subject_id, input: value.reviewed_input }) === value.input_digest);
  return value;
}
