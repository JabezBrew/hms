import { observationAdmitted } from '../ordered-definition/readScope';
import { decodeResultVerification } from './model';

export function resultVerificationHint(result) {
  if (!observationAdmitted(result)) return { current: false };
  try { return { current: true, rule: decodeResultVerification(result).rule }; }
  catch { return { current: false }; }
}
export function orderVerificationHint(orderId, results) {
  if (!Array.isArray(results) || !results.length) return { current: false };
  try {
    const rows = results.map(result => {
      if (!observationAdmitted(result)) throw new Error();
      return decodeResultVerification(result);
    });
    if (rows.some(row => row.orderId !== orderId || row.orderRule !== rows[0].orderRule)) return { current: false };
    // An initial hint only; a fresh exact order read is still mandatory.
    return { current: true, rule: rows[0].orderRule };
  } catch { return { current: false }; }
}
