const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CHECKSUM = /^[0-9a-f]{64}$/i;
const CURRENCY = /^[A-Z]{3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const settlementId = (value) => typeof value === 'string' && ID.test(value);
export const settlementReference = (value) => typeof value === 'string' && value !== '' && value === value.trim()
  && [...value].length <= 160 && !/\p{Cc}/u.test(value);
export function settlementDay(value) {
  if (!DAY.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const minorAmount = (value) => Number.isSafeInteger(value) && value >= 0;
const exportChecksum = (value) => typeof value === 'string' && value.length === 64 && CHECKSUM.test(value);
const text = (value) => typeof value === 'string' && value.length > 0;
const timestamp = (value) => text(value) && Number.isFinite(Date.parse(value));
const invalid = () => new Error('The NHIS settlement record could not be confirmed.');

export const settlementCommands = {
  submission: {
    operation: 'postNhisBatchRecordSubmission',
    path: (batchId) => `/api/v2/nhis/batches/${batchId}/record-submission`,
    receiptOperation: 'getNhisBatchSubmissionReceipt',
    family: 'api/v2/nhis/submission-commands',
  },
  remittance: {
    operation: 'postNhisRemittanceImports',
    path: () => '/api/v2/nhis/remittance-imports',
    receiptOperation: 'getNhisRemittanceImportReceipt',
    family: 'api/v2/nhis/remittance-settlement-commands',
  },
};

export function settlementReview(value, batchId) {
  if (!settlementId(batchId) || value?.batch_id !== batchId || !text(value.batch_number) || !CURRENCY.test(value.currency)
    || !['draft', 'exported', 'submitted', 'remitted', 'closed'].includes(value.status)
    || !(value.export_checksum === null || exportChecksum(value.export_checksum))
    || !(value.submission_reference === null || settlementReference(value.submission_reference))
    || !Array.isArray(value.claims) || !value.claims.length || value.claims.length > 100) throw invalid();
  const seen = new Set();
  for (const claim of value.claims) {
    if (!settlementId(claim?.claim_id) || seen.has(claim.claim_id) || !text(claim.claim_number)
      || !text(claim.invoice_number)
      || !['draft', 'ready', 'submitted', 'remitted', 'rejected'].includes(claim.status)
      || !minorAmount(claim.payer_receivable_minor)) throw invalid();
    seen.add(claim.claim_id);
  }
  return value;
}

export function submissionReadiness(review) {
  if (review.export_checksum === null) return 'missing_export_record';
  return review.claims.every((claim) => claim.status === 'ready' && claim.payer_receivable_minor > 0)
    ? 'ready'
    : 'ineligible_claims';
}

function exactInput(input, fields) {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== fields.length
    || !fields.every((field) => Object.hasOwn(input, field))) throw invalid();
  return fields.map((field) => input[field]);
}

function stableInput(kind, input) {
  if (kind === 'submission') {
    const [id, checksum, reference] = exactInput(input, ['client_request_id', 'expected_export_checksum', 'submission_reference']);
    if (!settlementId(id) || !exportChecksum(checksum) || !settlementReference(reference)) throw invalid();
    return [id, checksum, reference];
  }
  const [id, batchId, reference, currency, total, allocations] = exactInput(input, ['client_request_id', 'batch_id', 'reference', 'currency', 'total_paid_minor', 'allocations']);
  if (!settlementId(id) || !settlementId(batchId) || !settlementReference(reference) || !CURRENCY.test(currency)
    || !minorAmount(total) || !total || !Array.isArray(allocations) || !allocations.length || allocations.length > 100) throw invalid();
  const seen = new Set();
  let sum = 0;
  const lines = allocations.map((allocation) => {
    const [claimId, expected, amount, date] = exactInput(allocation, ['claim_id', 'expected_payer_receivable_minor', 'paid_amount_minor', 'paid_date']);
    if (!settlementId(claimId) || seen.has(claimId) || !minorAmount(expected) || !minorAmount(amount)
      || !amount || amount > expected || !settlementDay(date)) throw invalid();
    seen.add(claimId);
    sum += amount;
    return [claimId, expected, amount, date];
  });
  if (total !== sum) throw invalid();
  return [id, batchId, reference, currency, total, lines];
}

export function settlementReceipt(kind, value, { requestId, actorId, batchId, input } = {}) {
  if (!settlementId(requestId) || !settlementId(actorId) || value?.client_request_id !== requestId
    || value.recorded_by_user_id !== actorId || value.reviewed_input?.client_request_id !== requestId
    || !settlementId(value.result?.batch_id) || (batchId && value.result.batch_id !== batchId)) throw invalid();
  const { result, reviewed_input: reviewed } = value;
  const evidence = stableInput(kind, reviewed);
  if (input && JSON.stringify(evidence) !== JSON.stringify(stableInput(kind, input))) throw invalid();
  if (kind === 'submission') {
    if (!text(result.batch_number) || result.status !== 'submitted' || result.export_checksum !== reviewed.expected_export_checksum
      || result.submission_reference !== reviewed.submission_reference || !timestamp(result.submitted_at)) throw invalid();
  } else if (result.id !== requestId || result.batch_id !== reviewed.batch_id || result.reference !== reviewed.reference
    || result.currency !== reviewed.currency || result.total_paid_minor !== reviewed.total_paid_minor
    || result.status !== 'imported' || !timestamp(result.imported_at)) throw invalid();
  return value;
}
