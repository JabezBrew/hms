// Source preparation for the agreed viewer-specific contract. These rule facts
// grant no permission, credential freshness, network access or command authority.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RESULT_RULES = new Set(['eligible', 'own_entry', 'already_verified', 'unavailable']);
const ORDER_RULES = new Set(['eligible', 'own_entry', 'no_pending_results', 'unavailable']);

function recordedInstant(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [y, m, d, h, minute, second, offsetHour, offsetMinute] = match.slice(1).map(part => part === undefined ? 0 : Number(part));
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return m >= 1 && m <= 12 && d >= 1 && d <= days[m - 1]
    && h <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59;
}

export function verificationObservationUnavailable() {
  const error = new Error('Current verification rules could not be confirmed. Refresh the exact record before continuing.');
  error.code = 'laboratory_verification_observation_unavailable';
  return error;
}

function object(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function required(value, key, valid) {
  if (!object(value) || !Object.hasOwn(value, key) || !valid(value[key])) throw verificationObservationUnavailable();
  return value[key];
}

export function verificationTarget(purpose, id) {
  if (!['result', 'order'].includes(purpose) || typeof id !== 'string' || !UUID.test(id)) throw verificationObservationUnavailable();
  return Object.freeze({ purpose, id });
}

export function decodeResultVerification(value) {
  const id = required(value, 'id', item => typeof item === 'string' && UUID.test(item));
  const orderId = required(value, 'order_id', item => typeof item === 'string' && UUID.test(item));
  const rule = required(value, 'verification_eligibility', item => RESULT_RULES.has(item));
  const orderRule = required(value, 'order_verification_eligibility', item => ORDER_RULES.has(item));
  const verifiedAt = required(value, 'verified_at', item => item === null || recordedInstant(item));
  // The writer's pending predicate is verified_at IS NULL. The compatibility
  // alias is_verified and the status label cannot substitute for this fact.
  if ((rule === 'already_verified' && verifiedAt === null)
    || (['eligible', 'own_entry'].includes(rule) && verifiedAt !== null)) throw verificationObservationUnavailable();
  // Both facts are projected from the same actual viewer/parent statement.
  // A row may be eligible while another off-page own entry blocks the order.
  if ((rule === 'unavailable') !== (orderRule === 'unavailable')
    || (rule === 'own_entry' && orderRule !== 'own_entry')
    || (['eligible', 'own_entry'].includes(rule) && orderRule === 'no_pending_results')) throw verificationObservationUnavailable();
  return Object.freeze({ id, orderId, rule, orderRule });
}

export function decodeOrderVerification(value) {
  const id = required(value, 'id', item => typeof item === 'string' && UUID.test(item));
  const rule = required(value, 'order_verification_eligibility', item => ORDER_RULES.has(item));
  return Object.freeze({ id, rule });
}

export function decodeVerificationDetail(target, value) {
  const exact = verificationTarget(target?.purpose, target?.id);
  const decoded = exact.purpose === 'result' ? decodeResultVerification(value) : decodeOrderVerification(value);
  if (decoded.id !== exact.id) throw verificationObservationUnavailable();
  return Object.freeze({ ...exact, rule: decoded.rule });
}

// Compose this pure validator with snapshot validation at the actual transport
// seam BEFORE acknowledgment. A later UI check cannot repair a premature ack.
export function validateVerificationWriteResponse(target, response) {
  const exact = verificationTarget(target?.purpose, target?.id);
  const data = required(response, 'data', object);
  if (exact.purpose === 'result') {
    const detail = decodeVerificationDetail(exact, data);
    // Saved outcome and current action eligibility are distinct. A valid single
    // can be verified while malformed off-selector history leaves both rule
    // axes unavailable. That fact grants no authority or recovery receipt.
    if (data.status !== 'verified' || !recordedInstant(data.verified_at)
      || !['already_verified', 'unavailable'].includes(detail.rule)) throw verificationObservationUnavailable();
  } else {
    required(data, 'verified_count', value => Number.isSafeInteger(value) && value >= 0);
    required(data, 'message', value => typeof value === 'string');
  }
  // Whole-order success remains count-only; this emits no state or receipt and
  // cannot acknowledge an older uncertain command through ordinary readback.
}

export function verificationRuleCopy(purpose, rule) {
  if (rule === 'own_entry') return purpose === 'order'
    ? 'You entered a pending result in this order. Another authorized reviewer must verify the whole order.'
    : 'You entered this result. Another authorized reviewer must verify it.';
  if (rule === 'already_verified') return 'This result is already verified.';
  if (rule === 'no_pending_results') return 'This order has no results awaiting verification. This does not mean every ordered test has a result.';
  if (rule === 'eligible') return purpose === 'order'
    ? 'This action verifies all pending results for the order, including results outside this page. Current authorization is checked when you submit.'
    : 'Current authorization is checked when you submit this verification.';
  return 'Verification rules are unavailable. Refresh the exact record before continuing.';
}

export function verificationRuleAllowsReview(purpose, rule) {
  return ['result', 'order'].includes(purpose) && rule === 'eligible';
}
